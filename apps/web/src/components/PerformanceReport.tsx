import { loadCatalog, usagePerformance, usageSummary, usageTopAccounts, listRequests, type UsageFilter } from "@aihub/db";
import Link from "next/link";
import { db } from "@/server/db";
import { dateKey, periods, reportPeriod, type Search } from "@/server/performance";
import { fmtTime } from "@/server/cluster";
import { AccountLink, Pager, Select, one, pageOf } from "./admin";
import { StatusChip } from "./requests";
import { DataTable, Mono, Section, num, usd, PageHeader } from "./ui";
import { Performance } from "./Performance";
import { PeriodPicker } from "./PerformanceFilters";

const PAGE_SIZE = 10;
const STATUSES = { ok: "完成", abnormal: "結束異常", error: "失敗", aborted: "已中斷", pending: "進行中" };
const SOURCES = { user: "使用者", internal: "內部服務", all: "全部" };

export async function PerformanceReport({ sp }: { sp: Search }) {
  const { providers, models } = await loadCatalog(db());
  const period = reportPeriod(sp);
  const { query, since, until, previous, previousEnd, stepHours } = period;
  const source = Object.hasOwn(SOURCES, one(sp, "source")) ? (one(sp, "source") as keyof typeof SOURCES) : "user";
  const provider = providers.find((p) => p.id === one(sp, "provider"))?.id;
  const modelId = models.find((m) => m.id === one(sp, "model") && (!provider || provider === m.providerId))?.id;
  const filter = { since, until, provider, modelId, source };
  if (provider) query.set("provider", provider);
  if (modelId) query.set("model", modelId);
  if (source !== "user") query.set("source", source);
  const status = Object.hasOwn(STATUSES, one(sp, "status")) ? (one(sp, "status") as keyof typeof STATUSES) : "";
  const step = stepHours * 3600000;
  const labels = (start: Date) =>
    Array.from({ length: period.count }, (_, i) => {
      const d = new Date(+start + step * i);
      return dateKey(d) + (stepHours === 1 ? " " + String(i).padStart(2, "0") + ":00" : "");
    });
  const dates = labels(since);
  const slot = Number(one(sp, "slot") || -1);
  const list: UsageFilter = { ...filter, ...(status === "abnormal" ? { abnormalFinish: true } : { status: status || undefined }) };
  const detail = new URLSearchParams(query);
  detail.set("view", "records");
  if (Number.isInteger(slot) && dates[slot]) {
    list.since = new Date(+since + slot * step);
    list.until = new Date(Math.min(+until, +list.since + step));
    detail.set("slot", String(slot));
  }
  const page = pageOf(sp.page);

  const back = (
    <Link className="btn btn-ghost btn-sm" href={"/admin/usage?" + query}>
      ← 用量統計
    </Link>
  );
  if (sp.view === "records" || status || dates[slot]) {
    const [listed, rows] = await Promise.all([usageSummary(db(), list), listRequests(db(), list, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
    return (
      <>
        <PageHeader
          title="請求紀錄"
          sub={[SOURCES[source], modelId ?? provider, fmtTime(list.since) + " – " + fmtTime(list.until!)].filter(Boolean).join(" · ")}
          actions={back}
        />
        <p className="mb-3 text-sm text-mut">
          失敗 {num(listed.failed)} 筆 · 結束異常 {num(listed.abnormal)} 筆 · 平均完成延遲{" "}
          {listed.avgLatencyMs === null ? "—" : num(listed.avgLatencyMs) + " ms"} · 輸入 {num(listed.promptTokens)} ／ 輸出 {num(listed.completionTokens)} Token
        </p>
        <Section
          title={"符合條件 · " + num(listed.requests) + " 筆"}
          right={
            <form className="flex flex-wrap items-end gap-2" method="get" action="/admin/usage" key={detail.toString() + status}>
              {Array.from(detail, ([name, v]) => (
                <input type="hidden" key={name} name={name} value={v} />
              ))}
              {dates[slot] && <Link href={"/admin/usage?view=records&" + query}>{dates[slot]} 起 ×</Link>}
              <Select name="status" label="僅篩選紀錄" value={status} options={[["", "全部狀態"], ...Object.entries(STATUSES)]} />
              <button className="btn btn-ghost">篩選</button>
            </form>
          }
        >
          <DataTable
            minWidth={900}
            columns={[
              { label: "時間" },
              { label: "帳號" },
              { label: "模型" },
              { label: "輸入 token", align: "right" },
              { label: "輸出 token", align: "right" },
              { label: "成本", align: "right" },
              { label: "狀態" },
            ]}
            rows={rows.map((r) => [
              fmtTime(r.createdAt),
              r.account ? (
                <AccountLink key="a" account={r.account} />
              ) : (
                <Link key="a" href="/admin/internal">
                  內部 · {r.keyName}
                </Link>
              ),
              <Mono key="m">{r.modelId}</Mono>,
              num(r.promptTokens),
              num(r.completionTokens),
              usd(r.costMicro),
              <StatusChip key="s" status={r.status} finishReason={r.finishReason} errorCode={r.errorCode} />,
            ])}
            empty="沒有符合條件的請求。"
          />

          <Pager
            page={page}
            totalPages={Math.max(1, Math.ceil(listed.requests / PAGE_SIZE))}
            href={(p) => "/admin/usage?" + new URLSearchParams([...detail, ["status", status], ["page", String(p)]])}
          />
        </Section>
      </>
    );
  }
  if (sp.view === "accounts" && source !== "internal") {
    const top = await usageTopAccounts(db(), { ...filter, status: "ok" }, 8, "requests");
    return (
      <>
        <PageHeader title="活躍使用者" sub={period.label + " · 本期至少完成一筆請求的帳號，按完成次數列出前 8 名。"} actions={back} />
        <Section title="完成次數排行">
          <DataTable
            columns={[{ label: "帳號" }, { label: "完成次數", align: "right" }, { label: "完成請求花費", align: "right" }]}
            rows={top.map((t) => [<AccountLink key="a" account={t.account} />, num(t.requests), usd(t.costMicro)])}
          />
        </Section>
      </>
    );
  }
  const [report, top] = await Promise.all([
    usagePerformance(db(), { ...filter, previous, previousEnd, stepHours }),
    source === "internal" ? [] : usageTopAccounts(db(), filter, 1, "requests"),
  ]);
  const total = report.rows.find((r) => r.current && !r.provider && r.bucket === null);
  const frac = top[0] && total ? top[0].requests / total.requests : 0;
  const names = Object.fromEntries(providers.map((p) => [p.id, p.name]));
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <h1 className="text-xl font-bold md:text-[22px]">用量統計</h1>
        <p className="order-last w-full text-xs text-mut md:order-none md:w-auto md:flex-1 md:px-3 md:text-sm">
          {dateKey(previous).slice(0, 4) === dateKey(until).slice(0, 4) ? period.label.replaceAll(/\d{4}-(\d{2})-(\d{2})/g, "$1/$2") : period.label}
        </p>
        <Link className="btn btn-ghost btn-sm" href={"/admin/usage?view=records&" + query}>
          請求紀錄 ↗
        </Link>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <details className="card px-3 py-2" key={query.toString()}>
          <summary className="cursor-pointer break-all text-xs text-mut md:text-sm">
            <span className="font-semibold text-acc">調整篩選</span>　{SOURCES[source]} · {modelId ?? names[provider ?? ""] ?? "全部供應商"} · 台北時間 · USD
          </summary>
          <form key={query.toString()} method="get" className="mt-3 flex flex-wrap items-end gap-3 pb-2 [&>div]:max-w-full [&_select]:max-w-full">
            <PeriodPicker range={period.range} options={Object.entries(periods)} from={dateKey(since)} to={dateKey(new Date(+until - 1))} />
            <Select name="source" label="來源" value={source} options={Object.entries(SOURCES)} />
            <Select
              name="provider"
              label="供應商"
              value={provider ?? ""}
              options={[["", "全部供應商"], ...providers.map((p): [string, string] => [p.id, p.name])]}
            />
            <Select name="model" label="模型" value={modelId ?? ""} options={[["", "全部模型"], ...models.map((m): [string, string] => [m.id, m.id])]} />
            <button className="btn">套用</button>
          </form>
        </details>
        {one(sp, "model") && !modelId && (
          <p role="alert" className="note bg-warnb">
            所選模型與供應商不符或已下架，已清除模型條件。
          </p>
        )}
        {period.issue && (
          <p role="alert" className="note bg-warnb">
            {period.issue}
          </p>
        )}

        <Performance
          key={query.toString()}
          dates={dates}
          previousDates={labels(previous)}
          step={stepHours}
          rows={report.rows}
          names={names}
          query={query.toString()}
          source={source}
          concentration={frac}
          fx={(report.fxBase === "upstream" ? "上游成本" : "分攤入金") + " × " + report.fxRatePercent + "%"}
        />
      </div>
    </>
  );
}
