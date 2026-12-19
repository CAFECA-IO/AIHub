import { daysAgoStart, monthStart } from "./cluster";
const one = (sp: Search, key: string) => (typeof sp[key] === "string" ? sp[key] : "");

export type Search = Record<string, string | string[] | undefined>;
export const periods = { "7d": "近 7 個完整日", "30d": "近 30 個完整日", today: "今天至今", month: "本月至今", custom: "自訂日期" };
const day = 86400000;
export const dateKey = (d: Date) => new Date(+d + 8 * 3600000).toISOString().slice(0, 10);

export function reportPeriod(sp: Search, now = new Date()) {
  const today = daysAgoStart(0, now);
  let range = Object.hasOwn(periods, one(sp, "range")) ? one(sp, "range") : "7d";
  const parse = (value: string) => new Date(value + "T00:00:00+08:00");
  let since = daysAgoStart(7, now),
    until = today;
  let issue = "";
  if (range === "custom") {
    const a = parse(one(sp, "from")),
      b = parse(one(sp, "to"));
    if (
      !Number.isFinite(+a) ||
      !Number.isFinite(+b) ||
      dateKey(a) !== one(sp, "from") ||
      dateKey(b) !== one(sp, "to") ||
      a > b ||
      b > today ||
      +b - +a >= 366 * day
    ) {
      issue = "日期須依序排列、不可晚於今天，且最多 366 天。暫時顯示近 7 個完整日。";
      range = "7d";
    } else {
      since = a;
      until = b.getTime() === +today ? now : new Date(+b + day);
    }
  }
  if (range === "30d") since = daysAgoStart(30, now);
  if (range === "today" || range === "month") {
    since = range === "today" ? today : monthStart(now);
    until = now;
  }
  const days = Math.max(1, Math.ceil((+until - +since) / day));
  const previous = new Date(+since - days * day),
    previousEnd = new Date(+until - days * day);
  const stepHours = days === 1 ? 1 : days > 90 ? 7 * 24 : 24;
  const query = new URLSearchParams({ range });
  if (range === "custom") {
    query.set("from", one(sp, "from"));
    query.set("to", one(sp, "to"));
  }
  const label = (a: Date, b: Date) => dateKey(a) + " – " + dateKey(new Date(Math.max(+a, +b - 1)));
  return {
    range,
    issue,
    query,
    since,
    until,
    previous,
    previousEnd,
    stepHours,
    label: label(since, until) + "  ／  前期 " + label(previous, previousEnd) + (until === now ? "（兩期皆截至相同時刻）" : ""),
    count: Math.max(1, Math.ceil((+until - +since) / (stepHours * 3600000))),
  };
}
