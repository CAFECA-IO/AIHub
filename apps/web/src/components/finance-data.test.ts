import { expect, it } from "vitest";
import { initialPlan, overview, simulate, quadrant, type ModelResult, type FinanceData } from "./finance-data";

const model: ModelResult = {
  model: "test/one",
  provider: "test",
  current: true,
  available: true,
  bucket: null,
  requests: 5,
  settled: 4,
  ok: 4,
  users: 3,
  exclusive: 1,
  paid: 3,
  failed: 0,
  input: 0,
  output: 0,
  p95: null,
  cost: 4000000,
  fee: 600000,
  plan: 0,
  fx: 20000,
  points: 500000,
  internal: 0,
};
const data: FinanceData = {
  models: [model],
  day: 15,
  days: 30,
  price: 20,
  feeRate: 5,
  fxRate: 0.5,
  depositsBase: false,
  initial: true,
  row: {
    month: "2026-11",
    deposits: 1,
    grossMicro: 110000000n,
    feeMicro: 5500000n,
    upstreamMicro: 5000000n,
    chargedMicro: 5000000n,
    diffMicro: 0n,
    fxMicro: 25000n,
    hwMicro: 120000000n,
    marginPct: null,
    marginMicro: -115025000n,
    afterInternalMicro: -116025000n,
    planCashMicro: 0n,
    planPointsMicro: 0n,
    pointsMicro: 500000n,
    internalMicro: 1000000n,
  },
};
it("試算初始值與扣除內部成本後的財報一致，預估只外推變動項目", () => {
  const base = simulate(data, initialPlan(data));
  expect(base.result).toBe(-116.025);
  expect(overview(data).result).toBeCloseTo(base.result);
  expect(overview(data).subscriptions).toBe(6);
  expect(overview(data, true).result).toBeCloseTo(-112.05);
});
it("指定模型只對現金用量加價，補貼與換匯隨需求變動，原資料不變", () => {
  const p = { ...initialPlan(data), model: model.model, markup: 10, demand: -20, extra: 6, fee: 8 };
  const result = simulate(data, p);
  expect(result.markup).toBeCloseTo(0.28);
  expect(result.subsidy).toBeCloseTo(0.4);
  expect(result.fx).toBeCloseTo(0.021);
  expect(result.result).toBeCloseTo(7.659);
  expect(simulate({ ...data, depositsBase: true }, p).fx).toBe(0.025);
  expect(data.row.planCashMicro).toBe(0n);
});
it("固定成本與月費為零或換匯費吃掉手續費時不顯示無限值", () => {
  const d = { ...data, price: 0, depositsBase: true, fxRate: 5, row: { ...data.row, hwMicro: 0n } };
  expect(overview(d)).toMatchObject({ deposits: null, subscriptions: null, coverage: null });
});
it("矩陣依現金帳號及正負貢獻分類，分開無完成與兩平", () => {
  expect(quadrant(model)).toBe(0);
  expect(quadrant({ ...model, paid: 2 })).toBe(1);
  expect(quadrant({ ...model, fee: 0 })).toBe(2);
  expect(quadrant({ ...model, fee: 0, paid: 1 })).toBe(3);
  expect(quadrant({ ...model, fee: 520000 })).toBe(4);
  expect(quadrant({ ...model, ok: 0 })).toBe(5);
});

it("正式頁低用量範例可用六筆現金訂閱覆蓋缺口，不重複扣除使用者上游成本", () => {
  const sample = {
    ...data,
    row: {
      ...data.row,
      upstreamMicro: 4920000n,
      chargedMicro: 4920000n,
      fxMicro: 24600n,
      internalMicro: 0n,
      pointsMicro: 0n,
      marginMicro: -114524600n,
      afterInternalMicro: -114524600n,
    },
  };
  expect(overview(sample)).toMatchObject({ deposits: 2290.5, subscriptions: 6 });
  expect(simulate(sample, { ...initialPlan(sample), extra: 6 }).result).toBe(5.4754);
  expect(simulate(sample, { ...initialPlan(sample), markup: 10 }).markup).toBeCloseTo(0.492);
  expect(simulate(sample, { ...initialPlan(sample), model: "unknown", markup: 10 }).markup).toBe(0);
});
