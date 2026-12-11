import { DEFAULT_CYCLE_POLICY, MAX_TIER, addDays, cycleLimitMicro, spendableCostMicro, type CyclePolicy } from "@aihub/billing";
import { and, desc, eq, gt, gte, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { Db } from "./index";
import { invoices, ledgerEntries, requests, users } from "./schema";

/** 交易中的連線；需要在同一筆交易內完成的函式用這個型別 */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** 以帳號為單位的交易層級鎖：同一帳號的預扣、入帳、出帳互相排隊 */
export const lockAccount = (tx: Tx, account: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${account}, 0))`);

export type BillingStatus =
  /** 保證金不足最低金額，尚未開始計費週期 */
  | "no_collateral"
  /** 週期進行中，可以呼叫 */
  | "active"
  /** 週期已結束，等待出帳（進行中的請求結算完就出帳） */
  | "closing"
  /** 有待繳的帳單，繳清前不能呼叫 */
  | "payment_due";

export interface AccountBilling {
  status: BillingStatus;
  collateralMicro: bigint;
  tier: number;
  /** 本期上限（含手續費）：等級上限與保證金取較小者 */
  limitMicro: bigint;
  /** 應付金額：已發生的用量加手續費，減去已繳金額。溢繳時為負 */
  owedMicro: bigint;
  /** 本期還能使用的金額（含手續費）；不能呼叫時為 0 */
  availableMicro: bigint;
  cycleStartedAt: Date | null;
  cycleEndsAt: Date | null;
  invoice: { id: string; issuedAt: Date; usageMicro: bigint; feeMicro: bigint; onTimeUntil: Date; overdueAt: Date } | null;
}

/** 讀出帳號目前的計費狀態。要據此做決定時，呼叫端需先在同一筆交易內 lockAccount。 */
export async function readBilling(tx: Tx | Db, account: string, policy: CyclePolicy = DEFAULT_CYCLE_POLICY, now: Date = new Date()): Promise<AccountBilling> {
  const [u] = await tx.select({ collateral: users.collateralMicro, tier: users.tier, cycleStartedAt: users.cycleStartedAt }).from(users).where(eq(users.account, account)).limit(1);
  const [bal] = await tx.select({ total: sql<string>`coalesce(sum(${ledgerEntries.amountMicro}), 0)::text` }).from(ledgerEntries).where(eq(ledgerEntries.account, account));
  const [inv] = await tx
    .select({ id: invoices.id, issuedAt: invoices.issuedAt, usageMicro: invoices.usageMicro, feeMicro: invoices.feeMicro })
    .from(invoices)
    .where(and(eq(invoices.account, account), eq(invoices.status, "open")))
    .limit(1);

  const collateralMicro = u?.collateral ?? 0n;
  const tier = u?.tier ?? 1;
  const cycleStartedAt = u?.cycleStartedAt ?? null;
  const cycleEndsAt = cycleStartedAt ? addDays(cycleStartedAt, policy.cycleDays) : null;
  const owedMicro = collateralMicro - BigInt(bal?.total ?? "0");
  const limitMicro = cycleLimitMicro(tier, collateralMicro, policy);

  let status: BillingStatus;
  if (inv) status = "payment_due";
  else if (!cycleStartedAt || collateralMicro < policy.minCollateralMicro) status = "no_collateral";
  else if (now >= cycleEndsAt!) status = "closing";
  else status = "active";

  const room = limitMicro - owedMicro;
  return {
    status,
    collateralMicro,
    tier,
    limitMicro,
    owedMicro,
    availableMicro: status === "active" && room > 0n ? room : 0n,
    cycleStartedAt,
    cycleEndsAt,
    invoice: inv ? { ...inv, onTimeUntil: addDays(inv.issuedAt, policy.onTimeDays), overdueAt: addDays(inv.issuedAt, policy.overdueDays) } : null,
  };
}

export const getBilling = (db: Db, account: string, policy?: CyclePolicy, now?: Date) => readBilling(db, account, policy, now);

/** 本期剩餘額度最多能負擔多少上游原價的用量（已扣除手續費） */
export async function getSpendableMicro(db: Db, account: string, policy: CyclePolicy = DEFAULT_CYCLE_POLICY, now: Date = new Date()): Promise<bigint> {
  return spendableCostMicro((await readBilling(db, account, policy, now)).availableMicro, policy);
}

export interface CreditResult {
  /** 這筆款項有多少計入保證金 */
  toCollateralMicro: bigint;
  /** 這筆款項是否繳清了一張帳單 */
  invoicePaid: boolean;
}

/**
 * 把一筆款項記入帳號：先抵應付金額（待繳帳單，或本期已發生的用量），剩下的計入保證金。
 * 繳清帳單時開始下一期；出帳後 onTimeDays 天內繳清，等級提高一級。
 * 呼叫端必須已在這筆交易內，且帳號已存在；這裡會取得帳號鎖。
 */
export async function applyCredit(
  tx: Tx,
  c: { account: string; amountMicro: bigint; type: "deposit" | "adjust"; depositId?: string; note?: string },
  policy: CyclePolicy = DEFAULT_CYCLE_POLICY,
  now: Date = new Date(),
): Promise<CreditResult> {
  if (c.amountMicro <= 0n) throw new RangeError("credit amount must be positive");
  await lockAccount(tx, c.account);
  const b = await readBilling(tx, c.account, policy, now);
  await tx.insert(ledgerEntries).values({ account: c.account, type: c.type, amountMicro: c.amountMicro, depositId: c.depositId, note: c.note });

  const owedBefore = b.owedMicro > 0n ? b.owedMicro : 0n;
  const toCollateralMicro = c.amountMicro > owedBefore ? c.amountMicro - owedBefore : 0n;
  const collateralMicro = b.collateralMicro + toCollateralMicro;
  const owedAfter = owedBefore - (c.amountMicro - toCollateralMicro);
  const enough = collateralMicro >= policy.minCollateralMicro;

  let tier = b.tier;
  let cycleStartedAt = b.cycleStartedAt;
  let invoicePaid = false;
  if (b.invoice && owedAfter === 0n) {
    await tx.update(invoices).set({ status: "paid", closedAt: now }).where(eq(invoices.id, b.invoice.id));
    invoicePaid = true;
    if (now <= b.invoice.onTimeUntil) tier = Math.min(MAX_TIER(policy), tier + 1);
    cycleStartedAt = enough ? now : null;
  } else if (!b.invoice && !cycleStartedAt && enough) {
    cycleStartedAt = now;
  }
  await tx.update(users).set({ collateralMicro, tier, cycleStartedAt }).where(eq(users.account, c.account));
  return { toCollateralMicro, invoicePaid };
}

export interface CycleRunResult {
  /** 產生待繳帳單的帳號數 */
  invoiced: number;
  /** 沒有應付金額、直接進入下一期的帳號數 */
  rolled: number;
  /** 逾期並從保證金扣抵的帳號數 */
  seized: number;
}

/**
 * 週期排程：替到期的週期出帳，並處理逾期未繳的帳單。可重複執行，也可多個程序同時執行（以帳號鎖互斥）。
 *
 * 出帳：週期結束且沒有進行中的請求時，彙總該期用量與手續費。
 * - 沒有應付金額：直接開始下一期。若該期有用量（已在期中提前繳清），視為準時繳清，等級提高一級。
 * - 有應付金額：產生待繳帳單，繳清前不能呼叫。
 *
 * 逾期：出帳後 overdueDays 天仍未繳清，從保證金扣抵並降一級；保證金仍達最低金額就開始下一期。
 */
export async function runBillingCycle(db: Db, policy: CyclePolicy = DEFAULT_CYCLE_POLICY, now: Date = new Date()): Promise<CycleRunResult> {
  const result: CycleRunResult = { invoiced: 0, rolled: 0, seized: 0 };

  const ended = await db
    .select({ account: users.account })
    .from(users)
    .where(and(isNotNull(users.cycleStartedAt), lte(users.cycleStartedAt, addDays(now, -policy.cycleDays))))
    .limit(500);
  for (const { account } of ended) {
    await db.transaction(async (tx) => {
      await lockAccount(tx, account);
      const b = await readBilling(tx, account, policy, now);
      if (b.status !== "closing" || !b.cycleStartedAt) return;
      const [pending] = await tx.select({ n: sql<number>`count(*)::int` }).from(requests).where(and(eq(requests.account, account), eq(requests.status, "pending")));
      if ((pending?.n ?? 0) > 0) return; // 等進行中的請求結算；孤兒請求會被回收

      const [u] = await tx
        .select({ usage: sql<string>`coalesce(sum(${requests.costMicro}), 0)::text`, fee: sql<string>`coalesce(sum(${requests.feeMicro}), 0)::text` })
        .from(requests)
        .where(and(eq(requests.account, account), gte(requests.createdAt, b.cycleStartedAt), ne(requests.status, "pending")));
      const usageMicro = BigInt(u?.usage ?? "0");
      const feeMicro = BigInt(u?.fee ?? "0");
      const dueMicro = b.owedMicro > 0n ? b.owedMicro : 0n;
      const enough = b.collateralMicro >= policy.minCollateralMicro;

      if (dueMicro === 0n) {
        let tier = b.tier;
        if (usageMicro > 0n) {
          tier = Math.min(MAX_TIER(policy), tier + 1);
          await tx.insert(invoices).values({ account, cycleStart: b.cycleStartedAt, cycleEnd: now, usageMicro, feeMicro, dueMicro: 0n, status: "paid", issuedAt: now, closedAt: now });
        }
        await tx.update(users).set({ tier, cycleStartedAt: enough ? now : null }).where(eq(users.account, account));
        result.rolled += 1;
        return;
      }
      await tx.insert(invoices).values({ account, cycleStart: b.cycleStartedAt, cycleEnd: now, usageMicro, feeMicro, dueMicro, status: "open", issuedAt: now });
      await tx.update(users).set({ cycleStartedAt: null }).where(eq(users.account, account));
      result.invoiced += 1;
    });
  }

  const overdue = await db
    .select({ id: invoices.id, account: invoices.account })
    .from(invoices)
    .innerJoin(users, eq(users.account, invoices.account))
    .where(and(eq(invoices.status, "open"), lte(invoices.issuedAt, addDays(now, -policy.overdueDays)), gt(users.collateralMicro, 0n)))
    .limit(500);
  for (const { id, account } of overdue) {
    await db.transaction(async (tx) => {
      await lockAccount(tx, account);
      const b = await readBilling(tx, account, policy, now);
      if (b.invoice?.id !== id || now < b.invoice.overdueAt) return;
      const owed = b.owedMicro > 0n ? b.owedMicro : 0n;
      const seizeMicro = owed < b.collateralMicro ? owed : b.collateralMicro;
      if (seizeMicro === 0n) return;
      const collateralMicro = b.collateralMicro - seizeMicro;
      const cleared = owed === seizeMicro;
      // 上限不超過保證金，正常情況下保證金足以抵付全額；不足時帳單維持待繳，之後的入金會先補上
      await tx
        .update(invoices)
        .set({ seizedMicro: sql`${invoices.seizedMicro} + ${seizeMicro}`, ...(cleared ? { status: "seized", closedAt: now } : {}) })
        .where(eq(invoices.id, id));
      await tx
        .update(users)
        .set({ collateralMicro, tier: Math.max(1, b.tier - 1), cycleStartedAt: cleared && collateralMicro >= policy.minCollateralMicro ? now : null })
        .where(eq(users.account, account));
      result.seized += 1;
    });
  }
  return result;
}

export async function listInvoices(db: Db, account: string, limit = 12) {
  return db
    .select({ id: invoices.id, cycleStart: invoices.cycleStart, cycleEnd: invoices.cycleEnd, usageMicro: invoices.usageMicro, feeMicro: invoices.feeMicro, dueMicro: invoices.dueMicro, status: invoices.status, issuedAt: invoices.issuedAt, closedAt: invoices.closedAt, seizedMicro: invoices.seizedMicro })
    .from(invoices)
    .where(eq(invoices.account, account))
    .orderBy(desc(invoices.issuedAt))
    .limit(limit);
}
