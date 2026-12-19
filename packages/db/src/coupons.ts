/** Info: (20261219 - Luphia) 優惠券與優惠點數 */
import { and, asc, desc, eq, gt, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "./index";
import { couponGrants, coupons, ledgerEntries, requests, users } from "./schema";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Info: (20261219 - Luphia) 可用點數 = amount − used − expired */
const remaining = sql`(${couponGrants.amountMicro} - ${couponGrants.usedMicro} - coalesce(${couponGrants.expiredMicro}, 0))`;

/**
 * Info: (20261219 - Luphia) 把一筆成本分配給優惠點數：只用「請求開始時仍有效、還沒做到期處理」的點數，到期日近的先用（不到期的最後）。
 * 回傳由點數支付的金額，其餘由儲值額度支付。呼叫端必須在交易內。
 */
export async function allocatePoints(tx: Tx, account: string, costMicro: bigint, requestCreatedAt: Date): Promise<bigint> {
  const grants = await tx
    .select({ id: couponGrants.id, left: sql<string>`${remaining}::text` })
    .from(couponGrants)
    .where(
      and(
        eq(couponGrants.account, account),
        isNull(couponGrants.expiredAt),
        or(isNull(couponGrants.expiresAt), gt(couponGrants.expiresAt, requestCreatedAt)),
        sql`${remaining} > 0`,
      ),
    )
    .orderBy(sql`${couponGrants.expiresAt} asc nulls last`, asc(couponGrants.createdAt))
    .for("update");
  let left = costMicro;
  for (const g of grants) {
    if (left <= 0n) break;
    const take = BigInt(g.left) < left ? BigInt(g.left) : left;
    await tx
      .update(couponGrants)
      .set({ usedMicro: sql`${couponGrants.usedMicro} + ${take}` })
      .where(eq(couponGrants.id, g.id));
    left -= take;
  }
  return costMicro - left;
}

/**
 * Info: (20261219 - Luphia) 到期處理：把已過到期時間的點數剩餘額寫成 coupon_expire 分錄。
 * 該帳號還有在到期前開始、尚未結算的請求時先跳過（那些請求結算時仍可使用這些點數），下一輪再處理。
 * 回傳處理的筆數。
 */
export async function expireCouponGrants(db: Db, limit = 200): Promise<number> {
  const due = await db
    .select({ id: couponGrants.id, account: couponGrants.account, expiresAt: couponGrants.expiresAt })
    .from(couponGrants)
    .where(and(isNull(couponGrants.expiredAt), lt(couponGrants.expiresAt, sql`now()`)))
    .orderBy(asc(couponGrants.expiresAt))
    .limit(limit);
  let n = 0;
  for (const g of due) {
    const done = await db.transaction(async (tx) => {
      // Info: (20261219 - Luphia) 與預扣使用同一把帳號鎖，避免與新請求的餘額檢查交錯
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${g.account}, 0))`);
      const [pending] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(requests)
        .where(and(eq(requests.account, g.account), eq(requests.status, "pending"), lt(requests.createdAt, g.expiresAt!)));
      if ((pending?.n ?? 0) > 0) return false;
      const [row] = await tx
        .select({ left: sql<string>`(${couponGrants.amountMicro} - ${couponGrants.usedMicro})::text`, code: coupons.code })
        .from(couponGrants)
        .innerJoin(coupons, eq(coupons.id, couponGrants.couponId))
        .where(and(eq(couponGrants.id, g.id), isNull(couponGrants.expiredAt)))
        .for("update", { of: couponGrants });
      if (!row) return false;
      const left = BigInt(row.left);
      await tx.update(couponGrants).set({ expiredMicro: left, expiredAt: sql`now()` }).where(eq(couponGrants.id, g.id));
      if (left > 0n) await tx.insert(ledgerEntries).values({ account: g.account, type: "coupon_expire", amountMicro: -left, note: `優惠券 ${row.code} 的點數到期失效` });
      return true;
    });
    if (done) n += 1;
  }
  return n;
}

export type RedeemResult =
  | { ok: true; code: string; amountMicro: bigint; expiresAt: Date | null }
  | { ok: false; reason: "not_found" | "disabled" | "closed" | "exhausted" | "already_redeemed" };

/** Info: (20261219 - Luphia) 兌換：以優惠券列鎖住，檢查狀態與次數，建立點數與帳本分錄。代碼不分大小寫。 */
export async function redeemCoupon(db: Db, account: string, rawCode: string): Promise<RedeemResult> {
  const code = normalizeCouponCode(rawCode);
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(coupons).where(eq(coupons.code, code)).for("update").limit(1);
    if (!c) return { ok: false, reason: "not_found" } as const;
    if (c.disabledAt) return { ok: false, reason: "disabled" } as const;
    const now = new Date();
    if ((c.redeemUntil && c.redeemUntil <= now) || (c.expiresAt && c.expiresAt <= now)) return { ok: false, reason: "closed" } as const;
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(couponGrants).where(eq(couponGrants.couponId, c.id));
    if (c.maxRedemptions !== null && n >= c.maxRedemptions) return { ok: false, reason: "exhausted" } as const;

    const expiresAt = c.expiresAt ?? (c.validDays ? new Date(now.getTime() + c.validDays * 86_400_000) : null);
    await tx.insert(users).values({ account }).onConflictDoNothing();
    const [g] = await tx
      .insert(couponGrants)
      .values({ couponId: c.id, account, amountMicro: c.amountMicro, expiresAt })
      .onConflictDoNothing({ target: [couponGrants.couponId, couponGrants.account] })
      .returning({ id: couponGrants.id });
    if (!g) return { ok: false, reason: "already_redeemed" } as const;
    await tx.insert(ledgerEntries).values({ account, type: "coupon", amountMicro: c.amountMicro, note: `兌換優惠券 ${c.code}` });
    return { ok: true, code: c.code, amountMicro: c.amountMicro, expiresAt } as const;
  });
}

export const normalizeCouponCode = (code: string): string => code.trim().toUpperCase();
export const COUPON_CODE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;

/** Info: (20261219 - Luphia) 帳號的優惠點數（新兌換的在前），附優惠券代碼 */
export async function listGrants(db: Db, account: string) {
  return db
    .select({
      id: couponGrants.id,
      code: coupons.code,
      amountMicro: couponGrants.amountMicro,
      usedMicro: couponGrants.usedMicro,
      expiredMicro: couponGrants.expiredMicro,
      expiresAt: couponGrants.expiresAt,
      createdAt: couponGrants.createdAt,
    })
    .from(couponGrants)
    .innerJoin(coupons, eq(coupons.id, couponGrants.couponId))
    .where(eq(couponGrants.account, account))
    .orderBy(desc(couponGrants.createdAt));
}

/** Info: (20261219 - Luphia) 帳號目前可用的優惠點數總額，與最近的到期時間 */
export async function usablePoints(db: Db, account: string): Promise<{ micro: bigint; nextExpiry: Date | null }> {
  const [r] = await db
    .select({ total: sql<string>`coalesce(sum(${remaining}), 0)::text`, next: sql<Date | null>`min(${couponGrants.expiresAt})` })
    .from(couponGrants)
    .where(and(eq(couponGrants.account, account), isNull(couponGrants.expiredAt), or(isNull(couponGrants.expiresAt), gt(couponGrants.expiresAt, sql`now()`)), sql`${remaining} > 0`));
  return { micro: BigInt(r?.total ?? "0"), nextExpiry: r?.next ? new Date(r.next) : null };
}

// Info: (20261219 - Luphia) ── 後臺 ──

export interface NewCoupon {
  code: string;
  amountMicro: bigint;
  maxRedemptions: number | null;
  redeemUntil: Date | null;
  validDays: number | null;
  expiresAt: Date | null;
  note: string | null;
  createdBy: string;
}

/** Info: (20261219 - Luphia) 建立優惠券；代碼重複時回傳 null */
export async function createCoupon(db: Db, c: NewCoupon): Promise<string | null> {
  const [row] = await db.insert(coupons).values(c).onConflictDoNothing({ target: coupons.code }).returning({ id: coupons.id });
  return row?.id ?? null;
}

export async function disableCoupon(db: Db, id: string): Promise<boolean> {
  const rows = await db.update(coupons).set({ disabledAt: sql`now()` }).where(and(eq(coupons.id, id), isNull(coupons.disabledAt))).returning({ id: coupons.id });
  return rows.length > 0;
}

export type CouponStatus = "active" | "disabled" | "closed";

/** Info: (20261219 - Luphia) 全部優惠券，附兌換次數；status 依停用、截止、次數用完判斷 */
export async function listCoupons(db: Db, filter?: CouponStatus) {
  const redeemed = sql<number>`(select count(*) from coupon_grants g where g.coupon_id = "coupons"."id")::int`;
  const closedSql = sql`(${coupons.redeemUntil} <= now() or ${coupons.expiresAt} <= now() or (${coupons.maxRedemptions} is not null and ${redeemed} >= ${coupons.maxRedemptions}))`;
  const where: SQL | undefined =
    filter === "disabled" ? sql`${coupons.disabledAt} is not null` : filter === "closed" ? sql`${coupons.disabledAt} is null and ${closedSql}` : filter === "active" ? sql`${coupons.disabledAt} is null and not coalesce(${closedSql}, false)` : undefined;
  const rows = await db
    .select({ c: coupons, redeemed, closed: sql<boolean>`coalesce(${closedSql}, false)` })
    .from(coupons)
    .where(where)
    .orderBy(desc(coupons.createdAt));
  return rows.map((r) => ({ ...r.c, redeemed: r.redeemed, status: (r.c.disabledAt ? "disabled" : r.closed ? "closed" : "active") as CouponStatus }));
}

/** Info: (20261219 - Luphia) 全站點數統計：已發出、已使用、尚未使用（仍有效）、已失效（含已過期待處理） */
export async function couponTotals(db: Db) {
  const [r] = await db
    .select({
      issued: sql<string>`coalesce(sum(${couponGrants.amountMicro}), 0)::text`,
      n: sql<number>`count(*)::int`,
      used: sql<string>`coalesce(sum(${couponGrants.usedMicro}), 0)::text`,
      expired: sql<string>`coalesce(sum(case when ${couponGrants.expiredAt} is not null then ${couponGrants.expiredMicro} when ${couponGrants.expiresAt} <= now() then ${couponGrants.amountMicro} - ${couponGrants.usedMicro} else 0 end), 0)::text`,
    })
    .from(couponGrants);
  const issued = BigInt(r?.issued ?? "0");
  const used = BigInt(r?.used ?? "0");
  const expired = BigInt(r?.expired ?? "0");
  return { issuedMicro: issued, redemptions: r?.n ?? 0, usedMicro: used, expiredMicro: expired, unusedMicro: issued - used - expired };
}

/** Info: (20261219 - Luphia) 最近的兌換紀錄 */
export async function listRedemptions(db: Db, limit = 50) {
  return db
    .select({
      id: couponGrants.id,
      account: couponGrants.account,
      code: coupons.code,
      amountMicro: couponGrants.amountMicro,
      usedMicro: couponGrants.usedMicro,
      expiredMicro: couponGrants.expiredMicro,
      expiresAt: couponGrants.expiresAt,
      createdAt: couponGrants.createdAt,
    })
    .from(couponGrants)
    .innerJoin(coupons, eq(coupons.id, couponGrants.couponId))
    .orderBy(desc(couponGrants.createdAt))
    .limit(limit);
}
