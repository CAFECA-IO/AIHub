import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import { chainState, deposits, ledgerEntries, users } from "./schema";

export interface NewDeposit {
  account: string;
  /** Info: (20261219 - Luphia) CAIP-2，例如 eip155:28222 */
  chain: string;
  /** Info: (20261219 - Luphia) 入金合約的位址（小寫） */
  contract: string;
  symbol: string;
  /** Info: (20261219 - Luphia) 鏈上收到的數量（最小單位） */
  amountRaw: bigint;
  /** Info: (20261219 - Luphia) 折算用的牌價（1 個完整單位折合多少 micro-USD） */
  rateMicro: bigint;
  payer: string;
  seq: bigint;
  grossMicro: bigint;
  feeMicro: bigint;
  txHash: string;
  /** Info: (20261219 - Luphia) 事件在區塊中的 log 位置 */
  logIndex: number;
  blockNumber: bigint;
}

/**
 * Info: (20261219 - Luphia) 把一筆鏈上入金事件入帳：建立 deposits 紀錄與兩筆帳本分錄（入金全額、手續費）。
 * 以（鏈, 合約, 交易雜湊, log 位置）為唯一鍵，重複處理同一事件不會重複入帳。回傳是否為新入帳。
 * 事件中的帳號若從未登入過，會先建立使用者，額度等對方登入後即可使用。
 */
export async function creditDeposit(db: Db, d: NewDeposit): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.insert(users).values({ account: d.account }).onConflictDoNothing();
    const [row] = await tx
      .insert(deposits)
      .values({ ...d, creditMicro: d.grossMicro - d.feeMicro })
      .onConflictDoNothing({ target: [deposits.chain, deposits.contract, deposits.txHash, deposits.logIndex] })
      .returning({ id: deposits.id });
    if (!row) return false;
    await tx.insert(ledgerEntries).values([
      { account: d.account, type: "deposit", amountMicro: d.grossMicro, depositId: row.id },
      { account: d.account, type: "fee", amountMicro: -d.feeMicro, depositId: row.id, note: "儲值手續費" },
    ]);
    return true;
  });
}

const depositColumns = {
  id: deposits.id,
  chain: deposits.chain,
  symbol: deposits.symbol,
  amountRaw: deposits.amountRaw,
  rateMicro: deposits.rateMicro,
  payer: deposits.payer,
  grossMicro: deposits.grossMicro,
  feeMicro: deposits.feeMicro,
  creditMicro: deposits.creditMicro,
  txHash: deposits.txHash,
  logIndex: deposits.logIndex,
  blockNumber: deposits.blockNumber,
  createdAt: deposits.createdAt,
};

export async function listRecentDeposits(db: Db, account: string, limit = 10) {
  return db.select(depositColumns).from(deposits).where(eq(deposits.account, account)).orderBy(desc(deposits.createdAt)).limit(limit);
}

/** Info: (20261219 - Luphia) 這個帳號在某筆交易裡已入帳的入金（同一筆交易可能有多筆事件） */
export async function findDepositsByTx(db: Db, account: string, txHash: string) {
  return db
    .select(depositColumns)
    .from(deposits)
    .where(and(eq(deposits.account, account), eq(deposits.txHash, txHash.toLowerCase())))
    .orderBy(deposits.logIndex);
}

export async function deleteChainState(db: Db, key: string): Promise<void> {
  await db.delete(chainState).where(eq(chainState.key, key));
}

export async function getChainState(db: Db, key: string): Promise<string | null> {
  const [r] = await db.select({ value: chainState.value }).from(chainState).where(eq(chainState.key, key)).limit(1);
  return r?.value ?? null;
}

export async function setChainState(db: Db, key: string, value: string): Promise<void> {
  await db
    .insert(chainState)
    .values({ key, value })
    .onConflictDoUpdate({ target: chainState.key, set: { value, updatedAt: sql`now()` } });
}
