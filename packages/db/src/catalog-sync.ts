/**
 * Info: (20270102 - Luphia) 依上游模型清單更新目錄：新模型登錄（不開放、未定價）、規格以上游為準、
 * 上游退役或從清單消失的模型停止派送。管理者只能改報價與開放，這裡不動這兩個欄位。
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import { sameListPrice, samePrices, stableJson, type ModelRow } from "./catalog";
import { catalogEvents, models, providers, type ModelProbe, type PriceTierRow } from "./schema";

export const SYNC_ACTOR = "upstream";

export interface SyncedModel {
  upstreamId: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  capabilities: Record<string, unknown>;
  sources: Record<string, string>;
  referencePrices: PriceTierRow[] | null;
  /** Info: (20270102 - Luphia) 上游沒有回報時視為 active */
  lifecycle?: "active" | "deprecated" | "retired";
  deprecatedAt?: string | null;
  retiresAt?: string | null;
}

export interface SyncSummary {
  added: string[];
  updated: string[];
  deprecated: string[];
  retired: string[];
  missing: string[];
  restored: string[];
  priceNotices: string[];
  /** Info: (20270102 - Luphia) 清單異常（空的或大量消失）時不標記消失，避免上游短暫出錯就下架 */
  missingSkipped: boolean;
}

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "未定");
const json = stableJson;
const dateOrNull = (v: string | null | undefined) => (v ? new Date(v) : null);
const sameDate = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const fmt = (n: number | null) => (n === null ? "未知" : n.toLocaleString("en-US"));
const priceText = (p: PriceTierRow[] | null | undefined) => (p?.length ? p.map((t) => `${t.minPromptTokens > 0 ? `≥${t.minPromptTokens}: ` : ""}${t.input}/${t.output}`).join("；") : "無");

/** Info: (20270102 - Luphia) 套用一家供應商的同步結果；整批在同一個交易內完成 */
export async function applyUpstreamSync(db: Db, providerId: string, list: SyncedModel[]): Promise<SyncSummary> {
  const summary: SyncSummary = { added: [], updated: [], deprecated: [], retired: [], missing: [], restored: [], priceNotices: [], missingSkipped: false };
  await db.transaction(async (tx) => {
    const existing = await tx.select().from(models).where(eq(models.providerId, providerId)).for("update");
    const byId = new Map(existing.map((m) => [m.id, m]));
    const listed = new Set<string>();
    const events: { target: string; action: string; detail: string }[] = [];
    let sort = (await tx.select({ n: sql<number>`coalesce(max(sort), 0)` }).from(models))[0]?.n ?? 0;

    for (const u of list) {
      const id = `${providerId}/${u.upstreamId}`;
      listed.add(id);
      const lifecycle = u.lifecycle ?? "active";
      const deprecatedAt = dateOrNull(u.deprecatedAt);
      const retiresAt = dateOrNull(u.retiresAt);
      const old = byId.get(id);
      if (!old) {
        // Info: (20270102 - Luphia) 已退役的模型不登錄
        if (lifecycle === "retired") continue;
        sort += 10;
        await tx.insert(models).values({
          id, providerId, upstreamId: u.upstreamId, name: u.name, contextWindow: u.contextWindow, maxOutputTokens: u.maxOutputTokens,
          capabilities: u.capabilities, specSources: u.sources, referencePrices: u.referencePrices, prices: [], enabled: false, sort,
          lifecycle, deprecatedAt, retiresAt, upstreamSeenAt: sql`now()`,
        });
        summary.added.push(id);
        events.push({ target: id, action: "discover_model", detail: `上游新增模型「${u.name}」，定好報價後可開放${u.referencePrices ? `；上游牌價 ${priceText(u.referencePrices)}` : ""}` });
        continue;
      }

      // Info: (20270102 - Luphia) 已退役的模型上游常不再給規格：保留原本的規格，只更新狀態
      if (lifecycle === "retired") Object.assign(u, { name: old.name, contextWindow: old.contextWindow, maxOutputTokens: old.maxOutputTokens, capabilities: old.capabilities, sources: old.specSources });
      const changes: string[] = [];
      if (old.name !== u.name) changes.push(`名稱 ${old.name} → ${u.name}`);
      if (old.contextWindow !== u.contextWindow) changes.push(`上下文 ${fmt(old.contextWindow)} → ${fmt(u.contextWindow)}`);
      if (old.maxOutputTokens !== u.maxOutputTokens) changes.push(`輸出上限 ${fmt(old.maxOutputTokens)} → ${fmt(u.maxOutputTokens)}`);
      if (json(old.capabilities) !== json(u.capabilities)) changes.push(`能力 ${json(old.capabilities)} → ${json(u.capabilities)}`);
      const specChanged = changes.length > 0 || json(old.specSources) !== json(u.sources);

      // Info: (20270102 - Luphia) 上游拒絕過的模型（unavailable）即使仍在清單上，也要實測通過才恢復
      let nextLifecycle: string = lifecycle;
      if (old.lifecycle === "unavailable" && lifecycle !== "retired") nextLifecycle = "unavailable";
      const lifecycleChanged = nextLifecycle !== old.lifecycle || !sameDate(old.deprecatedAt, deprecatedAt) || !sameDate(old.retiresAt, retiresAt);
      if (nextLifecycle !== old.lifecycle) {
        if (nextLifecycle === "retired") {
          summary.retired.push(id);
          events.push({ target: id, action: "retire_model", detail: `上游已退役${retiresAt ? `（${day(retiresAt)}）` : ""}，停止派送` });
        } else if (nextLifecycle === "deprecated") {
          summary.deprecated.push(id);
          events.push({ target: id, action: "deprecate_model", detail: `上游已排定退役，預定 ${day(retiresAt)}；到期前仍可呼叫` });
        } else if (old.lifecycle === "missing" || old.lifecycle === "retired") {
          summary.restored.push(id);
          events.push({ target: id, action: "restore_model", detail: "模型重新出現在上游清單，恢復派送（若已開放）" });
        }
      } else if (nextLifecycle === "deprecated" && !sameDate(old.retiresAt, retiresAt)) {
        events.push({ target: id, action: "deprecate_model", detail: `上游變更退役日期 ${day(old.retiresAt)} → ${day(retiresAt)}` });
      }

      const refChanged = !samePrices(old.referencePrices, u.referencePrices);
      // Info: (20270102 - Luphia) 上游牌價改變且與目前報價不同：提醒管理者，不自動改報價
      if (refChanged && u.referencePrices && old.prices.length && !sameListPrice(old.prices, u.referencePrices) && !sameListPrice(old.referencePrices, u.referencePrices)) {
        summary.priceNotices.push(id);
        events.push({ target: id, action: "reference_price", detail: `上游牌價變為 ${priceText(u.referencePrices)}，目前報價 ${priceText(old.prices)}` });
      }
      if (changes.length) {
        summary.updated.push(id);
        events.push({ target: id, action: "update_spec", detail: changes.join("；") });
      }

      await tx.update(models).set({
        name: u.name, contextWindow: u.contextWindow, maxOutputTokens: u.maxOutputTokens, capabilities: u.capabilities, specSources: u.sources,
        referencePrices: u.referencePrices, lifecycle: nextLifecycle, deprecatedAt, retiresAt, upstreamSeenAt: sql`now()`,
        missingSince: nextLifecycle === "missing" ? old.missingSince : null,
        // Info: (20270102 - Luphia) 只有規格或狀態真的改變才更新時間：健康狀態以這個時間區分版本
        ...(specChanged || lifecycleChanged ? { updatedAt: sql`now()` } : {}),
      }).where(eq(models.id, id));
    }

    const routable = existing.filter((m) => m.enabled && m.prices.length && (m.lifecycle === "active" || m.lifecycle === "deprecated"));
    const gone = existing.filter((m) => !listed.has(m.id) && m.lifecycle !== "missing" && m.lifecycle !== "retired");
    const goneRoutable = gone.filter((m) => routable.includes(m)).length;
    if (gone.length && (list.length === 0 || (goneRoutable > 1 && goneRoutable * 2 > routable.length))) {
      summary.missingSkipped = true;
      events.push({ target: providerId, action: "sync_anomaly", detail: `上游清單${list.length ? `少了 ${goneRoutable} 個開放中的模型` : "是空的"}，疑似上游異常，這次不下架任何模型` });
    } else {
      for (const m of gone) {
        await tx.update(models).set({ lifecycle: "missing", missingSince: sql`now()`, updatedAt: sql`now()` }).where(eq(models.id, m.id));
        summary.missing.push(m.id);
        events.push({ target: m.id, action: "missing_model", detail: "上游清單已沒有這個模型，停止派送；重新出現時自動恢復" });
      }
    }
    if (events.length) await tx.insert(catalogEvents).values(events.map((e) => ({ actor: SYNC_ACTOR, ...e })));
  });
  return summary;
}

export async function setProviderSync(db: Db, id: string, ok: boolean, message: string, source: string | null): Promise<void> {
  await db.update(providers).set({ syncedAt: sql`now()`, syncOk: ok, syncMessage: message.slice(0, 300), syncSource: source }).where(eq(providers.id, id));
}

/**
 * Info: (20270102 - Luphia) 儲存能力實測結果。capabilities 與 sources 由呼叫端以 resolveSpec 重新計算後傳入；
 * 實測成功時，被標成 unavailable 的模型恢復為 active（下次同步再以上游狀態為準）。
 */
export async function saveProbe(db: Db, m: ModelRow, probe: ModelProbe, spec?: { capabilities: Record<string, unknown>; sources: Record<string, string> }): Promise<void> {
  const restore = probe.ok && m.lifecycle === "unavailable";
  const capsChanged = spec ? json(spec.capabilities) !== json(m.capabilities) : false;
  await db.transaction(async (tx) => {
    const rows = await tx.update(models).set({
      probe, probedAt: sql`now()`,
      ...(spec ? { capabilities: spec.capabilities, specSources: spec.sources } : {}),
      ...(restore ? { lifecycle: "active" } : {}),
      ...(capsChanged || restore ? { updatedAt: sql`now()` } : {}),
    }).where(and(eq(models.id, m.id), eq(models.upstreamId, m.upstreamId))).returning({ id: models.id });
    if (!rows.length) return;
    const detail = [probe.message, capsChanged ? `能力 ${json(m.capabilities)} → ${json(spec?.capabilities)}` : null, restore ? "實測可用，恢復派送（若已開放）" : null].filter(Boolean).join("；");
    await tx.insert(catalogEvents).values({ actor: SYNC_ACTOR, target: m.id, action: restore ? "restore_model" : "probe_model", detail });
  });
}
