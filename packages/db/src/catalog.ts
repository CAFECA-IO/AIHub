import { asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import { catalogEvents, models, providers, type PriceTierRow } from "./schema";

export type ProviderRow = typeof providers.$inferSelect;
export type ModelRow = typeof models.$inferSelect;
export type { PriceTierRow };

/** Info: (20261219 - Luphia) 全部供應商與模型（含停用的），依排序欄位 */
export async function loadCatalog(db: Db): Promise<{ providers: ProviderRow[]; models: ModelRow[] }> {
  const [p, m] = await Promise.all([db.select().from(providers).orderBy(asc(providers.sort), asc(providers.id)), db.select().from(models).orderBy(asc(models.sort), asc(models.id))]);
  return { providers: p, models: m };
}

export async function getProvider(db: Db, id: string): Promise<ProviderRow | null> {
  const [row] = await db.select().from(providers).where(eq(providers.id, id)).limit(1);
  return row ?? null;
}

export async function getModel(db: Db, id: string): Promise<ModelRow | null> {
  const [row] = await db.select().from(models).where(eq(models.id, id)).limit(1);
  return row ?? null;
}

async function record(db: Db, actor: string, target: string, action: string, detail?: string): Promise<void> {
  await db.insert(catalogEvents).values({ actor, target, action, detail: detail ?? null });
}

/** Info: (20261219 - Luphia) 設定或清除上游金鑰；cipher 為 null 表示清除。換金鑰後先前的檢查結果作廢。 */
export async function setProviderKey(db: Db, actor: string, id: string, key: { cipher: string; last4: string } | null): Promise<boolean> {
  const rows = await db
    .update(providers)
    .set({ keyCipher: key?.cipher ?? null, keyLast4: key?.last4 ?? null, checkedAt: null, checkOk: null, checkMessage: null, updatedAt: sql`now()` })
    .where(eq(providers.id, id))
    .returning({ id: providers.id });
  if (rows.length === 0) return false;
  await record(db, actor, id, key ? "set_key" : "clear_key", key ? `末四碼 ${key.last4}` : undefined);
  return true;
}

export async function setProviderEnabled(db: Db, actor: string, id: string, enabled: boolean): Promise<boolean> {
  const rows = await db.update(providers).set({ enabled, updatedAt: sql`now()` }).where(eq(providers.id, id)).returning({ id: providers.id });
  if (rows.length === 0) return false;
  await record(db, actor, id, enabled ? "enable_provider" : "disable_provider");
  return true;
}

export async function setProviderCheck(db: Db, p: ProviderRow, ok: boolean, message: string): Promise<void> {
  await db.update(providers).set({ checkedAt: sql`now()`, checkOk: ok, checkMessage: message.slice(0, 300) })
    .where(sql`${providers.id} = ${p.id} and date_trunc('milliseconds', ${providers.updatedAt}) = ${p.updatedAt.toISOString()}::timestamptz`);
}

export async function setModelEnabled(db: Db, actor: string, id: string, enabled: boolean): Promise<boolean> {
  const rows = await db.update(models).set({ enabled, updatedAt: sql`now()` }).where(eq(models.id, id)).returning({ id: models.id });
  if (rows.length === 0) return false;
  await record(db, actor, id, enabled ? "enable_model" : "disable_model");
  return true;
}

/** Info: (20261227 - Luphia) 上游明確拒絕此模型時才停用。舊請求不得覆蓋管理者剛換的金鑰或重新啟用的設定。 */
export async function disableUnavailableModel(db: Db, m: ModelRow, p: ProviderRow): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx.update(models).set({ enabled: false, updatedAt: sql`now()` })
      .where(sql`${models.id} = ${m.id} AND ${models.enabled}
        AND ${models.providerId} = ${p.id} AND ${models.upstreamId} = ${m.upstreamId}
        AND date_trunc('milliseconds', ${models.updatedAt}) = ${m.updatedAt.toISOString()}::timestamptz
        AND EXISTS (SELECT 1 FROM ${providers} WHERE ${providers.id} = ${p.id}
          AND date_trunc('milliseconds', ${providers.updatedAt}) = ${p.updatedAt.toISOString()}::timestamptz)`)
      .returning({ id: models.id });
    if (!rows.length) return false;
    await tx.insert(catalogEvents).values({ actor: "gateway", target: m.id, action: "disable_model", detail: "上游明確回報模型已下架或目前帳戶無法使用。確認可用後可重新啟用。" });
    return true;
  });
}

export interface ModelInput {
  providerId: string;
  upstreamId: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  prices: PriceTierRow[];
  note: string | null;
  /** Info: (20261219 - Luphia) 與預設值不同的能力欄位 */
  capabilities: Record<string, unknown>;
}

const priceSummary = (p: PriceTierRow[]) => p.map((t) => `${t.minPromptTokens > 0 ? `≥${t.minPromptTokens}: ` : ""}${t.input}/${t.output}/${t.cacheRead}/${t.cacheWrite5m}/${t.cacheWrite1h}`).join("；");

/** Info: (20261219 - Luphia) 新增模型（預設停用）。id 已存在時回傳 false。 */
export async function createModel(db: Db, actor: string, m: ModelInput): Promise<string | null> {
  const id = `${m.providerId}/${m.upstreamId}`;
  const rows = await db
    .insert(models)
    .values({ id, ...m, enabled: false, sort: sql`(select coalesce(max(sort), 0) + 10 from models)` })
    .onConflictDoNothing()
    .returning({ id: models.id });
  if (rows.length === 0) return null;
  await record(db, actor, id, "create_model", `價格 ${priceSummary(m.prices)}`);
  return id;
}

/** Info: (20261219 - Luphia) 修改模型的名稱、規格與價格。已完成的請求以當時的價格入帳，不受影響。 */
export async function updateModel(db: Db, actor: string, id: string, m: Omit<ModelInput, "providerId" | "upstreamId">): Promise<boolean> {
  const before = await getModel(db, id);
  if (!before) return false;
  await db.update(models).set({ ...m, updatedAt: sql`now()` }).where(eq(models.id, id));
  const was = priceSummary(before.prices);
  const now = priceSummary(m.prices);
  const capsChanged = JSON.stringify(before.capabilities ?? {}) !== JSON.stringify(m.capabilities);
  const detail = [was === now ? null : `價格 ${was} → ${now}`, capsChanged ? `能力 ${JSON.stringify(before.capabilities ?? {})} → ${JSON.stringify(m.capabilities)}` : null].filter(Boolean).join("；");
  await record(db, actor, id, "update_model", detail || "規格或備註");
  return true;
}

export async function listCatalogEvents(db: Db, limit = 30) {
  return db.select().from(catalogEvents).orderBy(desc(catalogEvents.id)).limit(limit);
}
