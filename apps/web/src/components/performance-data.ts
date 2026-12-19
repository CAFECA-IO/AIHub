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
  const spacing = 10 ** Math.max(0, Math.floor(Math.log10(highest / 4)));
  const max = 4 * Math.ceil(highest / (4 * spacing)) * spacing;
  const peak = a.reduce((best, r, i) => (value(r, metric) > value(a[best], metric) ? i : best), 0);

  return { peak, max };
}
export function rankRows(current: Row[], group: "model" | "provider", sort: Field) {
  return current
    .filter((r) => r.provider && (group === "model" ? r.model : !r.model))
    .sort((r, s) => value(s, sort) - value(r, sort) || s.requests - r.requests || (r.model ?? r.provider!).localeCompare(s.model ?? s.provider!));
}
