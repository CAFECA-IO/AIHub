import { eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import type { ModelRow, ProviderRow } from "./catalog";
import { catalogEvents, catalogHealth, models, providers } from "./schema";

export type Health = typeof catalogHealth.$inferSelect;
export type Observation = { reason: string | null; providerAuth: boolean; latencyMs: number; probe: boolean };
export const revisionOf = (p: ProviderRow, m?: ModelRow) => p.updatedAt.getTime() + "/" + (m?.updatedAt.getTime() ?? "");
export const loadHealth = (db: Db) => db.select().from(catalogHealth);

/** Info: (20261227 - Luphia) 先鎖設定再寫狀態。設定更新前送出的請求不可覆蓋新設定。 */
async function current(tx: Pick<Db, "select">, p: ProviderRow, m: ModelRow) {
  const rows = await tx.select({ id: models.id }).from(providers).innerJoin(models, eq(models.providerId, providers.id))
    .where(sql`${providers.id} = ${p.id} and ${models.id} = ${m.id} and ${providers.enabled} and ${models.enabled}
      and date_trunc('milliseconds', ${providers.updatedAt}) = ${p.updatedAt.toISOString()}::timestamptz
      and date_trunc('milliseconds', ${models.updatedAt}) = ${m.updatedAt.toISOString()}::timestamptz`).for("share");
  return rows.length > 0;
}

/** Info: (20261227 - Luphia) 排程即使重疊也只能取得一次租約，交易在發送請求前結束。 */
export async function claimProbe(db: Db, p: ProviderRow, m: ModelRow, target: string, revision: string, checkedAt: Date | null) {
  return db.transaction(async tx => {
    if (!await current(tx, p, m)) return false;
    await tx.insert(catalogHealth).values({ target, revision }).onConflictDoNothing();
    const [row] = await tx.select().from(catalogHealth).where(eq(catalogHealth.target, target)).for("update");
    if (!row) return false;
    const same = row.revision === revision;
    if (same && (row.checkedAt?.getTime() !== checkedAt?.getTime() || (row.leaseUntil && row.leaseUntil > new Date()))) return false;
    await tx.update(catalogHealth).set({
      revision, leaseUntil: sql`now() + interval '90 seconds'`,
      ...same ? {} : { checkedAt: null, successAt: null, latencyMs: null, reason: null, failures: 0, isolated: false },
    }).where(eq(catalogHealth.target, target));
    return true;
  });
}

export async function observeHealth(db: Db, p: ProviderRow, m: ModelRow | null, result: Observation) {
  return db.transaction(async tx => {
    if (m) {
      if (!await current(tx, p, m)) return false;
    } else {
      if (!result.providerAuth) return false;
      const valid = await tx.select({ id: providers.id }).from(providers)
        .where(sql`${providers.id} = ${p.id} and ${providers.enabled}
          and date_trunc('milliseconds', ${providers.updatedAt}) = ${p.updatedAt.toISOString()}::timestamptz`).for("share");
      if (!valid.length) return false;
    }
    let changed = false;
    const save = async (target: string, revision: string, auth: boolean) => {
      await tx.insert(catalogHealth).values({ target, revision }).onConflictDoNothing();
      const [row] = await tx.select().from(catalogHealth).where(eq(catalogHealth.target, target)).for("update");
      const old = row?.revision === revision ? row : undefined;
      const failures = result.reason ? (old?.failures ?? 0) + 1 : 0;
      const isolated = failures >= (auth ? 1 : 3);
      await tx.update(catalogHealth).set({
        revision, failures, isolated, reason: result.reason, latencyMs: result.latencyMs,
        checkedAt: sql`now()`, successAt: result.reason ? old?.successAt ?? null : sql`now()`,
        leaseUntil: result.probe ? null : undefined,
      }).where(eq(catalogHealth.target, target));
      if (isolated !== Boolean(old?.isolated)) {
        changed = true;
        await tx.insert(catalogEvents).values({ actor: "gateway", target, action: isolated ? "isolate" : "recover", detail: result.reason ?? "上游已恢復回應" });
      }
    };
    if (result.providerAuth || !result.reason) await save(p.id, revisionOf(p), true);
    if (m && !result.providerAuth) await save(m.id, revisionOf(p, m), false);
    return changed;
  });
}

export function healthLookup(rows: Health[]) {
  const states = new Map(rows.map(row => [row.target, row]));
  return (p: ProviderRow, m?: ModelRow) => {
    const row = states.get(m?.id ?? p.id);
    return row?.revision === revisionOf(p, m) ? row : undefined;
  };
}
