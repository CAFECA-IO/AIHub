import { it, expect } from "vitest";
import { reportPeriod, dateKey } from "./performance";
const time = new Date("2026-12-18T17:23:00Z");
it("台北時區以完整七日與前七日比較，三十日不截斷", () => {
  const p = reportPeriod({}, time);
  expect([p.previous, p.previousEnd, p.since, p.until].map(dateKey)).toEqual(["2026-12-05", "2026-12-12", "2026-12-12", "2026-12-19"]);
  expect(reportPeriod({ range: "30d" }, time).count).toBe(30);
});
it("今天及本月均比較相同經過時間", () => {
  for (const range of ["today", "month"]) {
    const p = reportPeriod({ range }, time);
    expect(+p.until - +p.since).toBe(+p.previousEnd - +p.previous);
    expect(p.previousEnd.getUTCHours()).toBe(time.getUTCHours());
  }
  expect(reportPeriod({ range: "today" }, time).count).toBe(2);
});
it("日期驗證與跨年自訂區間", () => {
  const p = reportPeriod({ range: "custom", from: "2025-12-31", to: "2026-01-02" }, time);
  expect(p.count).toBe(3);
  expect(dateKey(p.until)).toBe("2026-01-03");
  expect(reportPeriod({ range: "custom", from: "2026-02-30", to: "2026-04-02" }, time).issue).toBeTruthy();
});
