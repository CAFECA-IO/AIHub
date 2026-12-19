import { and, desc, eq, gte, lt, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "./index";
import { apiKeys, internalKeys, requests } from "./schema";

/** Info: (20261219 - Luphia) 主控台的統計以這個時區切日 */
export const REPORT_TZ = "Asia/Taipei";

export interface UsageFilter {
  /** Info: (20261219 - Luphia) 省略表示全站（只給後臺使用） */
  account?: string;
  /** Info: (20261219 - Luphia) 只看這個時間之後的請求 */
  since: Date;
  until?: Date;
  provider?: string;
  apiKeyId?: string;
  modelId?: string;
  status?: "ok" | "error" | "aborted" | "pending";
  /** Info: (20261219 - Luphia) 請求來源：使用者、內部服務金鑰，或全部（預設）。指定 account 時自然只有使用者的請求。 */
  source?: "user" | "internal" | "all";
  internalKeyId?: string;
  /** Info: (20261219 - Luphia) 只看「完成但結束得不正常」的請求：空回應、被截斷、被拒絕回答（見 ABNORMAL_FINISH） */
  abnormalFinish?: boolean;
}

/** Info: (20261219 - Luphia) 完成但結束得不正常的結束原因；呼叫端常把這些當成「AI 沒有回答」 */
export const ABNORMAL_FINISH = ["empty", "length_empty", "length", "content_filter"] as const;
const abnormal = () => sql`${requests.status} in ('ok', 'aborted') and ${requests.finishReason} in (${sql.join(ABNORMAL_FINISH.map((f) => sql`${f}`), sql`, `)})`;

function where(f: UsageFilter): SQL {
  const c: SQL[] = [gte(requests.createdAt, f.since)];
  if (f.until) c.push(lt(requests.createdAt, f.until));
  if (f.provider) c.push(eq(requests.provider, f.provider));
  if (f.account) c.push(eq(requests.account, f.account));
  if (f.apiKeyId) c.push(eq(requests.apiKeyId, f.apiKeyId));
  if (f.modelId) c.push(eq(requests.modelId, f.modelId));
  if (f.status) c.push(eq(requests.status, f.status));
  if (f.source === "user") c.push(isNotNull(requests.account));
  if (f.source === "internal") c.push(isNotNull(requests.internalKeyId));
  if (f.internalKeyId) c.push(eq(requests.internalKeyId, f.internalKeyId));
  if (f.abnormalFinish) c.push(abnormal());
  return and(...c)!;
}

export interface UsageSummary {
  costMicro: bigint;
  requests: number;
  failed: number;
  /** Info: (20261219 - Luphia) 完成但結束得不正常（空回應、被截斷、被拒絕回答） */
  abnormal: number;
  promptTokens: number;
  completionTokens: number;
  /** Info: (20261219 - Luphia) 成功請求的平均延遲（毫秒）；沒有成功的請求時為 null */
  avgLatencyMs: number | null;
}

/** Info: (20261219 - Luphia) 期間內的花費、請求數與 token 數。進行中的請求不計入花費。 */
export async function usageSummary(db: Db, f: UsageFilter): Promise<UsageSummary> {
  const [r] = await db
    .select({
      cost: sql<string>`coalesce(sum(${requests.costMicro}), 0)::text`,
      n: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) filter (where ${requests.status} = 'error')::int`,
      abnormal: sql<number>`count(*) filter (where ${abnormal()})::int`,
      prompt: sql<string>`coalesce(sum(${requests.promptTokens}), 0)::text`,
      completion: sql<string>`coalesce(sum(${requests.completionTokens}), 0)::text`,
      latency: sql<number | null>`(avg(${requests.latencyMs}) filter (where ${requests.status} = 'ok'))::float8`,
    })
    .from(requests)
    .where(where(f));
  return {
    costMicro: BigInt(r?.cost ?? "0"),
    requests: r?.n ?? 0,
    failed: r?.failed ?? 0,
    abnormal: r?.abnormal ?? 0,
    promptTokens: Number(r?.prompt ?? 0),
    completionTokens: Number(r?.completion ?? 0),
    avgLatencyMs: r?.latency === null || r?.latency === undefined ? null : Math.round(r.latency),
  };
}

/** Info: (20261219 - Luphia) 每日花費與請求數，日期為 REPORT_TZ 的 YYYY-MM-DD，只回傳有請求的日子 */
export async function usageDaily(db: Db, f: UsageFilter): Promise<{ day: string; costMicro: bigint; requests: number }[]> {
  // Info: (20261219 - Luphia) 時區是程式內的常數，直接寫進 SQL：若作為參數傳入，select 與 group by 會是不同的參數，PostgreSQL 不認為是同一個運算式
  const day = sql<string>`to_char(${requests.createdAt} at time zone ${sql.raw(`'${REPORT_TZ}'`)}, 'YYYY-MM-DD')`;
  const rows = await db
    .select({ day, cost: sql<string>`coalesce(sum(${requests.costMicro}), 0)::text`, n: sql<number>`count(*)::int` })
    .from(requests)
    .where(where(f))
    .groupBy(day)
    .orderBy(day);
  return rows.map((r) => ({ day: r.day, costMicro: BigInt(r.cost), requests: r.n }));
}

/** Info: (20261219 - Luphia) 請求紀錄，新的在前。不含請求與回應的內容。 */
export async function listRequests(db: Db, f: UsageFilter, page: { limit: number; offset: number }) {
  return db
    .select({
      id: requests.id,
      account: requests.account,
      createdAt: requests.createdAt,
      modelId: requests.modelId,
      /** Info: (20261219 - Luphia) 使用者金鑰的名稱，或內部金鑰的服務名稱 */
      keyName: sql<string | null>`coalesce(${apiKeys.name}, ${internalKeys.name})`,
      internalKeyId: requests.internalKeyId,
      status: requests.status,
      stream: requests.stream,
      promptTokens: requests.promptTokens,
      completionTokens: requests.completionTokens,
      costMicro: requests.costMicro,
      latencyMs: requests.latencyMs,
      errorCode: requests.errorCode,
      finishReason: requests.finishReason,
    })
    .from(requests)
    .leftJoin(apiKeys, eq(apiKeys.id, requests.apiKeyId))
    .leftJoin(internalKeys, eq(internalKeys.id, requests.internalKeyId))
    .where(where(f))
    .orderBy(desc(requests.createdAt))
    .limit(page.limit)
    .offset(page.offset);
}

/**
 * Info: (20261219 - Luphia) 有效的金鑰，附每把金鑰的累計花費（進行中的請求以預扣額計，與花費上限的判斷一致）。
 * 子查詢裡的外層欄位必須寫出資料表名稱：只寫 id 會被解析成子查詢自己的 requests.id。
 */
export async function listKeysWithSpend(db: Db, account: string) {
  const spent = sql<string>`coalesce((select sum(case when r.status = 'pending' then r.reserve_micro else r.cost_micro end) from requests r where r.api_key_id = "api_keys"."id"), 0)::text`;
  const rows = await db
    .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.keyPrefix, limitMicro: apiKeys.limitMicro, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt, spent })
    .from(apiKeys)
    .where(and(eq(apiKeys.account, account), isNull(apiKeys.disabledAt)))
    .orderBy(desc(apiKeys.createdAt));
  return rows.map(({ spent: s, ...k }) => ({ ...k, spentMicro: BigInt(s) }));
}

/** Info: (20261219 - Luphia) 依模型彙總，花費高的在前 */
export async function usageByModel(db: Db, f: UsageFilter) {
  const cost = sql<string>`coalesce(sum(${requests.costMicro}), 0)`;
  const rows = await db
    .select({
      modelId: requests.modelId,
      cost: sql<string>`${cost}::text`,
      n: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) filter (where ${requests.status} = 'error')::int`,
      prompt: sql<string>`coalesce(sum(${requests.promptTokens}), 0)::text`,
      completion: sql<string>`coalesce(sum(${requests.completionTokens}), 0)::text`,
    })
    .from(requests)
    .where(where(f))
    .groupBy(requests.modelId)
    .orderBy(desc(cost));
  return rows.map((r) => ({ modelId: r.modelId, costMicro: BigInt(r.cost), requests: r.n, failed: r.failed, promptTokens: Number(r.prompt), completionTokens: Number(r.completion) }));
}

/** Info: (20261219 - Luphia) 用量最高的帳號（預設依花費，可改依請求數） */
export async function usageTopAccounts(db: Db, f: UsageFilter, limit = 10, order: "cost" | "requests" = "cost") {
  const cost = sql<string>`coalesce(sum(${requests.costMicro}), 0)`;
  const rows = await db
    .select({ account: requests.account, cost: sql<string>`${cost}::text`, n: sql<number>`count(*)::int` })
    .from(requests)
    .where(and(where(f), isNotNull(requests.account)))
    .groupBy(requests.account)
    .orderBy(desc(order === "requests" ? sql`count(*)` : cost), requests.account)
    .limit(limit);
  return rows.map((r) => ({ account: r.account!, costMicro: BigInt(r.cost), requests: r.n }));
}
