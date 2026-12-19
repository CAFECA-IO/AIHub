import { modelImpact, usagePerformance, financeVersions, getPlanFeeMicro, listEstimates, planStats, unusedCredits } from "@aihub/db";
import { DEFAULT_DEPOSIT_POLICY } from "@aihub/billing";
import { FinanceDashboard } from "@/components/FinanceDashboard";
import type { ModelResult } from "@/components/finance-data";
import type { Metadata } from "next";
import Link from "next/link";
import { Select, one } from "@/components/admin";
import { EstimatePanel, ParamsForm, PlanFeeForm } from "@/components/FinancePanel";
import { DataTable, Kpi, Mono, Section, compact, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { availableModels } from "@/server/catalog";
import { fmtTime, monthStart } from "@/server/cluster";
import { db } from "@/server/db";
import { loadFinance, PERIODS, sumRows, type Period } from "@/server/finance";

export const metadata: Metadata = { title: "成本與收入" };

const signed = (v: bigint) => usd(v, v < 1000000n && v > -1000000n ? 6 : 2);
const neg = (v: bigint) => signed(-v);
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
const monthLabel = (m: string, current: string) => `${m.replace("-", "/")}${m === current ? "（至今）" : ""}`;

export default async function AdminFinance({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const period: Period = Object.hasOwn(PERIODS, one(sp, "period")) ? (one(sp, "period") as Period) : "6m";
  const now = new Date(),
    since = monthStart(now),
    taipei = new Date(+now + 8 * 3600000);
  const [{ params, rows, internal, locutus }, credits, impact, estimates, models, fee, plans, performance, versions] = await Promise.all([
    loadFinance(period),
    unusedCredits(db()),
    modelImpact(db(), since, now),
    listEstimates(db(), 5),
    availableModels(),
    getPlanFeeMicro(db()),
    planStats(db()),
    usagePerformance(db(), { since, until: now, previous: since, previousEnd: since, source: "user", stepHours: 24 }),
    financeVersions(db()),
  ]);
  const total = sumRows(rows);
  const cur = rows.at(-1)!;
  const current = cur.month;
  const pending = estimates.find((e) => e.status === "pending") ?? null;
  const history = estimates.filter((e) => e.status !== "pending");

  // Info: (20261219 - Luphia) 內部服務成本：每把金鑰一欄
  const keys = [...new Map(internal.map((i) => [i.keyId, i.name])).entries()];
  const internalOf = (m: string, id: string) => internal.find((i) => i.month === m && i.keyId === id)?.costMicro ?? 0n;

  const maxBar = rows.reduce((m, r) => Math.max(m, Number(r.feeMicro + r.planCashMicro), Number(r.fxMicro + r.hwMicro + r.pointsMicro + r.internalMicro)), 1);

  const impactMap = new Map(impact.map((x) => [x.model, x]));
  const enabled = new Set(models.map((m) => m.id));
  const results: ModelResult[] = [];
  for (const r of performance.rows) {
    if (!r.current || !r.model || !r.provider) continue;
    const x = impactMap.get(r.model);
    results.push({
      ...r,
      model: r.model,
      provider: r.provider,
      paid: x?.paid ?? 0,
      exclusive: x?.exclusive ?? 0,
      settled: x?.settled ?? 0,
      available: enabled.has(r.model),
    });
    enabled.delete(r.model);
  }
  for (const m of models)
    if (enabled.has(m.id))
      results.push({
        model: m.id,
        provider: m.providerId,
        available: true,
        current: true,
        bucket: null,
        requests: 0,
        ok: 0,
        users: 0,
        failed: 0,
        input: 0,
        output: 0,
        p95: null,
        cost: 0,
        points: 0,
        fee: 0,
        plan: 0,
        fx: 0,
        internal: 0,
        paid: 0,
        exclusive: 0,
        settled: 0,
      });
  results.sort((a, b) => b.cost - a.cost || b.ok - a.ok || a.model.localeCompare(b.model));
  const data = {
    row: cur,
    day: taipei.getUTCDate(),
    days: new Date(Date.UTC(taipei.getUTCFullYear(), taipei.getUTCMonth() + 1, 0)).getUTCDate(),
    price: Number(fee) / 1e6,
    feeRate: Number(DEFAULT_DEPOSIT_POLICY.feeBps) / 100,
    fxRate: Number(params.fxRatePercent),
    depositsBase: params.fxBase === "deposits",
    initial: !params.updatedAt,
    models: results,
  };
  const settings = (
    <div className="flex min-w-0 flex-col gap-3 [&_select]:max-w-full">
      <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">
        <div className="min-w-0">
          <Section title="每月成本假設">
            <ParamsForm
              key={params.updatedAt?.toISOString()}
              month={cur}
              fxRatePercent={params.fxRatePercent}
              fxBase={params.fxBase}
              hwMonthlyUsd={params.hwMonthlyUsd}
              updated={
                params.updatedAt ? `${fmtTime(params.updatedAt)} 由 ${params.updatedBy?.slice(0, 6)}…${params.updatedBy?.slice(-4)} 修改` : "初始值，尚未修改"
              }
            />
          </Section>
        </div>
        <section className="card flex min-w-0 flex-col gap-3 p-4 text-sm">
          <h2>成本來源</h2>
          <div>上游模型 · 系統計量　{signed(cur.upstreamMicro)}</div>
          <div>硬體 · 每月估算　{params.hwMonthlyUsd} USD</div>
          <Link href="/admin/internal">內部服務 · {signed(cur.internalMicro)} →</Link>
          <Link href="/admin/locutus">Locutus 電費及折舊 · 併入硬體費 →</Link>
          <details>
            <summary className="cursor-pointer text-acc">最近成本版本（{versions.length}）</summary>
            {versions.map((v, i) => (
              <div className="border-b border-line py-2 text-xs" key={i}>
                {fmtTime(new Date(v.at))} · {v.source === "ai" ? "AI" : "手動"} · ${v.hwMonthlyUsd} · {v.fxRatePercent}% ×{" "}
                {v.fxBase === "deposits" ? "入金" : "上游"}
              </div>
            ))}
            <p className="text-xs text-mut">保留最近 10 次設定變更。歷史報表以現行參數重算。</p>
          </details>
        </section>
      </div>
      <details className="min-w-0">
        <summary className="cursor-pointer py-2 text-sm text-acc">AI 估算與紀錄{pending ? " · 尚未套用" : ""}</summary>
        <EstimatePanel
          models={models.map((m) => m.id)}
          current={{ fxRatePercent: params.fxRatePercent, hwMonthlyUsd: params.hwMonthlyUsd }}
          pending={
            pending && {
              id: pending.id,
              modelId: pending.modelId,
              createdAt: fmtTime(pending.createdAt),
              fxRatePercent: pending.fxRatePercent,
              fxReason: pending.fxReason,
              hwMonthlyUsd: pending.hwMonthlyUsd,
              hwReason: pending.hwReason,
              context: pending.context,
            }
          }
          history={history.map((e) => ({
            id: e.id,
            status: e.status,
            createdAt: fmtTime(e.createdAt),
            modelId: e.modelId,
            fxRatePercent: e.fxRatePercent,
            hwMonthlyUsd: e.hwMonthlyUsd,
          }))}
        />
      </details>

      <details>
        <summary className="cursor-pointer py-2 text-sm text-acc">
          正式月費設定 · {usd(fee, 2)} / 30 天 · {plans.active} 個訂閱
        </summary>
        <PlanFeeForm feeUsd={(Number(fee) / 1_000_000).toFixed(2)} active={plans.active} knowledge={plans.knowledge} items={plans.items} bytes={plans.bytes} />
      </details>
    </div>
  );
  const details = (
    <div className="flex min-w-0 flex-col gap-3">
      <details className="card p-3">
        <summary className="cursor-pointer text-sm font-semibold text-acc">本月金流與未用額度</summary>
        <div className="mt-3 flex flex-wrap gap-2">
          <Kpi label="入金" value={signed(cur.grossMicro)} sub={num(cur.deposits) + " 筆"} />
          <Kpi label="上游成本" value={signed(cur.upstreamMicro)} sub={"用量扣款 " + signed(cur.chargedMicro)} />
          <Kpi label="未使用儲值" value={signed(credits.cashMicro)} sub="預收款，屬於負債" />
          <Kpi label="未使用優惠" value={signed(credits.pointsMicro)} sub={"月費另用點數 " + signed(cur.planPointsMicro)} />
        </div>
      </details>
      <details open={!!sp.period} className="card min-w-0 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-acc">歷史月報、內部服務、Locutus 與 CSV</summary>
        <div className="mt-3 flex min-w-0 flex-col gap-4">
          <form method="get" className="card flex flex-wrap items-end gap-3.5 p-4">
            <Select name="period" label="歷史明細期間" value={period} options={Object.entries(PERIODS)} />
            <button type="submit" className="btn btn-ghost">
              套用
            </button>
            <span className="text-xs text-mut">
              <a className="btn btn-sm btn-ghost" href={`/api/admin/finance/export?period=${period}`}>
                匯出 CSV
              </a>
            </span>
          </form>

          <Section title="每月收入與成本（USD）">
            <div className="card p-4">
              <div className="mb-3.5 flex flex-wrap gap-5 text-[13px] text-mut">
                <span className="inline-flex items-center gap-2">
                  <span className="size-3 rounded-[3px] bg-bar" />
                  手續費與月費收入
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="size-3 rounded-[3px] bg-mut" />
                  換匯、硬體、優惠及內部成本
                </span>
              </div>
              <div role="img" aria-label="每月手續費收入與估算成本的長條圖" className="flex h-[190px] items-end gap-3 overflow-x-auto">
                {rows.map((r) => {
                  const cost = r.fxMicro + r.hwMicro + r.pointsMicro + r.internalMicro;
                  const income = r.feeMicro + r.planCashMicro;
                  const h = (v: bigint) => `${Math.max(v > 0n ? 2 : 0, Math.round((Number(v) / maxBar) * 140))}px`;
                  return (
                    <div key={r.month} className="flex min-w-[56px] flex-1 flex-col items-center gap-1.5">
                      <div className="flex h-[150px] items-end gap-1.5">
                        <div title={`收入 ${usd(income, 2)}`} className="w-[22px] rounded-t bg-bar" style={{ height: h(income) }} />
                        <div title={`成本 ${usd(cost, 2)}`} className="w-[22px] rounded-t bg-mut" style={{ height: h(cost) }} />
                      </div>
                      <span className="whitespace-nowrap text-xs text-mut">{r.month.slice(2).replace("-", "/")}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </Section>

          <Section title="每月明細">
            <DataTable
              minWidth={1260}
              columns={[
                { label: "月份" },
                { label: "入金", align: "right" },
                { label: "手續費收入", align: "right" },
                { label: "月費收入", align: "right" },
                { label: "上游成本", align: "right" },
                { label: "扣款差異", align: "right" },
                { label: "換匯成本（估）", align: "right" },
                { label: "硬體成本（估）", align: "right" },
                { label: "優惠點數成本", align: "right" },
                { label: "估算毛利", align: "right" },
                { label: "毛利率", align: "right" },
              ]}
              rows={[...rows].reverse().map((r) => [
                monthLabel(r.month, current),
                usd(r.grossMicro, 2),
                usd(r.feeMicro, 2),
                usd(r.planCashMicro, 2),
                usd(r.upstreamMicro, 2),
                r.diffMicro === 0n ? (
                  usd(0n, 2)
                ) : (
                  <span key="d" className="font-semibold text-bad">
                    {signed(r.diffMicro)}
                  </span>
                ),
                neg(r.fxMicro),
                neg(r.hwMicro),
                neg(r.pointsMicro),
                signed(r.marginMicro),
                pct(r.marginPct),
              ])}
              foot={[
                "合計",
                usd(total.grossMicro, 2),
                usd(total.feeMicro, 2),
                usd(total.planCashMicro, 2),
                usd(total.upstreamMicro, 2),
                signed(total.diffMicro),
                neg(total.fxMicro),
                neg(total.hwMicro),
                neg(total.pointsMicro),
                signed(total.marginMicro),
                pct(total.marginPct),
              ]}
            />
            <p className="m-0 text-[13px] text-mut">
              扣款差異 = 使用者被扣的用量款 − 上游成本，正常為 0；不為 0
              代表計量或結算有問題，需要對帳。進行中的請求不列入。修改估算參數後，所有月份會以新的參數重算；當月尚未結束時，硬體成本仍以整月計；第一次有入金或請求之前的月份不計硬體成本。
            </p>
          </Section>

          <Section title="內部服務成本（已計入首頁損益）" right={<Link href="/admin/internal">管理內部金鑰</Link>}>
            <DataTable
              minWidth={Math.max(640, 360 + keys.length * 140)}
              columns={[
                { label: "月份" },
                ...keys.map(([, name]) => ({ label: name, align: "right" as const })),
                { label: "內部成本合計", align: "right" },
                { label: "扣除後的毛利", align: "right" },
              ]}
              rows={[...rows]
                .reverse()
                .map((r) => [
                  monthLabel(r.month, current),
                  ...keys.map(([id]) => usd(internalOf(r.month, id), 2)),
                  usd(r.internalMicro, 2),
                  signed(r.afterInternalMicro),
                ])}
              foot={[
                "合計",
                ...keys.map(([id]) =>
                  usd(
                    internal.filter((i) => i.keyId === id).reduce((a, i) => a + i.costMicro, 0n),
                    2,
                  ),
                ),
                usd(total.internalMicro, 2),
                signed(total.afterInternalMicro),
              ]}
            />
            <p className="m-0 text-[13px] text-mut">
              內部金鑰的呼叫不向任何使用者收費，上游成本由平臺負擔。它和使用者用量分開統計，不影響上方的扣款差異與毛利；最右欄為經營損益頁的估算損益。
            </p>
          </Section>

          <Section title="Locutus 節點用量（成本計入硬體成本）" right={<Link href="/admin/locutus">管理節點</Link>}>
            <DataTable
              minWidth={760}
              columns={[
                { label: "月份" },
                { label: "模型" },
                { label: "請求數", align: "right" },
                { label: "失敗", align: "right" },
                { label: "輸入 token", align: "right" },
                { label: "輸出 token", align: "right" },
                { label: "平均耗時", align: "right" },
              ]}
              rows={locutus.map((l) => [
                monthLabel(l.month, current),
                <Mono key="m">{l.modelId}</Mono>,
                num(l.requests),
                num(l.failed),
                compact(l.promptTokens),
                compact(l.completionTokens),
                l.requests > 0 ? `${(l.latencyMs / l.requests / 1000).toFixed(1)} 秒` : "—",
              ])}
              empty="這段期間沒有 Locutus 的請求。"
            />
            <p className="m-0 text-[13px] text-mut">
              Locutus 是自有的地端模型，只有內部服務金鑰可以呼叫，價格為
              0，所以不會出現在上方的內部服務成本。它的成本是節點的主機、電費與折舊，請算進「硬體成本（估）」的每月金額。
            </p>
          </Section>
        </div>
      </details>
    </div>
  );
  return <FinanceDashboard data={data} settings={settings} history={details} />;
}
