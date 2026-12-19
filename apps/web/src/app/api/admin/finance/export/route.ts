import { requireAdminApi } from "@/server/admin";
import { loadFinance, PERIODS, type Period } from "@/server/finance";

const usd = (micro: bigint) => (Number(micro) / 1_000_000).toFixed(2);

/** Info: (20261219 - Luphia) 每月明細匯出 CSV（含估算值） */
export async function GET(req: Request) {
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const q = new URL(req.url).searchParams.get("period") ?? "6m";
  const period: Period = q in PERIODS ? (q as Period) : "6m";
  const { rows, params } = await loadFinance(period);
  const head = ["月份", "入金筆數", "入金 USD", "手續費收入", "月費收入", "上游成本", "扣款差異", "換匯成本（估）", "硬體成本（估）", "優惠點數成本", "估算毛利", "毛利率 %", "內部服務成本", "扣除內部服務後"];
  const lines = rows.map((r) => [r.month, r.deposits, usd(r.grossMicro), usd(r.feeMicro), usd(r.planCashMicro), usd(r.upstreamMicro), usd(r.diffMicro), usd(r.fxMicro), usd(r.hwMicro), usd(r.pointsMicro), usd(r.marginMicro), r.marginPct === null ? "" : r.marginPct.toFixed(1), usd(r.internalMicro), usd(r.afterInternalMicro)].join(","));
  const note = `# 估算參數：換匯成本率 ${params.fxRatePercent}%（基礎 ${params.fxBase === "upstream" ? "上游成本" : "全部入金"}），每月硬體成本 ${params.hwMonthlyUsd} USD`;
  return new Response("﻿" + [note, head.join(","), ...lines].join("\r\n") + "\r\n", {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="aihub-finance-${period}.csv"` },
  });
}
