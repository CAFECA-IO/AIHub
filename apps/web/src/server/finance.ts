import { usdToMicro } from "@aihub/billing";
import { financeMonthly, getFinanceParams, internalCostMonthly, locutusUsageMonthly, type FinanceParams, type MonthRow } from "@aihub/db";
import { db } from "./db";

export const PERIODS = { "6m": "最近 6 個月", "12m": "最近 12 個月", year: "今年" } as const;
export type Period = keyof typeof PERIODS;

/** Info: (20261219 - Luphia) 期間的起點：台北時間某月 1 日 00:00 */
export function periodStart(p: Period, now = new Date()): Date {
  const t = new Date(now.getTime() + 8 * 3600_000);
  const y = t.getUTCFullYear();
  const m = p === "year" ? 0 : t.getUTCMonth() - (p === "12m" ? 11 : 5);
  return new Date(Date.UTC(y, m, 1) - 8 * 3600_000);
}

export interface FinanceRow extends MonthRow {
  fxMicro: bigint;
  hwMicro: bigint;
  marginMicro: bigint;
  /** Info: (20261219 - Luphia) 毛利率（%）；沒有手續費收入時為 null */
  marginPct: number | null;
  /** Info: (20261219 - Luphia) 扣款差異 = 使用者被扣的用量款 − 上游成本，正常為 0 */
  diffMicro: bigint;
  afterInternalMicro: bigint;
}

/** Info: (20261219 - Luphia) 依估算參數算出每月的換匯、硬體成本與毛利 */
export function withEstimates(rows: MonthRow[], p: FinanceParams): FinanceRow[] {
  // Info: (20261219 - Luphia) 換匯成本率以「百萬分之一個百分點」計算，避免浮點誤差
  const rate = usdToMicro(p.fxRatePercent);
  const hw = usdToMicro(p.hwMonthlyUsd);
  // Info: (20261219 - Luphia) 服務開始前的月份不計硬體成本：從期間內第一個有入金或請求的月份起算
  const first = rows.findIndex((r) => r.deposits > 0 || r.upstreamMicro > 0n || r.internalMicro > 0n || r.planCashMicro > 0n);
  return rows.map((r, i) => {
    const hwThis = first >= 0 && i >= first ? hw : 0n;
    const base = p.fxBase === "deposits" ? r.grossMicro : r.upstreamMicro;
    const fx = (base * rate) / 100_000_000n;
    const revenue = r.feeMicro + r.planCashMicro;
    const margin = revenue - fx - hwThis - r.pointsMicro;
    return { ...r, fxMicro: fx, hwMicro: hwThis, marginMicro: margin, marginPct: revenue > 0n ? (Number(margin) / Number(revenue)) * 100 : null, diffMicro: r.chargedMicro - r.upstreamMicro, afterInternalMicro: margin - r.internalMicro };
  });
}

export async function loadFinance(period: Period) {
  const since = periodStart(period);
  const [params, months, internal, locutus] = await Promise.all([getFinanceParams(db()), financeMonthly(db(), since), internalCostMonthly(db(), since), locutusUsageMonthly(db(), since)]);
  return { since, params, rows: withEstimates(months, params), internal, locutus };
}

export function sumRows(rows: FinanceRow[]) {
  const s = (k: keyof FinanceRow) => rows.reduce((a, r) => a + (r[k] as bigint), 0n);
  const fee = s("feeMicro");
  const plan = s("planCashMicro");
  const margin = s("marginMicro");
  return {
    deposits: rows.reduce((a, r) => a + r.deposits, 0),
    grossMicro: s("grossMicro"),
    feeMicro: fee,
    upstreamMicro: s("upstreamMicro"),
    diffMicro: s("diffMicro"),
    fxMicro: s("fxMicro"),
    hwMicro: s("hwMicro"),
    pointsMicro: s("pointsMicro"),
    marginMicro: margin,
    planCashMicro: plan,
    marginPct: fee + plan > 0n ? (Number(margin) / Number(fee + plan)) * 100 : null,
    internalMicro: s("internalMicro"),
    afterInternalMicro: s("afterInternalMicro"),
  };
}
