import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "./index";
import { apiKeys, ledgerEntries, users } from "./schema";

export interface ActiveApiKey {
  id: string;
  account: string;
  name: string;
  keyPrefix: string;
  limitMicro: bigint | null;
}

/** 以金鑰雜湊找出可用的 API Key；金鑰或帳號被停用時回傳 null */
export async function findActiveApiKey(db: Db, keyHash: string): Promise<ActiveApiKey | null> {
  const [row] = await db
    .select({ id: apiKeys.id, account: apiKeys.account, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix, limitMicro: apiKeys.limitMicro })
    .from(apiKeys)
    .innerJoin(users, eq(users.account, apiKeys.account))
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.disabledAt), isNull(users.disabledAt)))
    .limit(1);
  return row ?? null;
}

/** 更新最後使用時間；一分鐘內用過就不寫入，避免每次請求都更新資料列 */
export async function touchApiKey(db: Db, id: string): Promise<void> {
  await db
    .update(apiKeys)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(apiKeys.id, id), or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, sql`now() - interval '1 minute'`))));
}

/** 餘額 = 帳本分錄總和（micro-USD） */
export async function getBalanceMicro(db: Db, account: string): Promise<bigint> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${ledgerEntries.amountMicro}), 0)::text` })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.account, account));
  return BigInt(row?.total ?? "0");
}
