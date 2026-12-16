/** Locutus 節點的登錄與收據。管理用的函式，呼叫端必須先確認操作者是管理者。 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import { locutusNodes, locutusReceipts } from "./schema";

export type LocutusNodeRow = typeof locutusNodes.$inferSelect;
export type NewLocutusReceipt = typeof locutusReceipts.$inferInsert;

const ADDRESS = /^0x[0-9a-f]{40}$/;

/** 節點地址一律以小寫保存與比對；格式不對回傳 null */
export function normalizeNodeAddress(address: string): string | null {
  const a = address.trim().toLowerCase();
  return ADDRESS.test(a) ? a : null;
}

/** 已登錄且啟用的節點；集線器在 hello 時查詢 */
export async function findEnabledLocutusNode(db: Db, address: string): Promise<LocutusNodeRow | null> {
  const a = normalizeNodeAddress(address);
  if (!a) return null;
  const [row] = await db.select().from(locutusNodes).where(and(eq(locutusNodes.address, a), eq(locutusNodes.enabled, true))).limit(1);
  return row ?? null;
}

export async function listLocutusNodes(db: Db): Promise<LocutusNodeRow[]> {
  return db.select().from(locutusNodes).orderBy(asc(locutusNodes.createdAt), asc(locutusNodes.address));
}

/** 登錄節點，或更新已登錄節點的名稱。地址格式不對回傳 false。 */
export async function upsertLocutusNode(db: Db, address: string, name: string): Promise<boolean> {
  const a = normalizeNodeAddress(address);
  if (!a) return false;
  await db
    .insert(locutusNodes)
    .values({ address: a, name })
    .onConflictDoUpdate({ target: locutusNodes.address, set: { name, updatedAt: sql`now()` } });
  return true;
}

/** 啟用或停用；節點不存在回傳 false。停用後集線器在下一次 hello 拒絕它（已連線的要由集線器另外切斷）。 */
export async function setLocutusNodeEnabled(db: Db, address: string, enabled: boolean): Promise<boolean> {
  const a = normalizeNodeAddress(address);
  if (!a) return false;
  const rows = await db.update(locutusNodes).set({ enabled, updatedAt: sql`now()` }).where(eq(locutusNodes.address, a)).returning({ address: locutusNodes.address });
  return rows.length > 0;
}

/** 節點連上時記錄時間與程式版本 */
export async function touchLocutusNode(db: Db, address: string, agent: string | null): Promise<void> {
  await db.update(locutusNodes).set({ lastSeenAt: sql`now()`, agent }).where(eq(locutusNodes.address, address.toLowerCase()));
}

/** 寫入收據；同一個派單編號只留第一筆 */
export async function insertLocutusReceipt(db: Db, r: NewLocutusReceipt): Promise<void> {
  await db.insert(locutusReceipts).values(r).onConflictDoNothing({ target: locutusReceipts.jobId });
}
