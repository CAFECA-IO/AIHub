/**
 * 計費週期的整合測試，需要真的 PostgreSQL：
 *   TEST_DATABASE_URL=postgres://… pnpm --filter @aihub/db test
 * 沒有設定 TEST_DATABASE_URL 時整組略過。測試會清空該資料庫的 public schema。
 */
import { fileURLToPath } from "node:url";
import { addDays } from "@aihub/billing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adjustBalance, beginRequest, createDb, creditDeposit, finishRequest, getBilling, getSpendableMicro, listInvoices, runBillingCycle, runMigrations, type BeginRequest, type Db } from "./index";

const url = process.env.TEST_DATABASE_URL;
const usd = (n: number) => BigInt(Math.round(n * 1_000_000));
const T0 = new Date("2027-01-01T00:00:00Z");
const day = (n: number) => addDays(T0, n);

let seq = 0;
const newAccount = () => `0x${(++seq).toString(16).padStart(40, "0")}`;

describe.skipIf(!url)("billing cycle (PostgreSQL)", () => {
  let handle: ReturnType<typeof createDb>;
  let db: Db;

  beforeAll(async () => {
    handle = createDb(url!, { max: 30 });
    db = handle.db;
    await db.execute(sql`drop schema if exists public cascade`);
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`create schema public`);
    await runMigrations(url!, fileURLToPath(new URL("../migrations", import.meta.url)));
  });
  afterAll(() => handle?.close());
  // 週期排程會處理所有帳號，每個測試從空的資料開始
  beforeEach(() => db.execute(sql`truncate users cascade`));

  const deposit = (account: string, amount: number, at: Date) =>
    creditDeposit(db, { account, mint: "mint", symbol: "USDC", grossMicro: usd(amount), txSignature: `sig-${++seq}`, eventIndex: 0, slot: 1n }, undefined, at);
  const req = (account: string, reserve: number): BeginRequest => ({ account, apiKeyId: null as unknown as string, keyLimitMicro: null, modelId: "m", provider: "p", stream: false, reserveMicro: usd(reserve) });
  const spend = async (account: string, cost: number, at: Date) => {
    const b = await beginRequest(db, req(account, cost), undefined, at);
    if (!b.ok) throw new Error(`begin refused: ${b.reason}`);
    await finishRequest(db, { requestId: b.requestId, status: "ok", costMicro: usd(cost), promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 1 });
  };

  it("refuses calls until the minimum collateral is deposited", async () => {
    const a = newAccount();
    await deposit(a, 60, T0);
    expect((await getBilling(db, a, undefined, T0)).status).toBe("no_collateral");
    const refused = await beginRequest(db, req(a, 1), undefined, T0);
    expect(refused).toMatchObject({ ok: false, reason: "collateral_required" });

    await deposit(a, 40, day(1));
    const b = await getBilling(db, a, undefined, day(1));
    expect(b).toMatchObject({ status: "active", collateralMicro: usd(100), tier: 1, limitMicro: usd(100), owedMicro: 0n, availableMicro: usd(100) });
    expect(b.cycleStartedAt).toEqual(day(1));
    expect(b.cycleEndsAt).toEqual(day(31));
  });

  it("holds cost plus fee, settles to actual cost plus 5%, and enforces the cycle limit", async () => {
    const a = newAccount();
    await deposit(a, 100, T0);
    const begun = await beginRequest(db, req(a, 10), undefined, day(1));
    expect(begun).toMatchObject({ ok: true, remainingMicro: usd(89.5) });
    expect((await getBilling(db, a, undefined, day(1))).availableMicro).toBe(usd(89.5));
    if (!begun.ok) throw new Error();
    await finishRequest(db, { requestId: begun.requestId, status: "ok", costMicro: usd(4), promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 1 });
    const b = await getBilling(db, a, undefined, day(1));
    expect(b).toMatchObject({ owedMicro: usd(4.2), availableMicro: usd(95.8), collateralMicro: usd(100) });
    // 95.8 可用，最多負擔 91.238096 的原價用量（手續費無條件捨去）
    expect(await getSpendableMicro(db, a, undefined, day(1))).toBe(91_238_096n);
    const tooMuch = await beginRequest(db, req(a, 92), undefined, day(1));
    expect(tooMuch).toMatchObject({ ok: false, reason: "insufficient_balance", availableMicro: usd(95.8) });
    // 上游錯誤：全額退回，不收手續費
    const failed = await beginRequest(db, req(a, 50), undefined, day(1));
    if (!failed.ok) throw new Error();
    await finishRequest(db, { requestId: failed.requestId, status: "error", costMicro: 0n, promptTokens: 0, completionTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 1 });
    expect((await getBilling(db, a, undefined, day(1))).owedMicro).toBe(usd(4.2));
  });

  it("never exceeds the limit under concurrent requests", async () => {
    const a = newAccount();
    await deposit(a, 100, T0);
    const results = await Promise.all(Array.from({ length: 20 }, () => beginRequest(db, req(a, 10), undefined, day(1))));
    expect(results.filter((r) => r.ok)).toHaveLength(9); // 每筆預扣 10.5，上限 100
    expect((await getBilling(db, a, undefined, day(1))).availableMicro).toBe(usd(5.5));
  });

  it("applies an early payment to what is owed first, then to collateral", async () => {
    const a = newAccount();
    await deposit(a, 100, T0);
    await spend(a, 80, day(2)); // 應付 84
    expect((await getBilling(db, a, undefined, day(2))).availableMicro).toBe(usd(16));
    await deposit(a, 134, day(3)); // 84 繳費，50 計入保證金
    const b = await getBilling(db, a, undefined, day(3));
    expect(b).toMatchObject({ owedMicro: 0n, collateralMicro: usd(150), limitMicro: usd(100), availableMicro: usd(100), tier: 1 });
    expect(b.cycleStartedAt).toEqual(T0); // 提前繳費不改變週期

    // 期末：這一期有用量但已繳清，留下已繳的帳單並升一級
    expect(await runBillingCycle(db, undefined, day(30))).toEqual({ invoiced: 0, rolled: 1, seized: 0 });
    const after = await getBilling(db, a, undefined, day(30));
    expect(after).toMatchObject({ status: "active", tier: 2, limitMicro: usd(150) });
    expect(await listInvoices(db, a)).toMatchObject([{ status: "paid", usageMicro: usd(80), feeMicro: usd(4), dueMicro: 0n }]);
  });

  it("invoices at cycle end, suspends until paid, and raises the tier when paid on time", async () => {
    const a = newAccount();
    await deposit(a, 500, T0);
    await spend(a, 40, day(5));
    const pending = await beginRequest(db, req(a, 20), undefined, day(29));
    if (!pending.ok) throw new Error();

    // 週期結束但還有進行中的請求：先不出帳，也不接受新請求
    expect(await runBillingCycle(db, undefined, day(30))).toEqual({ invoiced: 0, rolled: 0, seized: 0 });
    expect(await beginRequest(db, req(a, 1), undefined, day(30))).toMatchObject({ ok: false, reason: "cycle_closing" });
    await finishRequest(db, { requestId: pending.requestId, status: "ok", costMicro: usd(10), promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, latencyMs: 1 });

    expect(await runBillingCycle(db, undefined, day(30))).toEqual({ invoiced: 1, rolled: 0, seized: 0 });
    expect(await runBillingCycle(db, undefined, day(30))).toEqual({ invoiced: 0, rolled: 0, seized: 0 }); // 重跑不會重複出帳
    const due = await getBilling(db, a, undefined, day(31));
    expect(due).toMatchObject({ status: "payment_due", owedMicro: usd(52.5), availableMicro: 0n, cycleStartedAt: null });
    expect(due.invoice).toMatchObject({ usageMicro: usd(50), feeMicro: usd(2.5), onTimeUntil: day(37), overdueAt: day(44) });
    expect(await beginRequest(db, req(a, 1), undefined, day(31))).toMatchObject({ ok: false, reason: "invoice_unpaid", dueMicro: usd(52.5) });

    // 只繳一部分：仍然待繳
    await deposit(a, 50, day(32));
    expect(await getBilling(db, a, undefined, day(32))).toMatchObject({ status: "payment_due", owedMicro: usd(2.5), collateralMicro: usd(500) });
    // 繳清並多付 7.5：多的計入保證金，下一期從繳清時起算
    await deposit(a, 10, day(33));
    const paid = await getBilling(db, a, undefined, day(33));
    expect(paid).toMatchObject({ status: "active", owedMicro: 0n, collateralMicro: usd(507.5), tier: 2, limitMicro: usd(300), availableMicro: usd(300) });
    expect(paid.cycleStartedAt).toEqual(day(33));
    expect(await listInvoices(db, a)).toMatchObject([{ status: "paid", dueMicro: usd(52.5), closedAt: day(33) }]);

    // 第二期的用量只算第二期的請求
    await spend(a, 20, day(40));
    await runBillingCycle(db, undefined, day(63));
    expect((await getBilling(db, a, undefined, day(63))).invoice).toMatchObject({ usageMicro: usd(20), feeMicro: usd(1) });
    // 第 8 天才繳清：不算準時，等級不變
    await deposit(a, 21, day(71));
    expect(await getBilling(db, a, undefined, day(71))).toMatchObject({ status: "active", tier: 2 });
  });

  it("seizes collateral and lowers the tier when an invoice is 14 days overdue", async () => {
    const a = newAccount();
    await deposit(a, 150, T0);
    await adjustBalance(db, { account: a, amountMicro: 1n, note: "noop" }); // 正數調整比照入金
    await db.execute(sql`update users set tier = 2 where account = ${a}`);
    await spend(a, 100, day(1)); // 應付 105
    await runBillingCycle(db, undefined, day(30));
    expect(await runBillingCycle(db, undefined, day(43))).toEqual({ invoiced: 0, rolled: 0, seized: 0 });
    expect(await runBillingCycle(db, undefined, day(44))).toEqual({ invoiced: 0, rolled: 0, seized: 1 });
    const b = await getBilling(db, a, undefined, day(44));
    expect(b).toMatchObject({ status: "no_collateral", owedMicro: 0n, collateralMicro: usd(45) + 1n, tier: 1, invoice: null });
    expect(await listInvoices(db, a)).toMatchObject([{ status: "seized", seizedMicro: usd(105) }]);
    expect(await runBillingCycle(db, undefined, day(45))).toEqual({ invoiced: 0, rolled: 0, seized: 0 });

    await deposit(a, 60, day(50)); // 補回最低保證金後恢復
    const back = await getBilling(db, a, undefined, day(50));
    expect(back).toMatchObject({ status: "active", collateralMicro: usd(105) + 1n });
    expect(back.cycleStartedAt).toEqual(day(50));
  });

  it("rolls an unused cycle forward without an invoice or a tier change", async () => {
    const a = newAccount();
    await deposit(a, 100, T0);
    expect(await runBillingCycle(db, undefined, day(29))).toEqual({ invoiced: 0, rolled: 0, seized: 0 });
    expect(await runBillingCycle(db, undefined, day(30))).toEqual({ invoiced: 0, rolled: 1, seized: 0 });
    const b = await getBilling(db, a, undefined, day(30));
    expect(b).toMatchObject({ status: "active", tier: 1 });
    expect(b.cycleStartedAt).toEqual(day(30));
    expect(await listInvoices(db, a)).toEqual([]);
  });

  it("credits a chain event only once", async () => {
    const a = newAccount();
    const d = { account: a, mint: "mint", symbol: "USDC", grossMicro: usd(100), txSignature: "dup", eventIndex: 3, slot: 9n };
    expect(await creditDeposit(db, d, undefined, T0)).toBe(true);
    expect(await creditDeposit(db, d, undefined, T0)).toBe(false);
    expect((await getBilling(db, a, undefined, T0)).collateralMicro).toBe(usd(100));
  });
});
