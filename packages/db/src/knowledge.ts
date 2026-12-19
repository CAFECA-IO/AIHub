/** Info: (20261219 - Luphia) 知識經驗的存取。內容已在呼叫端加密；這裡只處理中繼資料與密文。 */
import { and, desc, eq, gte, lt, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "./index";
import { knowledgeItems } from "./schema";

export type KnowledgeOwner = { account: string } | { internalKeyId: string };

const ownerCond = (o: KnowledgeOwner): SQL => ("account" in o ? eq(knowledgeItems.account, o.account) : eq(knowledgeItems.internalKeyId, o.internalKeyId));

export type NewKnowledge = typeof knowledgeItems.$inferInsert & { id: string };

export async function insertKnowledge(db: Db, k: NewKnowledge): Promise<void> {
  await db.insert(knowledgeItems).values(k).onConflictDoNothing({ target: knowledgeItems.requestId });
}

export interface KnowledgeFilter {
  since?: Date;
  until?: Date;
  modelId?: string;
  apiKeyId?: string;
}

function where(o: KnowledgeOwner, f: KnowledgeFilter = {}): SQL {
  const c: SQL[] = [ownerCond(o)];
  if (f.since) c.push(gte(knowledgeItems.createdAt, f.since));
  if (f.until) c.push(lt(knowledgeItems.createdAt, f.until));
  if (f.modelId) c.push(eq(knowledgeItems.modelId, f.modelId));
  if (f.apiKeyId) c.push(eq(knowledgeItems.apiKeyId, f.apiKeyId));
  return and(...c)!;
}

export async function knowledgeStats(db: Db, o: KnowledgeOwner, monthStart: Date) {
  const [r] = await db
    .select({
      n: sql<number>`count(*)::int`,
      month: sql<number>`(count(*) filter (where ${knowledgeItems.createdAt} >= ${monthStart.toISOString()}::timestamptz))::int`,
      prompt: sql<string>`coalesce(sum(${knowledgeItems.promptTokens}), 0)::text`,
      completion: sql<string>`coalesce(sum(${knowledgeItems.completionTokens}), 0)::text`,
      bytes: sql<string>`coalesce(sum(${knowledgeItems.bytes}), 0)::text`,
      first: sql<Date | null>`min(${knowledgeItems.createdAt})`,
    })
    .from(knowledgeItems)
    .where(ownerCond(o));
  return { count: r?.n ?? 0, month: r?.month ?? 0, promptTokens: Number(r?.prompt ?? 0), completionTokens: Number(r?.completion ?? 0), bytes: Number(r?.bytes ?? 0), first: r?.first ? new Date(r.first) : null };
}

/** Info: (20261219 - Luphia) 列表（不含內容，只有加密的開頭摘要） */
export async function listKnowledge(db: Db, o: KnowledgeOwner, page: { limit: number; offset: number }) {
  return db
    .select({ id: knowledgeItems.id, createdAt: knowledgeItems.createdAt, modelId: knowledgeItems.modelId, format: knowledgeItems.format, promptTokens: knowledgeItems.promptTokens, completionTokens: knowledgeItems.completionTokens, preview: knowledgeItems.preview })
    .from(knowledgeItems)
    .where(ownerCond(o))
    .orderBy(desc(knowledgeItems.createdAt), desc(knowledgeItems.id))
    .limit(page.limit)
    .offset(page.offset);
}

/**
 * Info: (20261219 - Luphia) 依時間由舊到新分批讀出內容，供下載；cursor 為上一批最後一筆。
 * 游標的時間用資料庫原本的文字表示：PostgreSQL 精確到微秒，JavaScript 的 Date 只到毫秒，用 Date 比較會一直讀到同一筆。
 */
export async function knowledgeBatch(db: Db, o: KnowledgeOwner, f: KnowledgeFilter, after: { cursorTs: string; id: string } | null, limit = 200) {
  const cursor = after ? or(sql`${knowledgeItems.createdAt} > ${after.cursorTs}::timestamptz`, and(sql`${knowledgeItems.createdAt} = ${after.cursorTs}::timestamptz`, sql`${knowledgeItems.id} > ${after.id}`)) : undefined;
  return db
    .select({ id: knowledgeItems.id, createdAt: knowledgeItems.createdAt, cursorTs: sql<string>`${knowledgeItems.createdAt}::text`, modelId: knowledgeItems.modelId, format: knowledgeItems.format, promptTokens: knowledgeItems.promptTokens, completionTokens: knowledgeItems.completionTokens, payload: knowledgeItems.payload, apiKeyId: knowledgeItems.apiKeyId })
    .from(knowledgeItems)
    .where(cursor ? and(where(o, f), cursor) : where(o, f))
    .orderBy(knowledgeItems.createdAt, knowledgeItems.id)
    .limit(limit);
}

export async function countKnowledge(db: Db, o: KnowledgeOwner, f: KnowledgeFilter = {}): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(knowledgeItems).where(where(o, f));
  return r?.n ?? 0;
}

/** Info: (20261219 - Luphia) 刪除一筆（只能刪自己的）。回傳是否刪除。 */
export async function deleteKnowledgeItem(db: Db, o: KnowledgeOwner, id: string): Promise<boolean> {
  const rows = await db.delete(knowledgeItems).where(and(ownerCond(o), eq(knowledgeItems.id, id))).returning({ id: knowledgeItems.id });
  return rows.length > 0;
}

/** Info: (20261219 - Luphia) 刪除全部，回傳筆數 */
export async function deleteAllKnowledge(db: Db, o: KnowledgeOwner): Promise<number> {
  const rows = await db.delete(knowledgeItems).where(ownerCond(o)).returning({ id: knowledgeItems.id });
  return rows.length;
}

/** Info: (20261219 - Luphia) 有知識經驗的模型（篩選用） */
export async function knowledgeModels(db: Db, o: KnowledgeOwner): Promise<string[]> {
  const rows = await db.selectDistinct({ m: knowledgeItems.modelId }).from(knowledgeItems).where(ownerCond(o)).orderBy(knowledgeItems.modelId);
  return rows.map((r) => r.m);
}
