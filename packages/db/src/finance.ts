/** Info: (20261219 - Luphia) 成本與收入：月度彙總、估算參數、AI 估算紀錄。呼叫端必須先確認操作者是管理者。 */
import { desc, eq, sql } from "drizzle-orm";
import type { Db } from "./index";
import { financeEstimates, settings } from "./schema";

/** Info: (20261219 - Luphia) 月份鍵：台北時間的 YYYY-MM。時區寫成常數，避免 select 與 group by 被當成不同的參數。 */
const month = (col: string) => sql.raw(`to_char(${col} at time zone 'Asia/Taipei', 'YYYY-MM')`);

export interface MonthRow {
  month: string;
  deposits: number;
  grossMicro: bigint;
  feeMicro: bigint;
  /** Info: (20261219 - Luphia) 使用者請求的上游成本 */
  upstreamMicro: bigint;
  /** Info: (20261219 - Luphia) 使用者被扣的用量款（帳本的預扣加結算），正常等於上游成本 */
  chargedMicro: bigint;
  /** Info: (20261219 - Luphia) 上游成本中由優惠點數支付的部分 */
  pointsMicro: bigint;
  /** Info: (20261219 - Luphia) 內部服務金鑰的上游成本 */
  internalMicro: bigint;
  /** Info: (20261219 - Luphia) 月費收入（扣除以優惠點數支付的部分） */
  planCashMicro: bigint;
  /** Info: (20261219 - Luphia) 以優惠點數支付的月費（沒有實際收入，也不產生上游成本） */
  planPointsMicro: bigint;
}

/** Info: (20261219 - Luphia) since 之後每個月的金流與成本，月份由舊到新，沒有資料的月份也會列出 */
export async function financeMonthly(db: Db, since: Date): Promise<MonthRow[]> {
  const iso = since.toISOString();
  const [dep, req, charged, plans] = await Promise.all([
    db.execute<{ m: string; n: number; gross: string; fee: string }>(sql`
      select ${month("created_at")} as m, count(*)::int as n, coalesce(sum(gross_micro), 0)::text as gross, coalesce(sum(fee_micro), 0)::text as fee
      from deposits where created_at >= ${iso}::timestamptz group by 1`),
    db.execute<{ m: string; up: string; pts: string; internal: string }>(sql`
      select ${month("created_at")} as m,
        coalesce(sum(cost_micro) filter (where account is not null), 0)::text as up,
        coalesce(sum(points_micro) filter (where account is not null), 0)::text as pts,
        coalesce(sum(cost_micro) filter (where internal_key_id is not null), 0)::text as internal
      from requests where created_at >= ${iso}::timestamptz and status <> 'pending' group by 1`),
    // Info: (20261219 - Luphia) 扣款依請求的月份歸屬，避免跨月結算造成差異
    db.execute<{ m: string; charged: string }>(sql`
      select ${month("r.created_at")} as m, (-coalesce(sum(l.amount_micro), 0))::text as charged
      from ledger_entries l join requests r on r.id = l.request_id
      where l.type in ('reserve', 'settle') and r.created_at >= ${iso}::timestamptz and r.status <> 'pending' group by 1`),
    db.execute<{ m: string; cash: string; pts: string }>(sql`
      select ${month("created_at")} as m, coalesce(sum(amount_micro - points_micro), 0)::text as cash, coalesce(sum(points_micro), 0)::text as pts
      from plan_charges where created_at >= ${iso}::timestamptz group by 1`),
  ]);
  const rows = new Map<string, MonthRow>();
  const get = (m: string) => {
    let r = rows.get(m);
    if (!r) rows.set(m, (r = { month: m, deposits: 0, grossMicro: 0n, feeMicro: 0n, upstreamMicro: 0n, chargedMicro: 0n, pointsMicro: 0n, internalMicro: 0n, planCashMicro: 0n, planPointsMicro: 0n }));
    return r;
  };
  // Info: (20261219 - Luphia) 先列出期間內的每個月
  const tz = (d: Date) => new Date(d.getTime() + 8 * 3600_000);
  for (let d = tz(since), end = tz(new Date()); d.getUTCFullYear() * 12 + d.getUTCMonth() <= end.getUTCFullYear() * 12 + end.getUTCMonth(); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    get(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  for (const r of dep as unknown as { m: string; n: number; gross: string; fee: string }[]) Object.assign(get(r.m), { deposits: r.n, grossMicro: BigInt(r.gross), feeMicro: BigInt(r.fee) });
  for (const r of req as unknown as { m: string; up: string; pts: string; internal: string }[]) Object.assign(get(r.m), { upstreamMicro: BigInt(r.up), pointsMicro: BigInt(r.pts), internalMicro: BigInt(r.internal) });
  for (const r of plans as unknown as { m: string; cash: string; pts: string }[]) Object.assign(get(r.m), { planCashMicro: BigInt(r.cash), planPointsMicro: BigInt(r.pts) });
  for (const r of charged as unknown as { m: string; charged: string }[]) get(r.m).chargedMicro = BigInt(r.charged);
  return [...rows.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Info: (20261219 - Luphia) since 之後每個月、每把內部金鑰的上游成本 */
export async function internalCostMonthly(db: Db, since: Date) {
  const rows = await db.execute<{ m: string; id: string; name: string; cost: string }>(sql`
    select ${month("r.created_at")} as m, k.id, k.name, coalesce(sum(r.cost_micro), 0)::text as cost
    from requests r join internal_keys k on k.id = r.internal_key_id
    where r.created_at >= ${since.toISOString()}::timestamptz and r.status <> 'pending' group by 1, 2, 3`);
  return (rows as unknown as { m: string; id: string; name: string; cost: string }[]).map((r) => ({ month: r.m, keyId: r.id, name: r.name, costMicro: BigInt(r.cost) }));
}

/**
 * Info: (20261219 - Luphia) since 之後每個月、每個 Locutus 模型的用量。Locutus 的呼叫價格為 0（不產生上游成本），
 * 它的成本是節點的硬體，所以這裡統計的是請求數與 token 數。
 */
export async function locutusUsageMonthly(db: Db, since: Date) {
  type Row = { m: string; model: string; n: number; failed: number; prompt: string; completion: string; ms: string };
  const rows = await db.execute<Row>(sql`
    select ${month("created_at")} as m, model_id as model, count(*)::int as n, count(*) filter (where status = 'error')::int as failed,
      coalesce(sum(prompt_tokens), 0)::text as prompt, coalesce(sum(completion_tokens), 0)::text as completion, coalesce(sum(latency_ms), 0)::text as ms
    from requests where provider = 'locutus' and created_at >= ${since.toISOString()}::timestamptz and status <> 'pending'
    group by 1, 2 order by 1 desc, 2`);
  return (rows as unknown as Row[]).map((r) => ({ month: r.m, modelId: r.model, requests: r.n, failed: r.failed, promptTokens: Number(r.prompt), completionTokens: Number(r.completion), latencyMs: Number(r.ms) }));
}

/** Info: (20261219 - Luphia) 使用者用量依供應商與模型（since 之後） */
export async function costByModel(db: Db, since: Date) {
  const rows = await db.execute<{ provider: string; model: string; cost: string; n: number }>(sql`
    select provider, model_id as model, coalesce(sum(cost_micro), 0)::text as cost, count(*)::int as n
    from requests where account is not null and created_at >= ${since.toISOString()}::timestamptz and status <> 'pending'
    group by 1, 2 order by sum(cost_micro) desc nulls last`);
  return (rows as unknown as { provider: string; model: string; cost: string; n: number }[]).map((r) => ({ provider: r.provider, modelId: r.model, costMicro: BigInt(r.cost), requests: r.n }));
}

/**
 * Info: (20261219 - Luphia) 使用者尚未用掉的額度，分成儲值（預收款，屬於負債）與仍有效的優惠點數（不是負債，但用掉時平臺要付上游成本）。
 * 帳本總和包含尚未做到期處理的點數，這裡一併扣除。
 */
export async function unusedCredits(db: Db): Promise<{ cashMicro: bigint; pointsMicro: bigint }> {
  const rows = await db.execute<{ total: string; pts: string; unprocessed: string }>(sql`
    select
      (select coalesce(sum(amount_micro), 0) from ledger_entries)::text as total,
      (select coalesce(sum(amount_micro - used_micro), 0) from coupon_grants where expired_at is null and (expires_at is null or expires_at > now()))::text as pts,
      (select coalesce(sum(amount_micro - used_micro), 0) from coupon_grants where expired_at is null and expires_at <= now())::text as unprocessed`);
  const r = (rows as unknown as { total: string; pts: string; unprocessed: string }[])[0]!;
  const points = BigInt(r.pts);
  return { cashMicro: BigInt(r.total) - points - BigInt(r.unprocessed), pointsMicro: points };
}

/** Info: (20261219 - Luphia) 資料庫目前的大小（位元組），提供給 AI 估算硬體成本 */
export async function databaseSizeBytes(db: Db): Promise<number> {
  const rows = await db.execute<{ size: string }>(sql`select pg_database_size(current_database())::text as size`);
  return Number((rows as unknown as { size: string }[])[0]?.size ?? 0);
}

// Info: (20261219 - Luphia) ── 估算參數 ──

export interface FinanceParams {
  /** Info: (20261219 - Luphia) 換匯成本率（%） */
  fxRatePercent: string;
  /** Info: (20261219 - Luphia) 換匯基礎：上游成本，或全部入金 */
  fxBase: "upstream" | "deposits";
  hwMonthlyUsd: string;
  updatedAt: Date | null;
  updatedBy: string | null;
}

const DEFAULTS = { fx_rate_percent: "0.50", fx_base: "upstream", hw_monthly_usd: "120.00" };

export async function getFinanceParams(db: Db): Promise<FinanceParams> {
  const rows = await db.select().from(settings).where(sql`${settings.key} in ('fx_rate_percent', 'fx_base', 'hw_monthly_usd')`);
  const v = (k: keyof typeof DEFAULTS) => rows.find((r) => r.key === k)?.value ?? DEFAULTS[k];
  const latest = rows.reduce<(typeof rows)[number] | null>((m, r) => (!m || r.updatedAt > m.updatedAt ? r : m), null);
  return { fxRatePercent: v("fx_rate_percent"), fxBase: v("fx_base") === "deposits" ? "deposits" : "upstream", hwMonthlyUsd: v("hw_monthly_usd"), updatedAt: latest?.updatedBy ? latest.updatedAt : null, updatedBy: latest?.updatedBy ?? null };
}

export async function setFinanceParams(db: Db, actor: string, p: { fxRatePercent: string; fxBase: "upstream" | "deposits"; hwMonthlyUsd: string }): Promise<void> {
  await db.transaction(async (tx) => {
    for (const [key, value] of [["fx_rate_percent", p.fxRatePercent], ["fx_base", p.fxBase], ["hw_monthly_usd", p.hwMonthlyUsd]] as const) {
      await tx
        .insert(settings)
        .values({ key, value, updatedBy: actor })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actor, updatedAt: sql`now()` } });
    }
    await recordRevision(tx,actor,"manual");
  });
}

// Info: (20261219 - Luphia) ── AI 估算紀錄 ──

export type NewEstimate = Omit<typeof financeEstimates.$inferInsert, "id" | "status" | "decidedBy" | "decidedAt" | "createdAt">;

export async function createEstimate(db: Db, e: NewEstimate): Promise<string> {
  // Info: (20261219 - Luphia) 同一時間只保留一筆待決定的估算，舊的視為放棄
  return db.transaction(async (tx) => {
    await tx.update(financeEstimates).set({ status: "discarded", decidedBy: e.createdBy, decidedAt: sql`now()` }).where(eq(financeEstimates.status, "pending"));
    const [row] = await tx.insert(financeEstimates).values(e).returning({ id: financeEstimates.id });
    return row!.id;
  });
}

export async function listEstimates(db: Db, limit = 5) {
  return db.select().from(financeEstimates).orderBy(desc(financeEstimates.createdAt)).limit(limit);
}

/** Info: (20261219 - Luphia) 套用或放棄待決定的估算；套用時一併寫入參數（換匯基礎不變）。回傳是否成功。 */
export async function decideEstimate(db: Db, actor: string, id: string, apply: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [e] = await tx
      .update(financeEstimates)
      .set({ status: apply ? "applied" : "discarded", decidedBy: actor, decidedAt: sql`now()` })
      .where(sql`${financeEstimates.id} = ${id} and ${financeEstimates.status} = 'pending'`)
      .returning();
    if (!e) return false;
    if (apply) {
      for (const [key, value] of [["fx_rate_percent", e.fxRatePercent], ["hw_monthly_usd", e.hwMonthlyUsd]] as const) {
        await tx.insert(settings).values({ key, value, updatedBy: actor }).onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actor, updatedAt: sql`now()` } });
      }
      await recordRevision(tx,actor,"ai");
    }
    return true;
  });
}

/** Info: (20261219 - Luphia) 每個帳號與模型只計一次，專屬使用者須在本月未完成其他模型的請求。 */
export async function modelImpact(db: Db, since: Date, until: Date) {
  const rows = await db.execute<{ provider: string; model: string; paid: number; exclusive: number; settled: number }>(sql`
    with by_account as (
      select provider, model_id, account, count(*)::int as settled,
        bool_or(status='ok') as completed,
        bool_or(status='ok' and cost_micro > points_micro) as paid
      from requests
      where account is not null and status <> 'pending'
        and created_at >= ${since.toISOString()}::timestamptz and created_at < ${until.toISOString()}::timestamptz
      group by provider, model_id, account
    ), counted as (
      select *, count(*) filter(where completed) over(partition by account) as used from by_account
    )
    select provider, model_id as model, count(*) filter(where paid)::int as paid,
      count(*) filter(where completed and used=1)::int as "exclusive", sum(settled)::int as settled
    from counted group by provider, model_id
  `);
  return Array.from(rows);
}

type FinanceRevision = Pick<FinanceParams, "fxBase" | "fxRatePercent" | "hwMonthlyUsd"> & { at: string; source: "manual" | "ai" };
const revisionKey = "finance_recent_versions";

export async function financeVersions(db: Db): Promise<FinanceRevision[]> {
  const [row] = await db.select().from(settings).where(eq(settings.key, revisionKey));
  return row ? JSON.parse(row.value) : [];
}

/** Info: (20261219 - Luphia) 參數與最近十次變更在同一交易內保存，歷史報表仍以現行參數重算。 */
async function recordRevision(tx: Parameters<Parameters<Db["transaction"]>[0]>[0], actor: string, source: FinanceRevision["source"]) {
  const entries = await tx
    .select()
    .from(settings)
    .where(sql`${settings.key} in ('fx_rate_percent','fx_base','hw_monthly_usd',${revisionKey})`);
  const read = (key: string) => entries.find((r) => r.key === key)?.value;
  const latest: FinanceRevision = {
    at: new Date().toISOString(),
    source,
    fxBase: read("fx_base") === "deposits" ? "deposits" : "upstream",
    fxRatePercent: read("fx_rate_percent") ?? DEFAULTS.fx_rate_percent,
    hwMonthlyUsd: read("hw_monthly_usd") ?? DEFAULTS.hw_monthly_usd,
  };
  const value = JSON.stringify([latest, ...JSON.parse(read(revisionKey) ?? "[]")].slice(0, 10));
  await tx
    .insert(settings)
    .values({ key: revisionKey, value, updatedBy: actor })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actor, updatedAt: sql`now()` } });
}
