/** Info: (20261219 - Luphia) 月費方案：訂閱、取消、續扣、失效與知識經驗的保留期限 */
import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { allocatePoints } from "./coupons";
import type { Db } from "./index";
import { getBalanceMicro } from "./queries";
import { ledgerEntries, planCharges, settings, subscriptions } from "./schema";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const PLAN_DAYS = 30;
/** Info: (20261219 - Luphia) 續扣失敗後持續重試的天數，超過就視為方案失效 */
export const PAST_DUE_DAYS = 30;
/** Info: (20261219 - Luphia) 方案失效後知識經驗保留的天數 */
export const RETENTION_DAYS = 365;
const DAY = 86_400_000;

export type Subscription = typeof subscriptions.$inferSelect;

/** Info: (20261219 - Luphia) 方案目前是否有效（含已取消但尚未到期） */
export const isActive = (s: Subscription | null, now = new Date()): boolean => Boolean(s && s.periodEnd > now);

export async function getSubscription(db: Db, account: string): Promise<Subscription | null> {
  const [s] = await db.select().from(subscriptions).where(eq(subscriptions.account, account)).limit(1);
  return s ?? null;
}

export async function getPlanFeeMicro(db: Pick<Db, "select">): Promise<bigint> {
  const [r] = await db.select({ v: settings.value }).from(settings).where(eq(settings.key, "plan_fee_usd")).limit(1);
  const [w, f = ""] = (r?.v ?? "20.00").split(".");
  return BigInt(w!) * 1_000_000n + BigInt(f.padEnd(6, "0").slice(0, 6));
}

export async function setPlanFee(db: Db, actor: string, usd: string): Promise<void> {
  await db
    .insert(settings)
    .values({ key: "plan_fee_usd", value: usd, updatedBy: actor })
    .onConflictDoUpdate({ target: settings.key, set: { value: usd, updatedBy: actor, updatedAt: sql`now()` } });
}

/** Info: (20261219 - Luphia) 在交易內扣一期月費：檢查可用額度、寫帳本分錄、先用優惠點數。額度不足回傳 false。 */
async function charge(tx: Tx, account: string, fee: bigint, start: Date): Promise<boolean> {
  if ((await getBalanceMicro(tx, account)) < fee) return false;
  const end = new Date(start.getTime() + PLAN_DAYS * DAY);
  const points = fee > 0n ? await allocatePoints(tx, account, fee, new Date()) : 0n;
  if (fee > 0n) await tx.insert(ledgerEntries).values({ account, type: "plan_fee", amountMicro: -fee, note: "月費方案" });
  await tx.insert(planCharges).values({ account, amountMicro: fee, pointsMicro: points, periodStart: start, periodEnd: end });
  return true;
}

const lock = (tx: Tx, account: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${account}, 0))`);

export type SubscribeResult = { ok: true; resumed: boolean; periodEnd: Date } | { ok: false; reason: "already_active" | "insufficient_balance"; feeMicro: bigint };

/**
 * Info: (20261219 - Luphia) 訂閱：方案仍有效但已取消時，只是恢復續訂，不另外扣款；
 * 沒有有效方案時，從可用額度扣第一期月費（優惠點數優先），從現在起算 30 天。
 */
export async function subscribe(db: Db, account: string): Promise<SubscribeResult> {
  return db.transaction(async (tx) => {
    await lock(tx, account);
    const [s] = await tx.select().from(subscriptions).where(eq(subscriptions.account, account)).for("update").limit(1);
    const now = new Date();
    const fee = await getPlanFeeMicro(tx);
    if (s && s.periodEnd > now) {
      if (!s.cancelledAt) return { ok: false, reason: "already_active", feeMicro: fee } as const;
      await tx.update(subscriptions).set({ cancelledAt: null, updatedAt: sql`now()` }).where(eq(subscriptions.account, account));
      return { ok: true, resumed: true, periodEnd: s.periodEnd } as const;
    }
    if (!(await charge(tx, account, fee, now))) return { ok: false, reason: "insufficient_balance", feeMicro: fee } as const;
    const periodEnd = new Date(now.getTime() + PLAN_DAYS * DAY);
    const values = { periodStart: now, periodEnd, cancelledAt: null, pastDueAt: null, lapsedAt: null, updatedAt: now };
    await tx
      .insert(subscriptions)
      .values({ account, ...values })
      .onConflictDoUpdate({ target: subscriptions.account, set: values });
    return { ok: true, resumed: false, periodEnd } as const;
  });
}

/** Info: (20261219 - Luphia) 取消：用到本期結束，不再續扣，已扣的月費不退。回傳是否有可取消的方案。 */
export async function cancelSubscription(db: Db, account: string): Promise<boolean> {
  const rows = await db
    .update(subscriptions)
    .set({ cancelledAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(subscriptions.account, account), isNull(subscriptions.cancelledAt), sql`${subscriptions.periodEnd} > now()`))
    .returning({ a: subscriptions.account });
  return rows.length > 0;
}

/** Info: (20261219 - Luphia) 開關知識經驗；只有方案有效時可以開啟，關閉則隨時可以 */
export async function setKnowledgeEnabled(db: Db, account: string, enabled: boolean): Promise<boolean> {
  const cond = enabled ? and(eq(subscriptions.account, account), sql`${subscriptions.periodEnd} > now()`) : eq(subscriptions.account, account);
  const rows = await db.update(subscriptions).set({ knowledgeEnabled: enabled, updatedAt: sql`now()` }).where(cond).returning({ a: subscriptions.account });
  return rows.length > 0;
}

/**
 * Info: (20261219 - Luphia) 排程：到期的方案續扣或失效，並刪除失效滿一年的知識經驗。回傳各項處理筆數。
 * - 未取消、到期：續扣；成功則從原到期時間（逾期續扣則從現在）再算 30 天；額度不足則標記 pastDue，之後每輪重試。
 * - 已取消或逾期超過 30 天：標記失效（lapsedAt = 到期時間），開始計算一年的保留期。
 */
export async function runPlanJobs(db: Db): Promise<{ renewed: number; pastDue: number; lapsed: number; purged: number }> {
  const out = { renewed: 0, pastDue: 0, lapsed: 0, purged: 0 };
  const due = await db
    .select({ account: subscriptions.account })
    .from(subscriptions)
    .where(and(lte(subscriptions.periodEnd, sql`now()`), isNull(subscriptions.lapsedAt)))
    .limit(500);
  for (const { account } of due) {
    await db.transaction(async (tx) => {
      await lock(tx, account);
      const [s] = await tx.select().from(subscriptions).where(eq(subscriptions.account, account)).for("update").limit(1);
      const now = new Date();
      if (!s || s.lapsedAt || s.periodEnd > now) return;
      const overdueTooLong = now.getTime() - s.periodEnd.getTime() > PAST_DUE_DAYS * DAY;
      if (s.cancelledAt || overdueTooLong) {
        await tx.update(subscriptions).set({ lapsedAt: s.periodEnd, updatedAt: now }).where(eq(subscriptions.account, account));
        out.lapsed += 1;
        return;
      }
      // Info: (20261219 - Luphia) 準時續扣（到期一小時內）沿用原週期；逾期後補扣則從現在重新起算
      const start = now.getTime() - s.periodEnd.getTime() < 3600_000 ? s.periodEnd : now;
      if (await charge(tx, account, await getPlanFeeMicro(tx), start)) {
        await tx.update(subscriptions).set({ periodStart: start, periodEnd: new Date(start.getTime() + PLAN_DAYS * DAY), pastDueAt: null, updatedAt: now }).where(eq(subscriptions.account, account));
        out.renewed += 1;
      } else if (!s.pastDueAt) {
        await tx.update(subscriptions).set({ pastDueAt: now, updatedAt: now }).where(eq(subscriptions.account, account));
        out.pastDue += 1;
      }
    });
  }
  // Info: (20261219 - Luphia) 失效滿一年：刪除該帳號的知識經驗（分批）
  const expired = await db
    .select({ account: subscriptions.account })
    .from(subscriptions)
    .where(and(isNotNull(subscriptions.lapsedAt), lte(subscriptions.lapsedAt, sql`now() - make_interval(days => ${RETENTION_DAYS})`)));
  for (const { account } of expired) {
    const rows = await db.execute<{ n: number }>(sql`
      with d as (delete from knowledge_items where id in (select id from knowledge_items where account = ${account} limit 5000) returning 1)
      select count(*)::int as n from d`);
    out.purged += (rows as unknown as { n: number }[])[0]?.n ?? 0;
  }
  return out;
}

/** Info: (20261219 - Luphia) 後臺統計：有效方案數、開啟知識經驗的帳號數、知識經驗佔用空間 */
export async function planStats(db: Db) {
  const rows = await db.execute<{ active: number; knowledge: number; items: number; bytes: string }>(sql`
    select
      (select count(*) from subscriptions where period_end > now())::int as active,
      (select count(*) from subscriptions where period_end > now() and knowledge_enabled)::int as knowledge,
      (select count(*) from knowledge_items)::int as items,
      (select coalesce(sum(bytes), 0) from knowledge_items)::text as bytes`);
  const r = (rows as unknown as { active: number; knowledge: number; items: number; bytes: string }[])[0]!;
  return { active: r.active, knowledge: r.knowledge, items: r.items, bytes: Number(r.bytes) };
}
