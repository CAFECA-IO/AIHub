import { and, count, eq, isNull, lt } from "drizzle-orm";
import type { Db } from "./index";
import { apiKeys, settings, usedSignInNonces, users } from "./schema";

/** Info: (20261219 - Luphia) 一個帳號最多幾把有效的 API 金鑰（與主控台相同） */
export const MAX_ACTIVE_KEYS = 20;

export type AgentKeyResult =
  | { ok: true; id: string; createdAccount: boolean }
  | { ok: false; code: "nonce_used" | "account_disabled" | "too_many_keys" };

/**
 * Info: (20261219 - Luphia) 代理以自己的金鑰登入後建立 API 金鑰，全部在同一個交易裡：
 * 記下 nonce（已用過就拒絕）→ 沒有帳號就建立（帳號就是代理的地址）→ 檢查停用與金鑰數量 → 建立金鑰。
 */
export async function createAgentApiKey(
  db: Db,
  k: { account: string; nonce: string; nonceExpiresAt: Date; name: string; keyHash: string; keyPrefix: string; limitMicro: bigint | null },
): Promise<AgentKeyResult> {
  return db.transaction(async (tx) => {
    // Info: (20261219 - Luphia) 順手清掉過期的 nonce，資料表不會一直長大
    await tx.delete(usedSignInNonces).where(lt(usedSignInNonces.expiresAt, new Date()));
    const [used] = await tx.insert(usedSignInNonces).values({ nonce: k.nonce, account: k.account, expiresAt: k.nonceExpiresAt }).onConflictDoNothing().returning({ nonce: usedSignInNonces.nonce });
    if (!used) return { ok: false, code: "nonce_used" };

    const created = await tx.insert(users).values({ account: k.account }).onConflictDoNothing().returning({ account: users.account });
    const [u] = await tx.select({ disabledAt: users.disabledAt }).from(users).where(eq(users.account, k.account)).limit(1);
    if (u?.disabledAt) return { ok: false, code: "account_disabled" };
    await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.account, k.account));

    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(apiKeys).where(and(eq(apiKeys.account, k.account), isNull(apiKeys.disabledAt)));
    if (n >= MAX_ACTIVE_KEYS) return { ok: false, code: "too_many_keys" };
    const [row] = await tx.insert(apiKeys).values({ account: k.account, name: k.name, keyHash: k.keyHash, keyPrefix: k.keyPrefix, limitMicro: k.limitMicro }).returning({ id: apiKeys.id });
    return { ok: true, id: row!.id, createdAccount: created.length > 0 };
  });
}

/** Info: (20261219 - Luphia) 撤銷一把金鑰（代理以這把金鑰本身呼叫）；回傳是否有撤銷 */
export async function revokeApiKey(db: Db, id: string, account: string): Promise<boolean> {
  const r = await db
    .update(apiKeys)
    .set({ disabledAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.account, account), isNull(apiKeys.disabledAt)))
    .returning({ id: apiKeys.id });
  return r.length > 0;
}

export async function getSetting(db: Db, key: string): Promise<string | null> {
  const [r] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).limit(1);
  return r?.value ?? null;
}

export async function putSetting(db: Db, key: string, value: string, actor: string): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value, updatedBy: actor })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actor, updatedAt: new Date() } });
}
