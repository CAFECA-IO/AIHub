import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { Db } from "./index";
import { ledgerEntries, requests, users } from "./schema";

export interface BeginRequest {
  account: string;
  apiKeyId: string;
  /** 這把金鑰的累計花費上限；null 表示不限 */
  keyLimitMicro: bigint | null;
  modelId: string;
  provider: string;
  stream: boolean;
  /** 這次呼叫的成本上限，先從額度預扣 */
  reserveMicro: bigint;
}

export type BeginResult =
  | { ok: true; requestId: string }
  | { ok: false; reason: "insufficient_balance" | "key_limit_exceeded"; availableMicro: bigint };

const sumText = (col: unknown) => sql<string>`coalesce(sum(${col}), 0)::text`;

/**
 * 預扣額度並建立請求紀錄。
 * 以帳號為單位取得交易層級的 advisory lock，同一帳號的並發請求會排隊檢查餘額，不會超支。
 */
export async function beginRequest(db: Db, r: BeginRequest): Promise<BeginResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${r.account}, 0))`);

    const [bal] = await tx.select({ total: sumText(ledgerEntries.amountMicro) }).from(ledgerEntries).where(eq(ledgerEntries.account, r.account));
    const balance = BigInt(bal?.total ?? "0");
    if (balance < r.reserveMicro) return { ok: false, reason: "insufficient_balance", availableMicro: balance } as const;

    if (r.keyLimitMicro !== null) {
      // 進行中的請求以預扣額計，已結算的以實際成本計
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
  upstreamId?: string | null;
  errorCode?: string | null;
}

/**
 * 結算：退回「預扣 − 實際成本」的差額，兩筆分錄合計正好扣掉實際成本。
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
        upstreamId: f.upstreamId ?? null,
        errorCode: f.errorCode ?? null,
        completedAt: sql`now()`,
      })
      .where(and(eq(requests.id, f.requestId), eq(requests.status, "pending")))
      .returning({ account: requests.account, reserveMicro: requests.reserveMicro });
    if (!row) return false;
    await tx.insert(ledgerEntries).values({ account: row.account, type: "settle", amountMicro: row.reserveMicro - f.costMicro, requestId: f.requestId });
    return true;
  });
}

/**
 * 回收孤兒請求：gateway 異常中止時，進行中的請求會停在 pending、額度被預扣住。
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

/** 管理者手動調整額度（正數加值、負數扣回）。帳號必須已存在。回傳是否成功。 */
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
