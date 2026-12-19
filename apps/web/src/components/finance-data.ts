import type { FinanceRow } from "../server/finance";
import type { PerformanceRow } from "@aihub/db";

export type ModelResult = PerformanceRow & { model: string; provider: string; paid: number; exclusive: number; settled: number; available: boolean };
export type FinanceData = {
  row: FinanceRow;
  day: number;
  days: number;
  price: number;
  feeRate: number;
  fxRate: number;
  depositsBase: boolean;
  initial: boolean;
  models: ModelResult[];
};
export type Scenario = { fee: number; price: number; extra: number; markup: number; model: string; demand: number };
export const initialPlan = (data: FinanceData): Scenario => ({ fee: data.feeRate, price: data.price, extra: 0, markup: 0, model: "", demand: 0 });
export const dollars = (n: bigint | number) => Number(n) / 1e6;
export const money = (n: number) =>
  (Math.abs(n) < 0.0000005 ? 0 : n).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: Math.abs(n) < 0.01 ? 6 : Math.abs(n) < 1 ? 4 : 2,
  });
export const sign = (n: number) => (n < 0 ? "text-bad" : n > 0 ? "text-ok" : "");

/** Info: (20261219 - Luphia) 僅外推本月流量與金流。硬體費用維持整月，額外入金依換匯基礎計算淨貢獻。 */
export function overview(d: FinanceData, forecast = false) {
  const r = d.row,
    scale = forecast ? d.days / d.day : 1;
  const fixed = dollars(r.hwMicro),
    income = dollars(r.feeMicro + r.planCashMicro) * scale;
  const contribution = dollars(r.afterInternalMicro + r.hwMicro) * scale;
  const result = Math.round((contribution - fixed) * 1e6) / 1e6;
  const gap = Math.max(0, -result),
    rate = (d.feeRate - (d.depositsBase ? d.fxRate : 0)) / 100;
  return {
    scale,
    fixed,
    income,
    contribution,
    result,
    gap,
    coverage: fixed ? (100 * contribution) / fixed : null,
    deposits: rate > 0 ? Math.ceil((gap / rate) * 100) / 100 : null,
    subscriptions: d.price > 0 ? Math.ceil(gap / d.price) : null,
  };
}

/** Info: (20261219 - Luphia) 以已結算金額為基準做增量試算。月費只計新增現金訂閱，需求變化等比例調整所選範圍的補貼與上游換匯。 */
export function simulate(d: FinanceData, p: Scenario) {
  const r = d.row,
    selected = d.models.find((m) => m.model === p.model);
  const cost = p.model ? dollars(selected?.cost ?? 0) : dollars(r.upstreamMicro);
  const points = p.model ? dollars(selected?.points ?? 0) : dollars(r.pointsMicro);
  const change = p.demand / 100;
  const fee = p.fee === d.feeRate ? dollars(r.feeMicro) : (dollars(r.grossMicro) * p.fee) / 100;
  const plans = dollars(r.planCashMicro) + p.price * p.extra;
  const markup = ((cost - points) * (1 + change) * p.markup) / 100;
  const fx = Math.max(0, dollars(r.fxMicro) + (d.depositsBase ? 0 : (cost * change * d.fxRate) / 100));
  const subsidy = Math.max(0, dollars(r.pointsMicro) + points * change);
  const fixed = dollars(r.hwMicro),
    internal = dollars(r.internalMicro);
  const result = fee + plans + markup - fx - subsidy - fixed - internal;
  return { fee, plans, markup, fx, subsidy, fixed, internal, result: Math.round(result * 1e6) / 1e6 };
}

export const groups = ["優先保障", "維持供應", "檢查補貼", "評估替代", "損益兩平", "樣本不足"];
export function quadrant(m: ModelResult) {
  if (!m.ok) return 5;
  const profit = Math.round(m.fee + m.plan - m.points - m.fx);
  if (!profit) return 4;
  return (profit > 0 ? 0 : 2) + (m.paid >= 3 ? 0 : 1);
}
