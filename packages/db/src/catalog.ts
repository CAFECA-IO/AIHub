import { asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import { catalogEvents, models, providers, type ModelProbe, type PriceTierRow } from "./schema";

export type ProviderRow = typeof providers.$inferSelect;
export type ModelRow = typeof models.$inferSelect;
export type { PriceTierRow, ModelProbe };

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

/** Info: (20270102 - Luphia) 可派送的上游狀態 */
export const ROUTABLE_LIFECYCLES: readonly string[] = ["active", "deprecated"];

/** Info: (20270102 - Luphia) 模型本身是否可派送：管理者開放、已定報價，且上游仍提供。供應商與健康狀態另外判斷。 */
export const modelRoutable = (m: Pick<ModelRow, "enabled" | "prices" | "lifecycle">): boolean =>
  m.enabled && Array.isArray(m.prices) && m.prices.length > 0 && ROUTABLE_LIFECYCLES.includes(m.lifecycle);

/** Info: (20270102 - Luphia) 呼叫端用了已下架的模型時，錯誤訊息的說明（英文，對外 API 用）；仍可派送時回傳 null */
export function lifecycleNotice(m: Pick<ModelRow, "lifecycle" | "retiresAt" | "missingSince">): string | null {
  const day = (d: Date | null) => (d ? ` on ${d.toISOString().slice(0, 10)}` : "");
  if (m.lifecycle === "retired") return `was retired by the upstream provider${day(m.retiresAt)}`;
  if (m.lifecycle === "missing") return `is no longer offered by the upstream provider${m.missingSince ? ` (removed from its model list on ${m.missingSince.toISOString().slice(0, 10)})` : ""}`;
  if (m.lifecycle === "unavailable") return "was reported as unavailable by the upstream provider";
  return null;
}

/**
 * Info: (20270102 - Luphia) 上游明確回報模型不存在或已下架時，標成 unavailable（不改管理者的開放設定）。
 * 之後由同步時的實測確認恢復。舊請求不得覆蓋管理者剛換的金鑰或較新的狀態。
 */
export async function markModelUnavailable(db: Db, m: ModelRow, p: ProviderRow): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx.update(models).set({ lifecycle: "unavailable", updatedAt: sql`now()` })
      .where(sql`${models.id} = ${m.id} AND ${models.enabled} AND ${models.lifecycle} IN ('active', 'deprecated')
        AND ${models.providerId} = ${p.id} AND ${models.upstreamId} = ${m.upstreamId}
        AND date_trunc('milliseconds', ${models.updatedAt}) = ${m.updatedAt.toISOString()}::timestamptz
        AND EXISTS (SELECT 1 FROM ${providers} WHERE ${providers.id} = ${p.id}
          AND date_trunc('milliseconds', ${providers.updatedAt}) = ${p.updatedAt.toISOString()}::timestamptz)`)
      .returning({ id: models.id });
    if (!rows.length) return false;
    await tx.insert(catalogEvents).values({ actor: "gateway", target: m.id, action: "unavailable_model", detail: "上游回報模型不存在或已下架，已停止派送。下次同步時會重新實測，可用就自動恢復。" });
    return true;
  });
}

const priceSummary = (p: PriceTierRow[] | null | undefined) =>
  p?.length ? p.map((t) => `${t.minPromptTokens > 0 ? `≥${t.minPromptTokens}: ` : ""}${t.input}/${t.output}/${t.cacheRead}/${t.cacheWrite5m}/${t.cacheWrite1h}`).join("；") : "未定價";
const num = (v: string) => String(Number(v));
const canon = (p: PriceTierRow[] | null | undefined, fields: readonly (keyof PriceTierRow)[]) =>
  JSON.stringify([...(p ?? [])].sort((a, b) => a.minPromptTokens - b.minPromptTokens).map((t) => fields.map((f) => (f === "minPromptTokens" ? t[f] : num(t[f] as string)))));
/** Info: (20270102 - Luphia) 價格相同（以數值比較，"0.50" 與 "0.5" 視為相同） */
export const samePrices = (a: PriceTierRow[] | null | undefined, b: PriceTierRow[] | null | undefined) =>
  canon(a, ["minPromptTokens", "input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"]) === canon(b, ["minPromptTokens", "input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"]);
/**
 * Info: (20270102 - Luphia) 牌價相同：只比較級距、輸入與輸出單價。上游多半不公布快取寫入價，
 * 比較全部欄位會讓「上游牌價已變動」的提醒一直出現。
 */
export const sameListPrice = (a: PriceTierRow[] | null | undefined, b: PriceTierRow[] | null | undefined) =>
  canon(a, ["minPromptTokens", "input", "output"]) === canon(b, ["minPromptTokens", "input", "output"]);

/** Info: (20270102 - Luphia) 與鍵的順序無關的 JSON（資料庫的 jsonb 會重排鍵） */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** Info: (20270102 - Luphia) 管理者唯一能改的欄位：報價。已完成的請求以當時的價格入帳，不受影響。 */
export async function setModelPrices(db: Db, actor: string, id: string, prices: PriceTierRow[]): Promise<boolean> {
  const before = await getModel(db, id);
  if (!before) return false;
  if (samePrices(before.prices, prices)) return true;
  await db.update(models).set({ prices, updatedAt: sql`now()` }).where(eq(models.id, id));
  await record(db, actor, id, "update_price", `報價 ${priceSummary(before.prices)} → ${priceSummary(prices)}`);
  return true;
}

export async function listCatalogEvents(db: Db, limit = 30) {
  return db.select().from(catalogEvents).orderBy(desc(catalogEvents.id)).limit(limit);
}
