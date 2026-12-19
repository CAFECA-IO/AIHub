import type { PerformanceRow as Row } from "@aihub/db";
export const fields = { ok: "完成次數", users: "活躍使用者", requests: "請求數", tokens: "Token", cost: "上游成本", profit: "估算貢獻", error: "失敗率" };
export type Field = keyof typeof fields;
export function value(r: Row | undefined, k: Field): number {
  if (!r) return 0;
  switch (k) {
    case "tokens":
      return r.input + r.output;
    case "profit":
      return r.fee + r.plan - r.points - r.fx - r.internal;
    case "error":
      return r.requests ? (100 * r.failed) / r.requests : 0;
    default:
      return r[k];
  }
}

/** Info: (20261219 - Luphia) 前後期使用同一刻度，預設選取本期最高點。 */
export function chartScale(a: (Row | undefined)[], b: (Row | undefined)[], metric: Field) {
  const highest = Math.max(1, ...[...a, ...b].map((r) => value(r, metric)));
  const unit = 10 ** Math.floor(Math.log10(highest / 5));
  const step = Math.max(metric === "error" ? 0.01 : 1, ([1, 2, 2.5, 5, 10].find((x) => x * unit >= highest / 5) ?? 10) * unit);
  const interval = metric === "error" ? step : Math.ceil(step);
  const count = Math.ceil(highest / interval);
  const max = count * interval;
  const ticks = Array.from({ length: count + 1 }, (_, i) => (count - i) * interval);
  const peak = a.reduce((best, r, i) => (value(r, metric) > value(a[best], metric) ? i : best), 0);

  return { peak, max, ticks };
}
export function rankRows(current: Row[], group: "model" | "provider", sort: Field) {
  return current
    .filter((r) => r.provider && (group === "model" ? r.model : !r.model))
    .sort((r, s) => value(s, sort) - value(r, sort) || s.requests - r.requests || (r.model ?? r.provider!).localeCompare(s.model ?? s.provider!));
}

export const categories = { gain: "正貢獻", loss: "負貢獻", flat: "損益兩平", inactive: "無完成請求" };
export type Category = keyof typeof categories;
export function category(r: Row): Category {
  const profit = Math.round(value(r, "profit"));
  return !r.ok ? "inactive" : profit > 0 ? "gain" : profit < 0 ? "loss" : "flat";
}

export function profitGroups(rows: Row[]) {
  const groups: Record<Category, Row[]> = { gain: [], loss: [], flat: [], inactive: [] };
  for (const r of rows) groups[category(r)].push(r);
  groups.gain.sort((a, b) => value(b, "profit") - value(a, "profit"));
  groups.loss.sort((a, b) => value(a, "profit") - value(b, "profit"));
  return groups;
}

export function lowBase(previous: number, k: Field) {
  return ["ok", "requests", "users", "tokens"].includes(k) && previous > 0 && previous < 10;
}
export function countChange(a: number, b: number, k: Field) {
  if (a === b) return "持平";
  if (!b) return "新增";
  const diff = Math.abs(a - b);
  if (lowBase(b, k)) return (a > b ? "增加 " : "減少 ") + diff.toLocaleString("en-US") + (k === "users" ? " 人" : k === "tokens" ? " Token" : " 次");
  return (a > b ? "↑ " : "↓ ") + ((100 * diff) / b).toFixed(1) + "%";
}
