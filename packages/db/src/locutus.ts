/** Info: (20261219 - Luphia) Locutus 節點的登錄與收據。管理用的函式，呼叫端必須先確認操作者是管理者。 */
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Db } from "./index";
import { locutusNodes, locutusReceipts, requests } from "./schema";

export type LocutusNodeRow = typeof locutusNodes.$inferSelect;
export type NewLocutusReceipt = typeof locutusReceipts.$inferInsert;

const ADDRESS = /^0x[0-9a-f]{40}$/;

/** Info: (20261219 - Luphia) 節點地址一律以小寫保存與比對；格式不對回傳 null */
export function normalizeNodeAddress(address: string): string | null {
  const a = address.trim().toLowerCase();
  return ADDRESS.test(a) ? a : null;
}

/** Info: (20261219 - Luphia) 已登錄且啟用的節點；集線器在 hello 時查詢 */
export async function findEnabledLocutusNode(db: Db, address: string): Promise<LocutusNodeRow | null> {
  const a = normalizeNodeAddress(address);
  if (!a) return null;
  const [row] = await db.select().from(locutusNodes).where(and(eq(locutusNodes.address, a), eq(locutusNodes.enabled, true))).limit(1);
  return row ?? null;
}

export async function listLocutusNodes(db: Db): Promise<LocutusNodeRow[]> {
  return db.select().from(locutusNodes).orderBy(asc(locutusNodes.createdAt), asc(locutusNodes.address));
}

/** Info: (20261219 - Luphia) 登錄節點，或更新已登錄節點的名稱。地址格式不對回傳 false。 */
export async function upsertLocutusNode(db: Db, address: string, name: string): Promise<boolean> {
  const a = normalizeNodeAddress(address);
  if (!a) return false;
  await db
    .insert(locutusNodes)
    .values({ address: a, name })
    .onConflictDoUpdate({ target: locutusNodes.address, set: { name, updatedAt: sql`now()` } });
  return true;
}

/** Info: (20261219 - Luphia) 啟用或停用；節點不存在回傳 false。停用後集線器在下一次 hello 拒絕它（已連線的要由集線器另外切斷）。 */
export async function setLocutusNodeEnabled(db: Db, address: string, enabled: boolean): Promise<boolean> {
  const a = normalizeNodeAddress(address);
  if (!a) return false;
  const rows = await db.update(locutusNodes).set({ enabled, updatedAt: sql`now()` }).where(eq(locutusNodes.address, a)).returning({ address: locutusNodes.address });
  return rows.length > 0;
}

/** Info: (20261219 - Luphia) 節點連上時記錄時間與程式版本 */
export async function touchLocutusNode(db: Db, address: string, agent: string | null): Promise<void> {
  await db.update(locutusNodes).set({ lastSeenAt: sql`now()`, agent }).where(eq(locutusNodes.address, address.toLowerCase()));
}

/** Info: (20261219 - Luphia) 寫入收據；同一個派單編號只留第一筆 */
export async function insertLocutusReceipt(db: Db, r: NewLocutusReceipt): Promise<void> {
  await db.insert(locutusReceipts).values(r).onConflictDoNothing({ target: locutusReceipts.jobId });
}

export interface LocutusNodeStats extends LocutusNodeRow {
  receipts: number;
  invalidReceipts: number;
}

/** Info: (20261219 - Luphia) 登錄的節點與各自的收據數 */
export async function listLocutusNodesWithStats(db: Db): Promise<LocutusNodeStats[]> {
  const [nodes, counts] = await Promise.all([
    listLocutusNodes(db),
    db
      .select({ address: locutusReceipts.nodeAddress, receipts: sql<number>`count(*)::int`, invalid: sql<number>`count(*) filter (where not ${locutusReceipts.valid})::int` })
      .from(locutusReceipts)
      .groupBy(locutusReceipts.nodeAddress),
  ]);
  const by = new Map(counts.map((c) => [c.address, c]));
  return nodes.map((n) => ({ ...n, receipts: by.get(n.address)?.receipts ?? 0, invalidReceipts: by.get(n.address)?.invalid ?? 0 }));
}

export interface LocutusReceiptView {
  id: bigint;
  createdAt: Date;
  nodeAddress: string;
  model: string;
  promptTokens: number;
  outputTokens: number;
  valid: boolean;
  invalidReason: string | null;
  requestId: string | null;
  /** Info: (20261219 - Luphia) 閘道自己解析的用量（計費依據）；找不到對應的請求時為 null */
  billedPromptTokens: number | null;
  billedCompletionTokens: number | null;
}

/** Info: (20261219 - Luphia) 最近的收據，附上對應請求的計費用量，方便比對 */
export async function recentLocutusReceipts(db: Db, limit = 20): Promise<LocutusReceiptView[]> {
  return db
    .select({
      id: locutusReceipts.id,
      createdAt: locutusReceipts.createdAt,
      nodeAddress: locutusReceipts.nodeAddress,
      model: locutusReceipts.model,
      promptTokens: locutusReceipts.promptTokens,
      outputTokens: locutusReceipts.outputTokens,
      valid: locutusReceipts.valid,
      invalidReason: locutusReceipts.invalidReason,
      requestId: locutusReceipts.requestId,
      billedPromptTokens: requests.promptTokens,
      billedCompletionTokens: requests.completionTokens,
    })
    .from(locutusReceipts)
    .leftJoin(requests, eq(requests.id, locutusReceipts.requestId))
    .orderBy(desc(locutusReceipts.id))
    .limit(limit);
}

export type { LocutusTiming } from "./schema";

// Info: (20270102 - Luphia) 依完成順序讀取最近的分流樣本。逾時與取消也有紀錄，無需假造收據。
export async function recentLocutusTimings(db: Db) {
  return db
    .select({
      id: requests.id,
      modelId: requests.modelId,
      completedAt: requests.completedAt,
      status: requests.status,
      errorCode: requests.errorCode,
      promptTokens: requests.promptTokens,
      completionTokens: requests.completionTokens,
      latencyMs: requests.latencyMs,
      timing: requests.locutusTiming,
    })
    .from(requests)
    .where(and(eq(requests.provider, "locutus"), isNotNull(requests.locutusTiming)))
    .orderBy(desc(requests.completedAt))
    .limit(200);
}
