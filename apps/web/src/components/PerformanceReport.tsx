import { loadCatalog, usagePerformance, usageSummary, usageTopAccounts, listRequests, type UsageFilter } from "@aihub/db";
import Link from "next/link";
import { db } from "@/server/db";
import { dateKey, periods, reportPeriod, type Search } from "@/server/performance";
import { fmtTime } from "@/server/cluster";
import { AccountLink, Pager, Select, one, pageOf } from "./admin";
import { StatusChip } from "./requests";
import { DataTable, Mono, Section, num, usd, Chip } from "./ui";
import { Performance } from "./Performance";
import { PeriodPicker } from "./PerformanceFilters";

const PAGE_SIZE = 25;
const STATUSES = { ok: "完成", abnormal: "結束異常", error: "失敗", aborted: "已中斷", pending: "進行中" };
const SOURCES = { user: "使用者", internal: "內部服務", all: "全部" };

export async function PerformanceReport({ sp, providerPage = false }: { sp: Search; providerPage?: boolean }) {
  const { providers, models } = await loadCatalog(db());
  const period = reportPeriod(sp);
  const { query, since, until, previous, previousEnd, stepHours } = period;
  const source = !providerPage && Object.hasOwn(SOURCES, one(sp, "source")) ? (one(sp, "source") as keyof typeof SOURCES) : "user";
  const provider = providers.find((p) => p.id === one(sp, "provider") && (!providerPage || p.id !== "locutus"))?.id;
  const modelId = providerPage ? undefined : models.find((m) => m.id === one(sp, "model") && (!provider || provider === m.providerId))?.id;
  const filter = { since, until, provider, modelId, source };
  if (provider) query.set("provider", provider);
  if (modelId) query.set("model", modelId);
  if (source !== "user") query.set("source", source);
  const status = Object.hasOwn(STATUSES, one(sp, "status")) ? (one(sp, "status") as keyof typeof STATUSES) : "";
  const step = stepHours * 3600000;
  const dates = Array.from({ length: period.count }, (_, i) => {
    const d = new Date(+since + step * i);
    return dateKey(d) + (stepHours === 1 ? " " + String(i).padStart(2, "0") + ":00" : "");
  });
  const slot = Number(one(sp, "slot") || -1);
  const list: UsageFilter = { ...filter, ...(status === "abnormal" ? { abnormalFinish: true } : { status: status || undefined }) };
  const detail = new URLSearchParams(query);
  if (Number.isInteger(slot) && dates[slot]) {
    list.since = new Date(+since + slot * step);
    list.until = new Date(Math.min(+until, +list.since + step));
    detail.set("slot", String(slot));
  }
  const page = pageOf(sp.page);
  const summary = providerPage ? null : usageSummary(db(), filter);
  const [report, top, details] = await Promise.all([
    usagePerformance(db(), { ...filter, previous, previousEnd, stepHours }),
    source === "internal" ? [] : usageTopAccounts(db(), filter, 8, "requests"),
    !summary
      ? null
      : Promise.all([
          summary,
          status || dates[slot] ? usageSummary(db(), list) : summary,
          listRequests(db(), list, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
        ]),
  ]);
  const total = report.rows.find((r) => r.current && !r.provider && r.bucket === null);
  const names = Object.fromEntries(providers.map((p) => [p.id, p.name]));
  const frac = top[0] && total ? top[0].requests / total.requests : 0;
  return (
    <div className="flex min-w-0 flex-col gap-[18px]">
      <form key={query.toString()} method="get" className="card flex flex-wrap items-end gap-3 p-4 [&>div]:max-w-full">
        <PeriodPicker range={period.range} options={Object.entries(periods)} from={dateKey(since)} to={dateKey(new Date(+until - 1))} />
        {!providerPage && <Select name="source" label="來源" value={source} options={Object.entries(SOURCES)} />}
        <Select
          name="provider"
          label="供應商"
          value={provider ?? ""}
          options={[["", "全部供應商"], ...providers.filter((p) => !providerPage || p.id !== "locutus").map((p): [string, string] => [p.id, p.name])]}
        />
        {!providerPage && (
          <Select name="model" label="模型" value={modelId ?? ""} options={[["", "全部模型"], ...models.map((m): [string, string] => [m.id, m.id])]} />
        )}
        <button className="btn">套用</button>
      </form>
      {!providerPage && one(sp, "model") && !modelId && (
        <p role="alert" className="note bg-warnb">
          所選模型與供應商不符或已下架，已清除模型條件。
        </p>
      )}
      {period.issue && (
        <p role="alert" className="note bg-warnb">
          {period.issue}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-2 text-xs text-mut">
        <span>台北時間 · {period.label}</span>
        <span>來源 · {SOURCES[source]}　金額 · USD</span>
      </div>
      {frac >= 0.5 && <p className="note bg-warnb">流量集中 · 單一帳號占本期請求 {(frac * 100).toFixed(1)}%，請搭配活躍使用者數判讀成長。</p>}
      <Performance
        key={query.toString()}
        dates={dates}
        step={stepHours}
        rows={report.rows}
        names={names}
        query={query.toString()}
        source={source}
        providerPage={providerPage}
        fx={(report.fxBase === "upstream" ? "上游成本" : "分攤入金") + " × " + report.fxRatePercent + "%"}
      />
      {providerPage && (
        <Section title="供應商營運狀態" right={<Link href="/admin/locutus">Locutus 內部節點另計 →</Link>}>
          <div className="grid gap-3 md:grid-cols-2">
            {providers
              .filter((p) => p.id !== "locutus" && (!provider || p.id === provider))
              .map((p) => {
                const stats = report.rows.filter((r) => r.current && r.provider === p.id);
                const r = stats.find((s) => !s.model);
                const best = stats.filter((s) => s.model && s.ok).sort((a, b) => b.ok - a.ok)[0];
                return (
                  <article className="card flex flex-col gap-2 p-4" key={p.id}>
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{p.name}</strong>
                      <Chip kind={p.enabled ? "ok" : "mute"}>{p.enabled ? "已啟用" : "已停用"}</Chip>
                      <Link className="ml-auto" href={"/admin/providers?view=settings#provider-" + p.id}>
                        管理設定
                      </Link>
                    </div>
                    <div>
                      {r ? num(r.requests) + " 次請求 · 完成 " + ((100 * r.ok) / r.requests).toFixed(1) + "% · 成本 " + usd(BigInt(r.cost)) : "本期無流量"}
                    </div>
                    <p className="break-all text-sm text-mut">熱門模型　{best?.model ?? "—"}</p>
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-mut">
                      <span>上次連線測試　{p.checkedAt ? fmtTime(p.checkedAt) + (p.checkOk ? " 通過" : " 失敗") : "未測試"}</span>
                      <Link href={"/admin/usage?" + new URLSearchParams({ ...Object.fromEntries(query), provider: p.id }).toString()}>查看用量 →</Link>
                    </div>
                  </article>
                );
              })}
          </div>
        </Section>
      )}
      {details && (
        <>
          <p className="text-sm text-mut">
            失敗 {num(details[0].failed)} 筆 · 結束異常 {num(details[0].abnormal)} 筆 · 平均完成延遲{" "}
            {details[0].avgLatencyMs === null ? "—" : num(details[0].avgLatencyMs) + " ms"} · 輸入 {num(details[0].promptTokens)} ／ 輸出{" "}
            {num(details[0].completionTokens)} Token
          </p>
          {source !== "internal" && (
            <Section title="請求最多的使用者">
              <DataTable
                columns={[{ label: "帳號" }, { label: "請求數", align: "right" }, { label: "花費", align: "right" }]}
                rows={top.map((t) => [<AccountLink key="a" account={t.account} />, num(t.requests), usd(t.costMicro)])}
              />
            </Section>
          )}
          <div id="records" className="scroll-mt-20" />
          <Section
            title={"請求紀錄 · " + num(details[1].requests) + " 筆"}
            right={
              <form className="flex flex-wrap items-end gap-2" method="get" action="/admin/usage#records" key={detail.toString() + status}>
                {Array.from(detail, ([name, v]) => (
                  <input type="hidden" key={name} name={name} value={v} />
                ))}
                {dates[slot] && <Link href={"/admin/usage?" + query + "#records"}>{dates[slot]} 起 ×</Link>}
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
              rows={details[2].map((r) => [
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
              totalPages={Math.max(1, Math.ceil(details[1].requests / PAGE_SIZE))}
              href={(p) => "/admin/usage?" + new URLSearchParams([...detail, ["status", status], ["page", String(p)]]) + "#records"}
            />
          </Section>
        </>
      )}
    </div>
  );
}
