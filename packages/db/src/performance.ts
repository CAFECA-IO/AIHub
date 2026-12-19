import { sql } from "drizzle-orm";
import type { Db } from "./index";
import { getFinanceParams } from "./finance";
import type { UsageFilter } from "./usage";

export type PerformanceFilter = Pick<UsageFilter, "provider" | "modelId" | "source"> & {
  since: Date;
  until: Date;
  previous: Date;
  previousEnd: Date;
  stepHours: number;
};

export type PerformanceRow = {
  current: boolean;
  provider: string | null;
  model: string | null;
  bucket: number | null;
  requests: number;
  ok: number;
  users: number;
  failed: number;
  input: number;
  output: number;
  p95: number | null;
  cost: number;
  points: number;
  fee: number;
  plan: number;
  fx: number;
  internal: number;
};

/** Info: (20261219 - Luphia) 以帳號及台北月份計算現金消費分母，先分攤再篩選，避免單一模型取得整月收入。金額單位為 micro-USD。 */
export async function usagePerformance(db: Db, f: PerformanceFilter) {
  const { fxBase, fxRatePercent } = await getFinanceParams(db);
  const begin = f.previous.toISOString(),
    end = f.until.toISOString(),
    start = f.since.toISOString();
  const rows = await db.execute<PerformanceRow>(sql`
    with bounds as (
      select date_trunc('month', ${begin}::timestamptz, 'Asia/Taipei') as lo,
        date_trunc('month', (${end}::timestamptz - interval '1 microsecond') at time zone 'Asia/Taipei') + interval '1 month' as hi
    ), funding as (
      select account, date_trunc('month',created_at,'Asia/Taipei') as m,
        sum(credit_micro) as credit, sum(fee_micro) as fee, sum(gross_micro) as gross
      from deposits, bounds where created_at >= lo and created_at < (hi at time zone 'Asia/Taipei') group by 1,2
    ), plans as (
      select account, date_trunc('month',created_at,'Asia/Taipei') as m, sum(amount_micro-points_micro) as plan
      from plan_charges, bounds where created_at >= lo and created_at < (hi at time zone 'Asia/Taipei') group by 1,2
    ), base as (
      select account, provider, model_id, created_at, status, latency_ms, prompt_tokens, completion_tokens,
        date_trunc('month',created_at,'Asia/Taipei') as m,
        case when status='pending' then 0 else cost_micro end as cost,
        case when status='pending' then 0 else points_micro end as pts
      from requests, bounds where created_at >= lo and created_at < (hi at time zone 'Asia/Taipei')
        ${f.source === "internal" ? sql`and account is null` : f.source === "user" ? sql`and account is not null` : sql``}
    ), weighted as (
      select *, case when account is not null then sum(cost-pts) over(partition by account,m) end as paid
      from base
    ), selected as (
      select *, created_at >= ${start}::timestamptz as active,
        (cost-pts)::numeric / nullif(greatest(credit,paid),0) as portion
      from weighted left join funding using(account,m) left join plans using(account,m)
      where ((created_at >= ${begin}::timestamptz and created_at < ${f.previousEnd.toISOString()}::timestamptz)
        or (created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz))
        ${f.provider ? sql`and provider=${f.provider}` : sql``}
        ${f.modelId ? sql`and model_id=${f.modelId}` : sql``}
    ), measured as (
      select *, floor(extract(epoch from (created_at - (case when active then ${start}::timestamptz else ${begin}::timestamptz end))) / ${f.stepHours * 3600})::int as slot
      from selected
    )
    select active as "current", provider, model_id as model, slot as bucket,
      count(*)::int as requests, count(*) filter(where status='ok')::int as ok,
      count(distinct account) filter(where status='ok')::int as users,
      count(*) filter(where status='error')::int as failed,
      sum(prompt_tokens)::float8 as input, sum(completion_tokens)::float8 as output,
      percentile_disc(0.95) within group(order by latency_ms) filter(where status='ok' and latency_ms is not null) as p95,
      sum(cost)::float8 as cost, coalesce(sum(cost) filter(where account is null),0)::float8 as internal,
      sum(pts)::float8 as points, coalesce(sum(fee*portion),0)::float8 as fee,
      coalesce(sum(plan*(cost-pts)/nullif(paid,0)),0)::float8 as plan,
      coalesce(sum(${fxBase === "deposits" ? sql`gross*portion` : sql`case when account is not null then cost else 0 end`}) * ${fxRatePercent}::numeric / 100,0)::float8 as fx
    from measured group by active, grouping sets ((),(slot),(provider),(provider,model_id))
  `);
  return { rows: Array.from(rows), fxBase, fxRatePercent };
}
