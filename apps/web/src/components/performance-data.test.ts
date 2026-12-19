import type { PerformanceRow } from "@aihub/db";
import { it, expect } from "vitest";
import { chartScale, countChange, profitGroups, rankRows, value } from "./performance-data";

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

it("低基期用絕對增減量，零基期不計百分比", () => {
  expect(countChange(1012, 2, "requests")).toBe("增加 1,010 次");
  expect(countChange(0, 9, "users")).toBe("減少 9 人");
  expect(countChange(1, 0, "ok")).toBe("新增");
  expect(countChange(0, 0, "requests")).toBe("持平");
  expect(countChange(11, 10, "requests")).toBe("↑ 10.0%");
});
it("未完成、零貢獻與虧損不列入正貢獻，虧損從最大金額列起", () => {
  const failed = { ...a, ok: 0, requests: 8, fee: 15 },
    flat = { ...a, fee: 15 },
    loss = { ...a, internal: 20 },
    worst = { ...a, internal: 300 };
  expect(profitGroups([failed, loss, worst, flat])).toEqual({ gain: [], loss: [worst, loss], flat: [flat], inactive: [failed] });
  expect(profitGroups([a, b, failed]).gain).toEqual([b, a]);
});
it("463 次尖峰以 500 為上界，小數量不重複刻度", () => {
  expect(chartScale([{ ...a, requests: 463 }], [], "requests").ticks).toEqual([500, 400, 300, 200, 100, 0]);
  expect(chartScale([], [{ ...a, requests: 2 }], "requests").ticks).toEqual([2, 1, 0]);
  expect(chartScale([{ ...a, failed: 130 }], [], "error").max).toBe(100);
});
