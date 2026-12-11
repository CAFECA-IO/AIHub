import { DEFAULT_CYCLE_POLICY, usageFeeMicro, withUsageFee, type CyclePolicy } from "@aihub/billing";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { applyCredit, lockAccount, readBilling } from "./cycle";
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
  /** 這次呼叫的成本上限（上游原價，不含手續費）；預扣時會加上手續費 */
  reserveMicro: bigint;
}

/**
 * 不能呼叫的原因：
 * - insufficient_balance：本期剩餘額度不夠這次呼叫
 * - invoice_unpaid：有待繳的帳單
 * - cycle_closing：週期已結束，正在出帳
 * - collateral_required：保證金不足最低金額
 * - key_limit_exceeded：這把金鑰的累計花費上限已滿
 */
export type BeginRefusal = "insufficient_balance" | "invoice_unpaid" | "cycle_closing" | "collateral_required" | "key_limit_exceeded";

export type BeginResult =
  | { ok: true; requestId: string; /** 預扣後本期剩餘額度（含手續費） */ remainingMicro?: bigint; cycleEndsAt?: Date | null }
  | { ok: false; reason: BeginRefusal; /** 還能使用的金額（含手續費） */ availableMicro: bigint; /** 待繳金額（invoice_unpaid 時） */ dueMicro?: bigint };

const sumText = (col: unknown) => sql<string>`coalesce(sum(${col}), 0)::text`;

/**
 * 預扣額度並建立請求紀錄。預扣金額 = 成本上限加手續費，從本期剩餘額度保留。
 * 以帳號為單位取得交易層級的 advisory lock，同一帳號的並發請求會排隊檢查，不會超過本期上限。
 */
export async function beginRequest(db: Db, r: BeginRequest, policy: CyclePolicy = DEFAULT_CYCLE_POLICY, now: Date = new Date()): Promise<BeginResult> {
  return db.transaction(async (tx) => {
    await lockAccount(tx, r.account);
    const b = await readBilling(tx, r.account, policy, now);
    if (b.status === "payment_due") return { ok: false, reason: "invoice_unpaid", availableMicro: 0n, dueMicro: b.owedMicro > 0n ? b.owedMicro : 0n } as const;
    if (b.status === "closing") return { ok: false, reason: "cycle_closing", availableMicro: 0n } as const;
    if (b.status === "no_collateral") return { ok: false, reason: "collateral_required", availableMicro: 0n } as const;

    const holdMicro = withUsageFee(r.reserveMicro, policy);
    if (b.availableMicro < holdMicro) return { ok: false, reason: "insufficient_balance", availableMicro: b.availableMicro } as const;

    if (r.keyLimitMicro !== null) {
      // 進行中的請求以預扣額計，已結算的以實際成本加手續費計
      const [spent] = await tx
        .select({ total: sumText(sql`case when ${requests.status} = 'pending' then ${requests.reserveMicro} else ${requests.costMicro} + ${requests.feeMicro} end`) })
        .from(requests)
        .where(eq(requests.apiKeyId, r.apiKeyId));
      const remaining = r.keyLimitMicro - BigInt(spent?.total ?? "0");
      if (remaining < holdMicro) return { ok: false, reason: "key_limit_exceeded", availableMicro: remaining > 0n ? remaining : 0n } as const;
    }

    const [row] = await tx
      .insert(requests)
      .values({ account: r.account, apiKeyId: r.apiKeyId, modelId: r.modelId, provider: r.provider, stream: r.stream, status: "pending", reserveMicro: holdMicro, createdAt: now })
      .returning({ id: requests.id });
    await tx.insert(ledgerEntries).values({ account: r.account, type: "reserve", amountMicro: -holdMicro, requestId: row!.id });
    return { ok: true, requestId: row!.id, remainingMicro: b.availableMicro - holdMicro, cycleEndsAt: b.cycleEndsAt } as const;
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
 * 結算：退回「預扣 −（實際成本 + 手續費）」的差額，兩筆分錄合計正好扣掉實際成本與手續費。
 * 只有 pending 的請求會被結算，重複呼叫不會重複退款。回傳是否有結算。
 */
export async function finishRequest(db: Db, f: FinishRequest, policy: CyclePolicy = DEFAULT_CYCLE_POLICY): Promise<boolean> {
  const feeMicro = usageFeeMicro(f.costMicro, policy);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(requests)
      .set({
        status: f.status,
        costMicro: f.costMicro,
        feeMicro,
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
    await tx.insert(ledgerEntries).values({ account: row.account, type: "settle", amountMicro: row.reserveMicro - f.costMicro - feeMicro, requestId: f.requestId });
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

/**
 * 管理者手動調整。正數比照入金處理（先抵應付金額，剩下的計入保證金）；
 * 負數記為一筆應付金額。帳號必須已存在。回傳是否成功。
 */
export async function adjustBalance(db: Db, a: { account: string; amountMicro: bigint; note: string }, policy: CyclePolicy = DEFAULT_CYCLE_POLICY): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [u] = await tx.select({ account: users.account }).from(users).where(eq(users.account, a.account)).limit(1);
    if (!u) return false;
    if (a.amountMicro > 0n) {
      await applyCredit(tx, { account: a.account, amountMicro: a.amountMicro, type: "adjust", note: a.note }, policy);
    } else {
      await lockAccount(tx, a.account);
      await tx.insert(ledgerEntries).values({ account: a.account, type: "adjust", amountMicro: a.amountMicro, note: a.note });
    }
    return true;
  });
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
      feeMicro: requests.feeMicro,
      latencyMs: requests.latencyMs,
    })
    .from(requests)
    .where(eq(requests.account, account))
    .orderBy(desc(requests.createdAt))
    .limit(limit);
}
