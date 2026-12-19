/** Info: (20261219 - Luphia) 內部服務金鑰的管理與統計。呼叫端必須先確認操作者是管理者。 */
import { and, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "./index";
import { monthStartSql } from "./ledger";
import { internalKeyEvents, internalKeys, requests } from "./schema";

export interface NewInternalKeyInput {
  name: string;
  note: string | null;
  budgetMicro: bigint | null;
  keyHash: string;
  keyPrefix: string;
  createdBy: string;
}

export async function createInternalKey(db: Db, k: NewInternalKeyInput): Promise<string> {
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(internalKeys).values(k).returning({ id: internalKeys.id });
    await tx.insert(internalKeyEvents).values({ keyId: row!.id, action: "create", actor: k.createdBy });
    return row!.id;
  });
}

type KeyChange = { action: "pause" | "resume" | "delete" } | { action: "set_budget"; budgetMicro: bigint | null };

/** Info: (20261219 - Luphia) 在同一交易內比對狀態並寫入操作紀錄。永久停用的舊金鑰只允許刪除。 */
export async function changeInternalKey(db: Db, id: string, actor: string, change: KeyChange): Promise<boolean> {
  const { action } = change;
  const patch = change.action === "set_budget" ? { budgetMicro: change.budgetMicro }
    : action === "delete" ? { disabledAt: sql`coalesce(${internalKeys.disabledAt}, now())`, deletedAt: sql`now()`, pausedAt: null }
    : { pausedAt: action === "pause" ? sql`now()` : null };
  return db.transaction(async (tx) => {
    const rows = await tx.update(internalKeys).set(patch)
      .where(and(
        eq(internalKeys.id, id),
        isNull(internalKeys.deletedAt),
        action === "delete" ? undefined : isNull(internalKeys.disabledAt),
        action === "pause" ? isNull(internalKeys.pausedAt) : undefined,
        action === "resume" ? isNotNull(internalKeys.pausedAt) : undefined,
      )).returning({ id: internalKeys.id });
    if (!rows.length) return false;
    await tx.insert(internalKeyEvents).values({ keyId: id, action, actor });
    return true;
  });
}

export async function recordInternalRejection(db: Db, keyId: string, requestId: string, status: number) {
  await db.insert(internalKeyEvents).values({ keyId, action: "reject", requestId, status });
}

export async function recentInternalKeyEvents(db: Db) {
  const e = internalKeyEvents;
  const recent = (rejected: boolean) => db
    .select({ id: e.id, name: internalKeys.name, prefix: internalKeys.keyPrefix, action: e.action, actor: e.actor, requestId: e.requestId, status: e.status, createdAt: e.createdAt })
    .from(e).innerJoin(internalKeys, eq(e.keyId, internalKeys.id))
    .where(rejected ? isNotNull(e.status) : isNull(e.status))
    .orderBy(desc(e.createdAt)).limit(20);
  const [actions, rejections] = await Promise.all([recent(false), recent(true)]);
  return { actions, rejections };
}

/**
 * Info: (20261219 - Luphia) 全部內部金鑰，附本月的成本、請求數與預算用量（進行中的請求以預扣額計，與預算的判斷一致）。
 * 有效的在前，其次依建立時間新到舊。
 */
export async function listInternalKeys(db: Db) {
  const sub = (expr: string) => sql.raw(`(select ${expr} from requests r where r.internal_key_id = "internal_keys"."id" and r.created_at >= (date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei'))`);
  // Info: (20261219 - Luphia) 已入帳本的推論與入帳前被拒的請求互斥。滑動區間跨月時仍連續計算。
  const traffic = (range: ReturnType<typeof sql>) => sql<number>`(
    (select count(*) from requests where internal_key_id = "internal_keys"."id" and ${range}) +
    (select count(*) from internal_key_events where key_id = "internal_keys"."id" and status is not null and ${range})
  )::int`;
  const rows = await db
    .select({
      pausedAt: internalKeys.pausedAt,
      recent: traffic(sql`created_at >= now() - interval '5 minutes'`),
      previous: traffic(sql`created_at >= now() - interval '10 minutes' and created_at < now() - interval '5 minutes'`),
      rejected: sql<number>`(select count(*) from internal_key_events where key_id = "internal_keys"."id"
        and status is not null and created_at >= now() - interval '5 minutes')::int`,
      pausedRejects: sql<number>`(select count(*) from internal_key_events where key_id = "internal_keys"."id"
        and status = 401 and created_at >= "internal_keys"."paused_at")::int`,
      lastReject: sql<string | null>`(select request_id from internal_key_events where key_id = "internal_keys"."id"
        and status is not null order by created_at desc limit 1)`,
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
    .where(isNull(internalKeys.deletedAt))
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
  const [row] = await db.select({ id: internalKeys.id, disabledAt: internalKeys.disabledAt, pausedAt: internalKeys.pausedAt }).from(internalKeys).where(eq(internalKeys.keyHash, k.keyHash)).limit(1);
  return { id: row!.id, disabled: row!.disabledAt !== null || row!.pausedAt !== null };
}
