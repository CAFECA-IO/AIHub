import { costByModel, getPlanFeeMicro, listEstimates, planStats, unusedCredits } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { Select, one } from "@/components/admin";
import { EstimatePanel, ParamsForm, PlanFeeForm } from "@/components/FinancePanel";
import { Chip, DataTable, Kpi, Mono, PageHeader, Section, compact, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { availableModels } from "@/server/catalog";
import { fmtTime, monthStart } from "@/server/cluster";
import { db } from "@/server/db";
import { loadFinance, PERIODS, sumRows, type Period } from "@/server/finance";

export const metadata: Metadata = { title: "成本與收入" };

// Info: (20261219 - Luphia) 四捨五入到分之後為 0 的金額不加負號，避免出現「−$0.00」
const neg = (micro: bigint) => (micro < 5_000n ? usd(0n, 2) : `−${usd(micro, 2)}`);
const signed = (micro: bigint) => (micro <= -5_000n ? `−${usd(-micro, 2)}` : usd(micro < 0n ? 0n : micro, 2));
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
const monthLabel = (m: string, current: string) => `${m.replace("-", "/")}${m === current ? "（至今）" : ""}`;

export default async function AdminFinance({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const period: Period = one(sp, "period") in PERIODS ? (one(sp, "period") as Period) : "6m";
  const [{ params, rows, internal, locutus }, credits, byModel, estimates, models, fee, plans] = await Promise.all([loadFinance(period), unusedCredits(db()), costByModel(db(), monthStart()), listEstimates(db(), 5), availableModels(), getPlanFeeMicro(db()), planStats(db())]);
  const total = sumRows(rows);
  const cur = rows.at(-1)!;
  const current = cur.month;
  const pending = estimates.find((e) => e.status === "pending") ?? null;
  const history = estimates.filter((e) => e.status !== "pending");

  // Info: (20261219 - Luphia) 內部服務成本：每把金鑰一欄
  const keys = [...new Map(internal.map((i) => [i.keyId, i.name])).entries()];
  const internalOf = (m: string, id: string) => internal.find((i) => i.month === m && i.keyId === id)?.costMicro ?? 0n;

  const maxBar = rows.reduce((m, r) => Math.max(m, Number(r.feeMicro + r.planCashMicro), Number(r.fxMicro + r.hwMicro + r.pointsMicro)), 1);
  const curTotal = byModel.reduce((a, m) => a + m.costMicro, 0n);

  return (
    <>
      <PageHeader
        title="成本與收入"
        sub="入金、手續費收入、上游成本，以及扣除換匯與硬體成本後的估算毛利。"
        actions={
          <a href={`/api/admin/finance/export?period=${period}`} className="btn btn-ghost">
            匯出 CSV
          </a>
        }
      />
      <div className="flex flex-col gap-[18px]">
        <form method="get" className="card flex flex-wrap items-end gap-3.5 p-4">
          <Select name="period" label="期間" value={period} options={Object.entries(PERIODS)} />
          <button type="submit" className="btn btn-ghost">
            套用
          </button>
          <span className="text-xs text-mut">以台北時間的月份統計。</span>
        </form>

        <Section title="金流（本月）">
          <div className="flex flex-wrap gap-3">
            <Kpi label="入金" value={usd(cur.grossMicro, 2)} sub={`${num(cur.deposits)} 筆`} />
            <Kpi label="上游成本" value={usd(cur.upstreamMicro, 2)} sub="應付給供應商，與用量扣款相等" />
            <Kpi label="未使用的儲值額度" value={usd(credits.cashMicro, 2)} sub="預收款，屬於負債" />
            <Kpi label="未使用的優惠點數" value={usd(credits.pointsMicro, 2)} sub="用掉時由平臺負擔上游成本" />
          </div>
        </Section>

        <Section title="毛利估算（本月）" right={<Chip kind="warn">含估算值</Chip>}>
          <div className="flex flex-wrap gap-3">
            <Kpi label="手續費收入" value={usd(cur.feeMicro, 2)} sub="入金的 5%" />
            <Kpi label="月費收入" value={usd(cur.planCashMicro, 2)} sub={cur.planPointsMicro > 0n ? `另有 ${usd(cur.planPointsMicro, 2)} 以優惠點數支付` : "不含以優惠點數支付的部分"} />
            <Kpi label="換匯成本（估）" value={neg(cur.fxMicro)} sub={`${params.fxBase === "upstream" ? "上游成本" : "入金"} × ${params.fxRatePercent}%`} />
            <Kpi label="硬體成本（估）" value={neg(cur.hwMicro)} sub="每月固定" />
            <Kpi label="優惠點數成本" value={neg(cur.pointsMicro)} sub="以優惠點數支付的用量" />
            <Kpi label="估算毛利" value={signed(cur.marginMicro)} sub={`毛利率 ${pct(cur.marginPct)}`} />
          </div>
        </Section>
        <p className="note m-0 bg-accb">
          用量照上游原價向使用者扣款，用量本身不產生毛利，<strong>收入來自儲值時的 5% 手續費與月費方案</strong>。以優惠點數支付的月費沒有實際收入，不列入。收到的是 BOLT，付給上游的是美元，中間有換匯成本；系統另有主機等硬體成本。這兩項沒有逐筆紀錄，以下方的參數估算，實際金額以交易所與主機商的帳單為準。使用者以優惠點數支付的用量沒有對應的收入，上游成本由平臺負擔，依實際使用金額列為成本。
        </p>

        <Section title="估算參數">
          <ParamsForm fxRatePercent={params.fxRatePercent} fxBase={params.fxBase} hwMonthlyUsd={params.hwMonthlyUsd} updated={params.updatedAt ? `${fmtTime(params.updatedAt)} 由 ${params.updatedBy?.slice(0, 6)}…${params.updatedBy?.slice(-4)} 修改` : "初始值，尚未修改"} />
          <EstimatePanel
            models={models.map((m) => m.id)}
            current={{ fxRatePercent: params.fxRatePercent, hwMonthlyUsd: params.hwMonthlyUsd }}
            pending={pending && { id: pending.id, modelId: pending.modelId, createdAt: fmtTime(pending.createdAt), fxRatePercent: pending.fxRatePercent, fxReason: pending.fxReason, hwMonthlyUsd: pending.hwMonthlyUsd, hwReason: pending.hwReason, context: pending.context }}
            history={history.map((e) => ({ id: e.id, status: e.status, createdAt: fmtTime(e.createdAt), modelId: e.modelId, fxRatePercent: e.fxRatePercent, hwMonthlyUsd: e.hwMonthlyUsd }))}
          />
        </Section>

        <Section title="月費方案">
          <PlanFeeForm feeUsd={(Number(fee) / 1_000_000).toFixed(2)} active={plans.active} knowledge={plans.knowledge} items={plans.items} bytes={plans.bytes} />
        </Section>

        <Section title="每月收入與成本（USD）">
          <div className="card p-4">
            <div className="mb-3.5 flex flex-wrap gap-5 text-[13px] text-mut">
              <span className="inline-flex items-center gap-2">
                <span className="size-3 rounded-[3px] bg-bar" />
                手續費與月費收入
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="size-3 rounded-[3px] bg-mut" />
                換匯、硬體與優惠點數成本
              </span>
            </div>
            <div role="img" aria-label="每月手續費收入與估算成本的長條圖" className="flex h-[190px] items-end gap-3 overflow-x-auto">
              {rows.map((r) => {
                const cost = r.fxMicro + r.hwMicro + r.pointsMicro;
                const income = r.feeMicro + r.planCashMicro;
                const h = (v: bigint) => `${Math.max(2, Math.round((Number(v) / maxBar) * 140))}px`;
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
              r.diffMicro === 0n ? usd(0n, 2) : <span key="d" className="font-semibold text-bad">{signed(r.diffMicro)}</span>,
              neg(r.fxMicro),
              neg(r.hwMicro),
              neg(r.pointsMicro),
              signed(r.marginMicro),
              pct(r.marginPct),
            ])}
            foot={["合計", usd(total.grossMicro, 2), usd(total.feeMicro, 2), usd(total.planCashMicro, 2), usd(total.upstreamMicro, 2), signed(total.diffMicro), neg(total.fxMicro), neg(total.hwMicro), neg(total.pointsMicro), signed(total.marginMicro), pct(total.marginPct)]}
          />
          <p className="m-0 text-[13px] text-mut">扣款差異 = 使用者被扣的用量款 − 上游成本，正常為 0；不為 0 代表計量或結算有問題，需要對帳。進行中的請求不列入。修改估算參數後，所有月份會以新的參數重算；當月尚未結束時，硬體成本仍以整月計；第一次有入金或請求之前的月份不計硬體成本。</p>
        </Section>

        <Section title="內部服務成本（另計，未列入上方毛利）" right={<Link href="/admin/internal">管理內部金鑰</Link>}>
          <DataTable
            minWidth={Math.max(640, 360 + keys.length * 140)}
            columns={[{ label: "月份" }, ...keys.map(([, name]) => ({ label: name, align: "right" as const })), { label: "內部成本合計", align: "right" }, { label: "扣除後的毛利", align: "right" }]}
            rows={[...rows].reverse().map((r) => [monthLabel(r.month, current), ...keys.map(([id]) => usd(internalOf(r.month, id), 2)), usd(r.internalMicro, 2), signed(r.afterInternalMicro)])}
            foot={["合計", ...keys.map(([id]) => usd(internal.filter((i) => i.keyId === id).reduce((a, i) => a + i.costMicro, 0n), 2)), usd(total.internalMicro, 2), signed(total.afterInternalMicro)]}
          />
          <p className="m-0 text-[13px] text-mut">內部金鑰的呼叫不向任何使用者收費，上游成本由平臺負擔。它和使用者用量分開統計，不影響上方的扣款差異與毛利；最右欄是把它一併扣除後的結果，供整體損益參考。</p>
        </Section>

        <Section title="Locutus 節點用量（成本計入硬體成本）" right={<Link href="/admin/locutus">管理節點</Link>}>
          <DataTable
            minWidth={760}
            columns={[{ label: "月份" }, { label: "模型" }, { label: "請求數", align: "right" }, { label: "失敗", align: "right" }, { label: "輸入 token", align: "right" }, { label: "輸出 token", align: "right" }, { label: "平均耗時", align: "right" }]}
            rows={locutus.map((l) => [monthLabel(l.month, current), <Mono key="m">{l.modelId}</Mono>, num(l.requests), num(l.failed), compact(l.promptTokens), compact(l.completionTokens), l.requests > 0 ? `${(l.latencyMs / l.requests / 1000).toFixed(1)} 秒` : "—"])}
            empty="這段期間沒有 Locutus 的請求。"
          />
          <p className="m-0 text-[13px] text-mut">Locutus 是自有的地端模型，只有內部服務金鑰可以呼叫，價格為 0，所以不會出現在上方的內部服務成本。它的成本是節點的主機、電費與折舊，請算進「硬體成本（估）」的每月金額。</p>
        </Section>

        <Section title="使用者用量的上游成本：依供應商與模型（本月）">
          <DataTable
            minWidth={700}
            columns={[{ label: "供應商" }, { label: "模型" }, { label: "上游成本", align: "right" }, { label: "占比", align: "right" }, { label: "每千次請求成本", align: "right" }]}
            rows={byModel.map((m) => [m.provider, <Mono key="m">{m.modelId}</Mono>, usd(m.costMicro, 2), curTotal > 0n ? `${((Number(m.costMicro) / Number(curTotal)) * 100).toFixed(1)}%` : "—", m.requests > 0 ? usd((m.costMicro * 1000n) / BigInt(m.requests), 2) : "—"])}
            empty="本月還沒有使用者的請求。"
          />
        </Section>
      </div>
    </>
  );
}
