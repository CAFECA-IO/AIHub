/** Info: (20261219 - Luphia) 內部服務金鑰的管理與統計。呼叫端必須先確認操作者是管理者。 */
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { Db } from "./index";
import { monthStartSql } from "./ledger";
import { internalKeys, requests } from "./schema";

export interface NewInternalKeyInput {
  name: string;
  note: string | null;
  budgetMicro: bigint | null;
  keyHash: string;
  keyPrefix: string;
  createdBy: string;
}

export async function createInternalKey(db: Db, k: NewInternalKeyInput): Promise<string> {
  const [row] = await db.insert(internalKeys).values(k).returning({ id: internalKeys.id });
  return row!.id;
}

/** Info: (20261219 - Luphia) 停用（不可恢復）。已停用或不存在時回傳 false。 */
export async function disableInternalKey(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .update(internalKeys)
    .set({ disabledAt: sql`now()` })
    .where(and(eq(internalKeys.id, id), isNull(internalKeys.disabledAt)))
    .returning({ id: internalKeys.id });
  return rows.length > 0;
}

/** Info: (20261219 - Luphia) 修改每月預算；只能改有效的金鑰 */
export async function setInternalKeyBudget(db: Db, id: string, budgetMicro: bigint | null): Promise<boolean> {
  const rows = await db
    .update(internalKeys)
    .set({ budgetMicro })
    .where(and(eq(internalKeys.id, id), isNull(internalKeys.disabledAt)))
    .returning({ id: internalKeys.id });
  return rows.length > 0;
}

/**
 * Info: (20261219 - Luphia) 全部內部金鑰，附本月的成本、請求數與預算用量（進行中的請求以預扣額計，與預算的判斷一致）。
 * 有效的在前，其次依建立時間新到舊。
 */
export async function listInternalKeys(db: Db) {
  const sub = (expr: string) => sql.raw(`(select ${expr} from requests r where r.internal_key_id = "internal_keys"."id" and r.created_at >= (date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei'))`);
  const rows = await db
    .select({
      id: internalKeys.id,
      name: internalKeys.name,
      note: internalKeys.note,
      prefix: internalKeys.keyPrefix,
      budgetMicro: internalKeys.budgetMicro,
      createdBy: internalKeys.createdBy,
      createdAt: internalKeys.createdAt,
      disabledAt: internalKeys.disabledAt,
      lastUsedAt: internalKeys.lastUsedAt,
      cost: sql<string>`coalesce(${sub("sum(r.cost_micro)")}, 0)::text`,
      used: sql<string>`coalesce(${sub("sum(case when r.status = 'pending' then r.reserve_micro else r.cost_micro end)")}, 0)::text`,
      n: sql<number>`coalesce(${sub("count(*)")}, 0)::int`,
      knowledge: sql<number>`(select count(*) from knowledge_items ki where ki.internal_key_id = "internal_keys"."id")::int`,
    })
    .from(internalKeys)
    .orderBy(sql`${internalKeys.disabledAt} is not null`, desc(internalKeys.createdAt));
  return rows.map(({ cost, used, n, ...k }) => ({ ...k, monthCostMicro: BigInt(cost), monthUsedMicro: BigInt(used), monthRequests: n }));
}

/** Info: (20261219 - Luphia) 本月全站上游成本：使用者與內部服務分開 */
export async function monthCostBySource(db: Db): Promise<{ userMicro: bigint; internalMicro: bigint; internalRequests: number }> {
  const [r] = await db
    .select({
      user: sql<string>`coalesce(sum(${requests.costMicro}) filter (where ${requests.account} is not null), 0)::text`,
      internal: sql<string>`coalesce(sum(${requests.costMicro}) filter (where ${requests.internalKeyId} is not null), 0)::text`,
      n: sql<number>`(count(*) filter (where ${requests.internalKeyId} is not null))::int`,
    })
    .from(requests)
    .where(gte(requests.createdAt, monthStartSql));
  return { userMicro: BigInt(r?.user ?? "0"), internalMicro: BigInt(r?.internal ?? "0"), internalRequests: r?.n ?? 0 };
}


/** Info: (20261219 - Luphia) 系統自己使用的內部金鑰（例如成本估算）：以金鑰雜湊找出，不存在時建立。回傳金鑰 id 與是否已停用。 */
export async function ensureSystemInternalKey(db: Db, k: { name: string; note: string; keyHash: string; keyPrefix: string }): Promise<{ id: string; disabled: boolean }> {
  await db.insert(internalKeys).values({ ...k, budgetMicro: null, createdBy: "system" }).onConflictDoNothing({ target: internalKeys.keyHash });
  const [row] = await db.select({ id: internalKeys.id, disabledAt: internalKeys.disabledAt }).from(internalKeys).where(eq(internalKeys.keyHash, k.keyHash)).limit(1);
  return { id: row!.id, disabled: row!.disabledAt !== null };
}
