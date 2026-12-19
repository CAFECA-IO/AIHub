import { listRequests, usageByModel, usageDaily, usageSummary, usageTopAccounts, type UsageFilter } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { AccountLink, Pager, Select, one, pageOf } from "@/components/admin";
import { StatusChip } from "@/components/requests";
import { Bars, Chip, DataTable, Kpi, Mono, PageHeader, Section, compact, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { daysAgoStart, fmtTime, monthStart } from "@/server/cluster";
import { allModelIds } from "@/server/catalog";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "用量統計" };

const PAGE_SIZE = 25;
const RANGES = { "7d": "最近 7 天", "30d": "最近 30 天", month: "本月" } as const;
const STATUSES = { ok: "完成", abnormal: "完成但結束異常（空回應、截斷）", error: "失敗", aborted: "已中斷", pending: "進行中" } as const;
const SOURCES = { user: "使用者", internal: "內部服務", all: "全部" } as const;

export default async function AdminUsage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const range = one(sp, "range") in RANGES ? (one(sp, "range") as keyof typeof RANGES) : "30d";
  // Info: (20261219 - Luphia) 預設只看使用者的用量；內部服務金鑰的成本由平臺負擔，另外統計
  const source = one(sp, "source") in SOURCES ? (one(sp, "source") as keyof typeof SOURCES) : "user";
  const filter: UsageFilter = { since: range === "month" ? monthStart() : daysAgoStart(range === "7d" ? 6 : 29), source };
  const modelIds = await allModelIds();
  if (modelIds.includes(one(sp, "model"))) filter.modelId = one(sp, "model");
  // Info: (20261219 - Luphia) 「進行中」只用來篩選下方的請求紀錄，統計數字不分狀態
  const status = one(sp, "status") in STATUSES ? (one(sp, "status") as keyof typeof STATUSES) : "";
  const listFilter: UsageFilter = status === "abnormal" ? { ...filter, abnormalFinish: true } : { ...filter, status: status || undefined };
  const page = pageOf(sp.page);

  const [summary, daily, byModel, top, listed, rows] = await Promise.all([
    usageSummary(db(), filter),
    usageDaily(db(), filter),
    usageByModel(db(), filter),
    usageTopAccounts(db(), filter, 8),
    usageSummary(db(), listFilter),
    listRequests(db(), listFilter, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
  ]);

  const days = Math.min(14, Math.round((daysAgoStart(0).getTime() - filter.since.getTime()) / 86_400_000) + 1);
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const chart = Array.from({ length: days }, (_, i) => {
    const d = new Date(daysAgoStart(days - 1 - i).getTime() + 8 * 3600_000);
    const n = byDay.get(d.toISOString().slice(0, 10))?.requests ?? 0;
    return { label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`, value: n, display: compact(n) };
  });
  const errorRate = summary.requests > 0 ? (summary.failed / summary.requests) * 100 : 0;
  const href = (p: number) => `/admin/usage?${new URLSearchParams(Object.entries({ range, source: source === "user" ? "" : source, model: filter.modelId ?? "", status, page: String(p) }).filter(([, v]) => v)).toString()}`;

  return (
    <>
      <PageHeader title="用量統計" sub="全站的請求、token 與上游成本，可依來源、模型與使用者拆解。預設只看使用者的用量，不含內部服務。" />
      <div className="flex flex-col gap-[18px]">
        <form method="get" className="card flex flex-wrap items-end gap-3.5 p-4">
          <Select name="range" label="期間" value={range} options={Object.entries(RANGES)} />
          <Select name="source" label="來源" value={source} options={Object.entries(SOURCES)} />
          <Select name="model" label="模型" value={filter.modelId ?? ""} options={[["", "全部模型"], ...modelIds.map((id): [string, string] => [id, id])]} />
          <Select name="status" label="請求紀錄的狀態" value={status} options={[["", "全部"], ...Object.entries(STATUSES)]} />
          <button type="submit" className="btn btn-ghost">
            套用
          </button>
        </form>

        <div className="flex flex-wrap gap-3">
          <Kpi label="請求數" value={num(summary.requests)} sub={`失敗 ${num(summary.failed)} 筆 · 結束異常 ${num(summary.abnormal)} 筆`} />
          <Kpi label="上游成本" value={usd(summary.costMicro, 2)} sub={source === "internal" ? "由平臺負擔，不向使用者收費" : source === "all" ? "含內部服務的成本" : "與使用者的用量扣款相同"} />
          <Kpi label="輸入 token" value={compact(summary.promptTokens)} />
          <Kpi label="輸出 token" value={compact(summary.completionTokens)} />
          <Kpi label="錯誤率" value={`${errorRate.toFixed(1)}%`} sub="失敗的請求不收費" />
          <Kpi label="平均延遲" value={summary.avgLatencyMs === null ? "—" : `${(summary.avgLatencyMs / 1000).toFixed(1)} 秒`} sub="成功的請求" />
        </div>

        <Section title="每日請求數">
          <div className="card p-4">
            <Bars data={chart} label="每日請求數" />
          </div>
        </Section>

        <div className="flex flex-wrap gap-4">
          <div className="min-w-0 flex-[3_1_520px]">
            <Section title="依模型">
              <DataTable
                columns={[{ label: "模型" }, { label: "請求數", align: "right" }, { label: "輸入 token", align: "right" }, { label: "輸出 token", align: "right" }, { label: "上游成本", align: "right" }]}
                rows={byModel.map((m) => [<Mono key="m">{m.modelId.replace(/^anthropic\//, "")}</Mono>, num(m.requests), compact(m.promptTokens), compact(m.completionTokens), usd(m.costMicro, 2)])}
                foot={["合計", num(summary.requests), compact(summary.promptTokens), compact(summary.completionTokens), usd(summary.costMicro, 2)]}
                empty="這段期間沒有請求。"
              />
            </Section>
          </div>
          <div className="min-w-0 flex-[2_1_360px]">
            <Section title="用量最高的使用者">
              <DataTable columns={[{ label: "帳號" }, { label: "請求數", align: "right" }, { label: "花費", align: "right" }]} rows={top.map((t) => [<AccountLink key="a" account={t.account} />, num(t.requests), usd(t.costMicro, 2)])} empty={source === "internal" ? "內部服務的請求不屬於任何使用者。" : "這段期間沒有請求。"} />
            </Section>
          </div>
        </div>

        <Section title="請求紀錄" right={<span className="text-xs text-mut">共 {num(listed.requests)} 筆；不含請求與回應的內容</span>}>
          <DataTable
            minWidth={900}
            columns={[{ label: "時間" }, { label: "帳號" }, { label: "模型" }, { label: "輸入 token", align: "right" }, { label: "輸出 token", align: "right" }, { label: "成本", align: "right" }, { label: "狀態" }]}
            rows={rows.map((r) => [
              fmtTime(r.createdAt),
              r.account ? (
                <AccountLink key="a" account={r.account} />
              ) : (
                <Link key="a" href="/admin/internal">
                  內部 · {r.keyName}
                </Link>
              ),
              <Mono key="m">{r.modelId.replace(/^anthropic\//, "")}</Mono>,
              num(r.promptTokens),
              num(r.completionTokens),
              usd(r.costMicro),
              <StatusChip key="s" status={r.status} finishReason={r.finishReason} errorCode={r.errorCode} />,
            ])}
            empty="沒有符合條件的請求。"
          />
          <Pager page={page} totalPages={Math.max(1, Math.ceil(listed.requests / PAGE_SIZE))} href={href} />
        </Section>
      </div>
    </>
  );
}
