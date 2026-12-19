/** Info: (20261219 - Luphia) 管理後臺的查詢：全站的使用者、金流與系統狀態。呼叫端必須先確認操作者是管理者。 */
import { and, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "./index";
import { getBalanceMicro } from "./queries";
import { apiKeys, chainState, deposits, ledgerEntries, requests, users } from "./schema";

const count = sql<number>`count(*)::int`;
const sumText = (col: unknown) => sql<string>`coalesce(sum(${col}), 0)::text`;

export interface AdminOverview {
  users: number;
  newUsers: number;
  /** Info: (20261219 - Luphia) 全站尚未用掉的額度：所有帳本分錄的總和 */
  totalBalanceMicro: bigint;
  /** Info: (20261219 - Luphia) 使用者的請求（不含內部服務） */
  today: { requests: number; costMicro: bigint };
  /** Info: (20261219 - Luphia) 內部服務金鑰今日的請求與成本 */
  todayInternal: { requests: number; costMicro: bigint };
  month: { deposits: number; grossMicro: bigint; feeMicro: bigint };
  /** Info: (20261219 - Luphia) 進行中超過 stuckMinutes 分鐘的請求數 */
  stuckRequests: number;
  lastHour: { requests: number; failed: number };
}

export async function adminOverview(db: Db, o: { monthStart: Date; todayStart: Date; stuckMinutes: number }): Promise<AdminOverview> {
  const [[u], [nu], [bal], [today], [dep], [stuck], [hour], [todayInt]] = await Promise.all([
    db.select({ n: count }).from(users),
    db.select({ n: count }).from(users).where(gte(users.createdAt, o.monthStart)),
    db.select({ total: sumText(ledgerEntries.amountMicro) }).from(ledgerEntries),
    db.select({ n: count, cost: sumText(requests.costMicro) }).from(requests).where(and(gte(requests.createdAt, o.todayStart), isNotNull(requests.account))),
    db.select({ n: count, gross: sumText(deposits.grossMicro), fee: sumText(deposits.feeMicro) }).from(deposits).where(gte(deposits.createdAt, o.monthStart)),
    db
      .select({ n: count })
      .from(requests)
      .where(and(eq(requests.status, "pending"), lt(requests.createdAt, sql`now() - make_interval(mins => ${o.stuckMinutes})`))),
    db
      .select({ n: count, failed: sql<number>`count(*) filter (where ${requests.status} = 'error')::int` })
      .from(requests)
      .where(gte(requests.createdAt, sql`now() - interval '1 hour'`)),
    db.select({ n: count, cost: sumText(requests.costMicro) }).from(requests).where(and(gte(requests.createdAt, o.todayStart), isNotNull(requests.internalKeyId))),
  ]);
  return {
    users: u?.n ?? 0,
    newUsers: nu?.n ?? 0,
    totalBalanceMicro: BigInt(bal?.total ?? "0"),
    today: { requests: today?.n ?? 0, costMicro: BigInt(today?.cost ?? "0") },
    todayInternal: { requests: todayInt?.n ?? 0, costMicro: BigInt(todayInt?.cost ?? "0") },
    month: { deposits: dep?.n ?? 0, grossMicro: BigInt(dep?.gross ?? "0"), feeMicro: BigInt(dep?.fee ?? "0") },
    stuckRequests: stuck?.n ?? 0,
    lastHour: { requests: hour?.n ?? 0, failed: hour?.failed ?? 0 },
  };
}

/** Info: (20261219 - Luphia) chain-worker 寫入的狀態：各鍵的值與更新時間 */
export async function listChainState(db: Db) {
  return db.select().from(chainState);
}

// Info: (20261219 - Luphia) 子查詢裡引用外層的 users.account 時必須寫出資料表名稱
const balanceOf = sql<string>`coalesce((select sum(l.amount_micro) from ledger_entries l where l.account = "users"."account"), 0)`;

export interface UserListFilter {
  /** Info: (20261219 - Luphia) 帳號地址或代稱的一部分 */
  q?: string;
  status?: "active" | "disabled";
  sort?: "balance" | "spend" | "login";
  /** Info: (20261219 - Luphia) 「本月花費」的起算時間 */
  monthStart: Date;
}

function userWhere(f: UserListFilter): SQL | undefined {
  const c: SQL[] = [];
  if (f.q) {
    // Info: (20261219 - Luphia) 把使用者輸入中的萬用字元當成一般字元
    const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    c.push(or(ilike(users.account, like), ilike(users.handle, like))!);
  }
  if (f.status === "active") c.push(isNull(users.disabledAt));
  if (f.status === "disabled") c.push(isNotNull(users.disabledAt));
  return c.length ? and(...c) : undefined;
}

export async function countUsers(db: Db, f: UserListFilter): Promise<number> {
  const [r] = await db.select({ n: count }).from(users).where(userWhere(f));
  return r?.n ?? 0;
}

export async function listUsers(db: Db, f: UserListFilter, page: { limit: number; offset: number }) {
  // Info: (20261219 - Luphia) 手寫的 SQL 片段不會套用欄位的型別轉換，日期要自己轉成字串
  const spend = sql<string>`coalesce((select sum(r.cost_micro) from requests r where r.account = "users"."account" and r.created_at >= ${f.monthStart.toISOString()}::timestamptz), 0)`;
  const keys = sql<number>`(select count(*) from api_keys k where k.account = "users"."account" and k.disabled_at is null)::int`;
  const order = f.sort === "spend" ? desc(spend) : f.sort === "login" ? sql`${users.lastLoginAt} desc nulls last` : desc(balanceOf);
  const rows = await db
    .select({ account: users.account, handle: users.handle, disabledAt: users.disabledAt, lastLoginAt: users.lastLoginAt, createdAt: users.createdAt, balance: sql<string>`${balanceOf}::text`, spend: sql<string>`${spend}::text`, keys })
    .from(users)
    .where(userWhere(f))
    .orderBy(order, users.account)
    .limit(page.limit)
    .offset(page.offset);
  return rows.map(({ balance, spend: s, ...u }) => ({ ...u, balanceMicro: BigInt(balance), monthSpendMicro: BigInt(s) }));
}

export async function getUserDetail(db: Db, account: string) {
  const [u] = await db.select().from(users).where(eq(users.account, account)).limit(1);
  if (!u) return null;
  const [[bal], [dep], [spent], [keys]] = await Promise.all([
    getBalanceMicro(db, account).then((total) => ({ total: total.toString() })).then((r) => [r]),
    db.select({ gross: sumText(deposits.grossMicro) }).from(deposits).where(eq(deposits.account, account)),
    db.select({ cost: sumText(requests.costMicro), n: count }).from(requests).where(eq(requests.account, account)),
    db
      .select({ total: count, active: sql<number>`count(*) filter (where ${apiKeys.disabledAt} is null)::int` })
      .from(apiKeys)
      .where(eq(apiKeys.account, account)),
  ]);
  return {
    ...u,
    balanceMicro: BigInt(bal?.total ?? "0"),
    depositedMicro: BigInt(dep?.gross ?? "0"),
    spentMicro: BigInt(spent?.cost ?? "0"),
    requests: spent?.n ?? 0,
    keys: { total: keys?.total ?? 0, active: keys?.active ?? 0 },
  };
}

/** Info: (20261219 - Luphia) 停用或恢復帳號。停用後 API 金鑰與登入都立即失效。回傳帳號是否存在。 */
export async function setUserDisabled(db: Db, account: string, disabled: boolean): Promise<boolean> {
  const rows = await db
    .update(users)
    .set({ disabledAt: disabled ? sql`coalesce(${users.disabledAt}, now())` : null })
    .where(eq(users.account, account))
    .returning({ account: users.account });
  return rows.length > 0;
}

export type LedgerType = "deposit" | "fee" | "reserve" | "settle" | "adjust" | "coupon" | "coupon_expire" | "plan_fee";
export interface LedgerFilter {
  account?: string;
  type?: LedgerType;
}
const ledgerWhere = (f: LedgerFilter) => {
  const c: SQL[] = [];
  if (f.account) c.push(eq(ledgerEntries.account, f.account));
  if (f.type) c.push(eq(ledgerEntries.type, f.type));
  return c.length ? and(...c) : undefined;
};

export async function countLedger(db: Db, f: LedgerFilter): Promise<number> {
  const [r] = await db.select({ n: count }).from(ledgerEntries).where(ledgerWhere(f));
  return r?.n ?? 0;
}

export async function listLedger(db: Db, f: LedgerFilter, page: { limit: number; offset: number }) {
  return db
    .select({ id: ledgerEntries.id, createdAt: ledgerEntries.createdAt, account: ledgerEntries.account, type: ledgerEntries.type, amountMicro: ledgerEntries.amountMicro, note: ledgerEntries.note, requestId: ledgerEntries.requestId, txHash: deposits.txHash })
    .from(ledgerEntries)
    .leftJoin(deposits, eq(deposits.id, ledgerEntries.depositId))
    .where(ledgerWhere(f))
    .orderBy(desc(ledgerEntries.id))
    .limit(page.limit)
    .offset(page.offset);
}

export async function listAllDeposits(db: Db, limit = 20) {
  return db
    .select({ id: deposits.id, createdAt: deposits.createdAt, account: deposits.account, chain: deposits.chain, symbol: deposits.symbol, amountRaw: deposits.amountRaw, rateMicro: deposits.rateMicro, grossMicro: deposits.grossMicro, feeMicro: deposits.feeMicro, creditMicro: deposits.creditMicro, txHash: deposits.txHash })
    .from(deposits)
    .orderBy(desc(deposits.createdAt))
    .limit(limit);
}

/**
 * Info: (20261219 - Luphia) 入金對帳：入金紀錄（一筆鏈上事件一筆）的總額，應等於帳本中入金與手續費分錄的總額。
 * 兩邊不一致代表有入金沒有記入帳本，或帳本被記了沒有對應事件的入金。
 */
export async function depositReconciliation(db: Db, o: { contract?: string | null } = {}) {
  const [[d], [l], [c]] = await Promise.all([
    db.select({ n: count, gross: sumText(deposits.grossMicro), fee: sumText(deposits.feeMicro) }).from(deposits),
    db
      .select({
        gross: sql<string>`coalesce(sum(${ledgerEntries.amountMicro}) filter (where ${ledgerEntries.type} = 'deposit'), 0)::text`,
        fee: sql<string>`coalesce(-sum(${ledgerEntries.amountMicro}) filter (where ${ledgerEntries.type} = 'fee'), 0)::text`,
      })
      .from(ledgerEntries),
    // Info: (20261219 - Luphia) 目前這個入金合約已入帳的筆數（依合約的序號計），可與合約的 seq 對照
    o.contract ? db.select({ n: count }).from(deposits).where(and(eq(deposits.contract, o.contract), isNotNull(deposits.seq))) : Promise.resolve([{ n: 0 }]),
  ]);
  const deposited = { count: d?.n ?? 0, grossMicro: BigInt(d?.gross ?? "0"), feeMicro: BigInt(d?.fee ?? "0") };
  const ledger = { grossMicro: BigInt(l?.gross ?? "0"), feeMicro: BigInt(l?.fee ?? "0") };
  return { deposited, ledger, chainCount: c?.n ?? 0, consistent: deposited.grossMicro === ledger.grossMicro && deposited.feeMicro === ledger.feeMicro };
}
