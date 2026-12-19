import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "./index";
import { apiKeys, internalKeys, ledgerEntries, users } from "./schema";

/** Info: (20261219 - Luphia) 內部服務金鑰在請求紀錄與日誌裡的帳號欄位顯示值 */
export const INTERNAL_ACCOUNT = "internal";

export interface ActiveApiKey {
  id: string;
  /** Info: (20261219 - Luphia) 使用者金鑰為帳號地址；內部金鑰為 INTERNAL_ACCOUNT */
  account: string;
  name: string;
  keyPrefix: string;
  limitMicro: bigint | null;
  /** Info: (20261219 - Luphia) 內部服務金鑰才有：每月預算（null 表示不限） */
  internal?: { budgetMicro: bigint | null };
  /** Info: (20261219 - Luphia) 成功的呼叫是否保存為知識經驗：使用者需方案有效且開啟；內部金鑰一律保存 */
  captureKnowledge?: boolean;
}

/** Info: (20261219 - Luphia) 以金鑰雜湊找出可用的 API Key（使用者金鑰或內部金鑰）；金鑰或帳號被停用時回傳 null */
export async function findActiveApiKey(db: Db, keyHash: string): Promise<ActiveApiKey | null> {
  const key = await lookupGatewayKey(db, keyHash);
  return key && "pausedKeyId" in key ? null : key;
}

/** Info: (20261219 - Luphia) 暫停時只回傳用於拒絕統計的識別碼，不提供可授權的金鑰物件。 */
export async function lookupGatewayKey(db: Db, keyHash: string): Promise<ActiveApiKey | { pausedKeyId: string } | null> {
  const capture = sql<boolean>`exists (select 1 from subscriptions s where s.account = ${apiKeys.account} and s.knowledge_enabled and s.period_end > now())`;
  const [row] = await db
    .select({ id: apiKeys.id, account: apiKeys.account, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix, limitMicro: apiKeys.limitMicro, captureKnowledge: capture })
    .from(apiKeys)
    .innerJoin(users, eq(users.account, apiKeys.account))
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.disabledAt), isNull(users.disabledAt)))
    .limit(1);
  if (row) return row;
  const [ik] = await db
    .select({ id: internalKeys.id, name: internalKeys.name, keyPrefix: internalKeys.keyPrefix, budgetMicro: internalKeys.budgetMicro, pausedAt: internalKeys.pausedAt })
    .from(internalKeys)
    .where(and(eq(internalKeys.keyHash, keyHash), isNull(internalKeys.disabledAt)))
    .limit(1);
  if (!ik) return null;
  if (ik.pausedAt) return { pausedKeyId: ik.id };
  return { id: ik.id, account: INTERNAL_ACCOUNT, name: ik.name, keyPrefix: ik.keyPrefix, limitMicro: null, internal: { budgetMicro: ik.budgetMicro }, captureKnowledge: true };
}

/** Info: (20261219 - Luphia) 更新最後使用時間；一分鐘內用過就不寫入，避免每次請求都更新資料列 */
export async function touchApiKey(db: Db, id: string, internal = false): Promise<void> {
  const t = internal ? internalKeys : apiKeys;
  await db
    .update(t)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(t.id, id), or(isNull(t.lastUsedAt), lt(t.lastUsedAt, sql`now() - interval '1 minute'`))));
}

/**
 * Info: (20261219 - Luphia) 可用額度（micro-USD）= 帳本分錄總和 − 已過到期時間、但排程還沒寫入失效分錄的優惠點數。
 * 後者讓點數一過期就不能再用，不必等排程。
 */
export async function getBalanceMicro(db: Pick<Db, "select" | "execute">, account: string): Promise<bigint> {
  const rows = await db.execute<{ total: string }>(sql`
    select (
      coalesce((select sum(amount_micro) from ledger_entries where account = ${account}), 0)
      - coalesce((select sum(amount_micro - used_micro) from coupon_grants
                  where account = ${account} and expired_at is null and expires_at is not null and expires_at <= now()), 0)
    )::text as total`);
  return BigInt((rows as unknown as { total: string }[])[0]?.total ?? "0");
}
