import type { PerformanceRow } from "@aihub/db";
import { it, expect } from "vitest";
import { chartScale, rankRows, value } from "./performance-data";

const a: PerformanceRow = {
  current: true,
  provider: "alpha",
  model: "alpha/a",
  bucket: null,
  requests: 130,
  ok: 120,
  users: 6,
  failed: 10,
  input: 1000,
  output: 300,
  p95: 10,
  cost: 500,
  points: 20,
  fee: 30,
  plan: 10,
  fx: 5,
  internal: 0,
};
const b = { ...a, model: "alpha/b", ok: 100, fee: 90 };
it("人氣以完成次數排名，獲利依扣除補貼、換匯與內部成本後的貢獻排名", () => {
  const provider = { ...a, model: null, ok: 220 };
  const rows = [a, b, provider, { ...provider, provider: null, bucket: 0 }];
  expect(rankRows(rows, "model", "ok")).toEqual([a, b]);
  expect(rankRows(rows, "model", "profit")).toEqual([b, a]);
  expect(rankRows(rows, "provider", "ok")).toEqual([provider]);
  expect(value({ ...a, internal: 30 }, "profit")).toBe(-15);
});
it("比較刻度包含前期高點，選取日期只看本期，缺值保留日期位置", () => {
  const { peak, max } = chartScale([undefined, b, a], [{ ...a, ok: 770 }, undefined, undefined], "ok");
  expect(peak).toBe(2);
  expect(max).toBeGreaterThanOrEqual(770);
  expect(chartScale([undefined], [undefined], "requests").max).toBeGreaterThan(0);
});
