import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { DEFAULT_CYCLE_POLICY, type CyclePolicy } from "@aihub/billing";
import { applyCredit } from "./cycle";
import type { Db } from "./index";
import { chainState, deposits, users, vaults } from "./schema";

export interface NewDeposit {
  account: string;
  mint: string;
  symbol: string;
  grossMicro: bigint;
  txSignature: string;
  /** 事件在交易中的位置，同一筆交易內唯一 */
  eventIndex: number;
  slot: bigint;
}

/**
 * 把一筆鏈上歸集事件入帳：全額記入帳號，先抵應付金額，剩下的計入保證金；入金時不收手續費。
 * 以（交易簽章, 事件位置）為唯一鍵，重複處理同一事件不會重複入帳。回傳是否為新入帳。
 * 事件中的帳號若從未登入過，會先建立使用者，對方登入後即可使用。
 */
export async function creditDeposit(db: Db, d: NewDeposit, policy: CyclePolicy = DEFAULT_CYCLE_POLICY, now: Date = new Date()): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.insert(users).values({ account: d.account }).onConflictDoNothing();
    const [row] = await tx
      .insert(deposits)
      .values({ account: d.account, mint: d.mint, symbol: d.symbol, grossMicro: d.grossMicro, feeMicro: 0n, creditMicro: d.grossMicro, txSignature: d.txSignature, eventIndex: d.eventIndex, slot: d.slot })
      .onConflictDoNothing({ target: [deposits.txSignature, deposits.eventIndex] })
      .returning({ id: deposits.id });
    if (!row) return false;
    const { toCollateralMicro } = await applyCredit(tx, { account: d.account, amountMicro: d.grossMicro, type: "deposit", depositId: row.id }, policy, now);
    await tx.update(deposits).set({ collateralMicro: toCollateralMicro }).where(eq(deposits.id, row.id));
    return true;
  });
}

/** 使用者要求入金位址：建立金庫紀錄（已存在則不變） */
export async function requestVault(db: Db, account: string): Promise<void> {
  await db.insert(vaults).values({ account }).onConflictDoNothing();
}

export async function getVault(db: Db, account: string) {
  const [v] = await db.select().from(vaults).where(eq(vaults.account, account)).limit(1);
  return v ?? null;
}

/** 已要求但鏈上代幣帳戶尚未建立的金庫 */
export async function listUnopenedVaults(db: Db, limit = 20) {
  return db.select({ account: vaults.account }).from(vaults).where(isNull(vaults.openedAt)).orderBy(vaults.requestedAt).limit(limit);
}

export async function markVaultOpened(db: Db, v: { account: string; vaultAddress: string; usdcTokenAccount: string }): Promise<void> {
  await db
    .update(vaults)
    .set({ vaultAddress: v.vaultAddress, usdcTokenAccount: v.usdcTokenAccount, openedAt: sql`now()` })
    .where(eq(vaults.account, v.account));
}

export async function listOpenVaults(db: Db) {
  return db
    .select({ account: vaults.account, usdcTokenAccount: vaults.usdcTokenAccount })
    .from(vaults)
    .where(and(isNotNull(vaults.openedAt), isNotNull(vaults.usdcTokenAccount)));
}

export async function updateVaultPending(db: Db, account: string, pendingUsdcMicro: bigint): Promise<void> {
  await db.update(vaults).set({ pendingUsdcMicro, checkedAt: sql`now()` }).where(eq(vaults.account, account));
}

/**
 * 入金程式換了（例如從開發用的臨時 ID 換成正式 ID，或程式重新部署）：入金位址由程式 ID 衍生，
 * 舊位址全部失效。把所有金庫退回「已要求、未建立」，chain-worker 會在新程式下重新建立；
 * 已入帳的入金紀錄與帳本不受影響。回傳重設的金庫數。
 */
export async function resetVaults(db: Db): Promise<number> {
  const rows = await db
    .update(vaults)
    .set({ vaultAddress: null, usdcTokenAccount: null, openedAt: null, pendingUsdcMicro: 0n, checkedAt: null })
    .returning({ account: vaults.account });
  return rows.length;
}

export async function deleteChainState(db: Db, key: string): Promise<void> {
  await db.delete(chainState).where(eq(chainState.key, key));
}

export async function listRecentDeposits(db: Db, account: string, limit = 10) {
  return db
    .select({ id: deposits.id, symbol: deposits.symbol, grossMicro: deposits.grossMicro, feeMicro: deposits.feeMicro, collateralMicro: deposits.collateralMicro, txSignature: deposits.txSignature, createdAt: deposits.createdAt })
    .from(deposits)
    .where(eq(deposits.account, account))
    .orderBy(desc(deposits.createdAt))
    .limit(limit);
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
