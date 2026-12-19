import { listKeysWithSpend, listRequests, usageDaily, usageSummary, type UsageFilter } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { REQUEST_COLUMNS, requestRow } from "@/components/requests";
import { Bars, DataTable, Kpi, PageHeader, Section, compact, num, usd } from "@/components/ui";
import { daysAgoStart, monthStart } from "@/server/cluster";
import { allModelIds } from "@/server/catalog";
import { db } from "@/server/db";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "用量" };

const PAGE_SIZE = 25;
const RANGES = { "7d": "最近 7 天", "30d": "最近 30 天", month: "本月" } as const;
type Range = keyof typeof RANGES;
const STATUSES = { ok: "完成", error: "失敗", aborted: "已中斷" } as const;

/** Info: (20261219 - Luphia) 把網址參數轉成查詢條件；不認得的值一律忽略 */
function parse(sp: Record<string, string | string[] | undefined>, account: string, keyIds: Set<string>, modelIds: string[]) {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const range: Range = one("range") in RANGES ? (one("range") as Range) : "7d";
  const since = range === "month" ? monthStart() : daysAgoStart(range === "30d" ? 29 : 6);
  const filter: UsageFilter = { account, since };
  if (keyIds.has(one("key"))) filter.apiKeyId = one("key");
  if (modelIds.includes(one("model"))) filter.modelId = one("model");
  if (one("status") in STATUSES) filter.status = one("status") as UsageFilter["status"];
  const page = Math.max(1, Math.min(10_000, Number.parseInt(one("page"), 10) || 1));
  return { range, filter, page };
}

export default async function Usage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await getSession();
  if (!s) redirect("/");
  const sp = await searchParams;
  const [keys, modelIds] = await Promise.all([listKeysWithSpend(db(), s.account), allModelIds()]);
  const { range, filter, page } = parse(sp, s.account, new Set(keys.map((k) => k.id)), modelIds);
  const [summary, daily, rows] = await Promise.all([usageSummary(db(), filter), usageDaily(db(), filter), listRequests(db(), filter, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);

  // Info: (20261219 - Luphia) 圖表補上沒有請求的日子，最多顯示最近 14 天
  const days = Math.min(14, Math.round((daysAgoStart(0).getTime() - filter.since.getTime()) / 86_400_000) + 1);
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const chart = Array.from({ length: days }, (_, i) => {
    const d = new Date(daysAgoStart(days - 1 - i).getTime() + 8 * 3600_000);
    const key = d.toISOString().slice(0, 10);
    const cost = Number(byDay.get(key)?.costMicro ?? 0n) / 1_000_000;
    return { label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`, value: cost, display: `$${cost.toFixed(2)}` };
  });

  const query = (over: Record<string, string>) => {
    const q = new URLSearchParams();
    const cur: Record<string, string> = { range, key: filter.apiKeyId ?? "", model: filter.modelId ?? "", status: filter.status ?? "", ...over };
    for (const [k, v] of Object.entries(cur)) if (v) q.set(k, v);
    return q.toString();
  };
  const totalPages = Math.max(1, Math.ceil(summary.requests / PAGE_SIZE));
  const first = summary.requests === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;

  return (
    <>
      <PageHeader
        title="用量"
        sub="每次呼叫的 token 數與費用。不保存請求與回應的內容。"
        actions={
          <a href={`/api/usage/export?${query({})}`} className="btn btn-ghost">
            匯出 CSV
          </a>
        }
      />
      <div className="flex flex-col gap-[18px]">
        <form method="get" className="card flex flex-wrap items-end gap-3.5 p-4">
          <Select name="range" label="期間" value={range} options={Object.entries(RANGES)} />
          <Select name="key" label="金鑰" value={filter.apiKeyId ?? ""} options={[["", "全部金鑰"], ...keys.map((k): [string, string] => [k.id, k.name])]} />
          <Select name="model" label="模型" value={filter.modelId ?? ""} options={[["", "全部模型"], ...modelIds.map((id): [string, string] => [id, id])]} />
          <Select name="status" label="狀態" value={filter.status ?? ""} options={[["", "全部"], ...Object.entries(STATUSES)]} />
          <button type="submit" className="btn btn-ghost">
            套用
          </button>
        </form>

        <div className="flex flex-wrap gap-3">
          <Kpi label="期間花費" value={usd(summary.costMicro, 4)} />
          <Kpi label="請求數" value={num(summary.requests)} sub={summary.failed > 0 ? `失敗 ${num(summary.failed)} 筆` : undefined} />
          <Kpi label="輸入 token" value={compact(summary.promptTokens)} />
          <Kpi label="輸出 token" value={compact(summary.completionTokens)} sub="包含模型的思考 token" />
        </div>

        <Section title="每日花費（USD）">
          <div className="card p-4">
            <Bars data={chart} label="每日花費" />
          </div>
        </Section>

        <Section title="請求紀錄" right={<span className="text-xs text-mut">{summary.requests === 0 ? "沒有符合的請求" : `第 ${num(first)}–${num(first + rows.length - 1)} 筆，共 ${num(summary.requests)} 筆`}</span>}>
          <DataTable columns={REQUEST_COLUMNS} empty="這段期間沒有符合條件的請求。" rows={rows.map(requestRow)} />
          {summary.abnormal > 0 && (
            <p className="m-0 text-xs text-mut">
              這段期間有 {num(summary.abnormal)} 筆請求完成但結束異常。「空回應」是模型正常結束卻沒有寫出內容，常發生在工具結果之後，可補一則 user 訊息請它繼續；「已截斷」「上限用完、沒有內容」是輸出達到 max_tokens，請提高上限或接續回應。這些請求照實際用量計費。
            </p>
          )}
          {totalPages > 1 && (
            <div className="flex justify-end gap-2">
              {page > 1 && (
                <Link href={`/usage?${query({ page: String(page - 1) })}`} className="btn btn-ghost">
                  上一頁
                </Link>
              )}
              {page < totalPages && (
                <Link href={`/usage?${query({ page: String(page + 1) })}`} className="btn btn-ghost">
                  下一頁
                </Link>
              )}
            </div>
          )}
        </Section>
      </div>
    </>
  );
}

function Select({ name, label, value, options }: { name: string; label: string; value: string; options: [string, string][] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`f-${name}`} className="label">
        {label}
      </label>
      <select id={`f-${name}`} name={name} defaultValue={value} className="input">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}
