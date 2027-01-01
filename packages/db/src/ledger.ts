import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { Db } from "./index";
import { getBalanceMicro } from "./queries";
import { allocatePoints } from "./coupons";
import { ledgerEntries, requests, users, type LocutusTiming } from "./schema";

export interface BeginRequest {
  account: string;
  apiKeyId: string;
  /** Info: (20261219 - Luphia) 這把金鑰的累計花費上限；null 表示不限 */
  keyLimitMicro: bigint | null;
  modelId: string;
  provider: string;
  stream: boolean;
  /** Info: (20261219 - Luphia) 這次呼叫的成本上限，先從額度預扣 */
  reserveMicro: bigint;
  /** Info: (20261219 - Luphia) 內部服務金鑰：不扣任何帳號的額度，改以每月預算檢查。此時 apiKeyId 是內部金鑰的 id，account 不使用。 */
  internal?: { budgetMicro: bigint | null };
}

export type BeginResult =
  | { ok: true; requestId: string }
  | { ok: false; reason: "insufficient_balance" | "key_limit_exceeded" | "budget_exceeded"; availableMicro: bigint };

/** Info: (20261219 - Luphia) 本月（REPORT_TZ）的起點，SQL 運算式 */
export const monthStartSql = sql`(date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei')`;

/** Info: (20261219 - Luphia) 內部金鑰本月已用：進行中的請求以預扣額計，已結算的以實際成本計 */
export async function internalMonthSpentMicro(db: Pick<Db, "select">, internalKeyId: string): Promise<bigint> {
  const [spent] = await db
    .select({ total: sumText(sql`case when ${requests.status} = 'pending' then ${requests.reserveMicro} else ${requests.costMicro} end`) })
    .from(requests)
    .where(and(eq(requests.internalKeyId, internalKeyId), gte(requests.createdAt, monthStartSql)));
  return BigInt(spent?.total ?? "0");
}

const sumText = (col: unknown) => sql<string>`coalesce(sum(${col}), 0)::text`;

/**
 * Info: (20261219 - Luphia) 預扣額度並建立請求紀錄。
 * 以帳號為單位取得交易層級的 advisory lock，同一帳號的並發請求會排隊檢查餘額，不會超支。
 */
export async function beginRequest(db: Db, r: BeginRequest): Promise<BeginResult> {
  if (r.internal) return beginInternal(db, r, r.internal.budgetMicro);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${r.account}, 0))`);

    const balance = await getBalanceMicro(tx, r.account);
    if (balance < r.reserveMicro) return { ok: false, reason: "insufficient_balance", availableMicro: balance } as const;

    if (r.keyLimitMicro !== null) {
      // Info: (20261219 - Luphia) 進行中的請求以預扣額計，已結算的以實際成本計
      const [spent] = await tx
        .select({ total: sumText(sql`case when ${requests.status} = 'pending' then ${requests.reserveMicro} else ${requests.costMicro} end`) })
        .from(requests)
        .where(eq(requests.apiKeyId, r.apiKeyId));
      const remaining = r.keyLimitMicro - BigInt(spent?.total ?? "0");
      if (remaining < r.reserveMicro) return { ok: false, reason: "key_limit_exceeded", availableMicro: remaining > 0n ? remaining : 0n } as const;
    }

    const [row] = await tx
      .insert(requests)
      .values({ account: r.account, apiKeyId: r.apiKeyId, modelId: r.modelId, provider: r.provider, stream: r.stream, status: "pending", reserveMicro: r.reserveMicro })
      .returning({ id: requests.id });
    await tx.insert(ledgerEntries).values({ account: r.account, type: "reserve", amountMicro: -r.reserveMicro, requestId: row!.id });
    return { ok: true, requestId: row!.id } as const;
  });
}

export interface FinishRequest {
  requestId: string;
  status: "ok" | "error" | "aborted";
  costMicro: bigint;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  latencyMs: number;
  locutusTiming?: LocutusTiming;
  upstreamId?: string | null;
  errorCode?: string | null;
  /** Info: (20261219 - Luphia) 見 requests.finishReason */
  finishReason?: string | null;
}

/** Info: (20261219 - Luphia) 內部金鑰的請求：以金鑰為單位上鎖，檢查本月預算；不寫帳本 */
async function beginInternal(db: Db, r: BeginRequest, budgetMicro: bigint | null): Promise<BeginResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"internal:" + r.apiKeyId}, 0))`);
    if (budgetMicro !== null) {
      const remaining = budgetMicro - (await internalMonthSpentMicro(tx, r.apiKeyId));
      if (remaining < r.reserveMicro) return { ok: false, reason: "budget_exceeded", availableMicro: remaining > 0n ? remaining : 0n } as const;
    }
    const [row] = await tx
      .insert(requests)
      .values({ account: null, internalKeyId: r.apiKeyId, modelId: r.modelId, provider: r.provider, stream: r.stream, status: "pending", reserveMicro: r.reserveMicro })
      .returning({ id: requests.id });
    return { ok: true, requestId: row!.id } as const;
  });
}

/**
 * Info: (20261219 - Luphia) 結算：退回「預扣 − 實際成本」的差額，兩筆分錄合計正好扣掉實際成本。
 * 只有 pending 的請求會被結算，重複呼叫不會重複退款。回傳是否有結算。
 */
export async function finishRequest(db: Db, f: FinishRequest): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(requests)
      .set({
        status: f.status,
        costMicro: f.costMicro,
        promptTokens: f.promptTokens,
        completionTokens: f.completionTokens,
        cacheReadTokens: f.cacheReadTokens,
        cacheWriteTokens: f.cacheWriteTokens,
        latencyMs: f.latencyMs,
        locutusTiming: f.locutusTiming,
        upstreamId: f.upstreamId ?? null,
        errorCode: f.errorCode ?? null,
        finishReason: f.finishReason ?? null,
        completedAt: sql`now()`,
      })
      .where(and(eq(requests.id, f.requestId), eq(requests.status, "pending")))
      .returning({ account: requests.account, reserveMicro: requests.reserveMicro, createdAt: requests.createdAt });
    if (!row) return false;
    // Info: (20261219 - Luphia) 內部請求沒有帳號，也沒有預扣分錄
    if (row.account === null) return true;
    // Info: (20261219 - Luphia) 成本先由優惠點數支付（請求開始時仍有效的點數，先到期的先用）
    if (f.costMicro > 0n) {
      const points = await allocatePoints(tx, row.account, f.costMicro, row.createdAt);
      if (points > 0n) await tx.update(requests).set({ pointsMicro: points }).where(eq(requests.id, f.requestId));
    }
    await tx.insert(ledgerEntries).values({ account: row.account, type: "settle", amountMicro: row.reserveMicro - f.costMicro, requestId: f.requestId });
    return true;
  });
}

/**
 * Info: (20261219 - Luphia) 回收孤兒請求：gateway 異常中止時，進行中的請求會停在 pending、額度被預扣住。
 * 超過時限仍未結算者全額退回（無法得知實際用量，從寬處理）。回傳回收筆數。
 */
export async function reconcileOrphanRequests(db: Db, olderThanMinutes: number): Promise<number> {
  const stale = await db
    .select({ id: requests.id })
    .from(requests)
    .where(and(eq(requests.status, "pending"), lt(requests.createdAt, sql`now() - make_interval(mins => ${olderThanMinutes})`)))
    .limit(500);
  let n = 0;
  for (const { id } of stale) {
    const done = await finishRequest(db, {
      requestId: id,
      status: "error",
      costMicro: 0n,
      promptTokens: 0,
      completionTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      latencyMs: 0,
      errorCode: "orphaned",
    });
    if (done) n += 1;
  }
  return n;
}

/** Info: (20261219 - Luphia) 管理者手動調整額度（正數加值、負數扣回）。帳號必須已存在。回傳是否成功。 */
export async function adjustBalance(db: Db, a: { account: string; amountMicro: bigint; note: string }): Promise<boolean> {
  const [u] = await db.select({ account: users.account }).from(users).where(eq(users.account, a.account)).limit(1);
  if (!u) return false;
  await db.insert(ledgerEntries).values({ account: a.account, type: "adjust", amountMicro: a.amountMicro, note: a.note });
  return true;
}

export async function listRecentRequests(db: Db, account: string, limit = 20) {
  return db
    .select({
      id: requests.id,
      createdAt: requests.createdAt,
      modelId: requests.modelId,
      status: requests.status,
      promptTokens: requests.promptTokens,
      completionTokens: requests.completionTokens,
      costMicro: requests.costMicro,
      latencyMs: requests.latencyMs,
    })
    .from(requests)
    .where(eq(requests.account, account))
    .orderBy(desc(requests.createdAt))
    .limit(limit);
}
