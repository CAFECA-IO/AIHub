import { describe, expect, it } from "vitest";
import { ZERO_USAGE, computeCostMicro, selectTier, tier, usdToMicro } from "./cost";

const sonnet = [tier({ input: "2", output: "10", cacheRead: "0.10", cacheWrite5m: "2.50", cacheWrite1h: "4" })];
const haiku = [
  tier({ input: "0.10", output: "0.50", cacheRead: "0.01", cacheWrite5m: "0.125", cacheWrite1h: "0.20" }),
  tier({ minPromptTokens: 100_001, input: "0.50", output: "2.50", cacheRead: "0.05", cacheWrite5m: "0.625", cacheWrite1h: "1" }),
];

describe("usdToMicro", () => {
  it("字串換算不經浮點數", () => {
    expect(usdToMicro("2.50")).toBe(2_500_000n);
    expect(usdToMicro("0.125")).toBe(125_000n);
    expect(usdToMicro("-3")).toBe(-3_000_000n);
    expect(() => usdToMicro("1.2345678")).toThrow(RangeError);
  });
});

describe("computeCostMicro", () => {
  it("輸入與輸出依各自單價計算", () => {
    // Info: (20261219 - Luphia) 1,000 × $2/M + 500 × $10/M = $0.002 + $0.005
    expect(computeCostMicro(sonnet, { ...ZERO_USAGE, inputTokens: 1000, outputTokens: 500 })).toBe(7_000n);
  });

  it("快取讀寫各有單價", () => {
    const u = { inputTokens: 100, outputTokens: 0, cacheReadTokens: 10_000, cacheWrite5mTokens: 2_000, cacheWrite1hTokens: 1_000 };
    // Info: (20261219 - Luphia) 100×2 + 10,000×0.10 + 2,000×2.50 + 1,000×4 = 200 + 1,000 + 5,000 + 4,000 pico-USD ×1e6
    expect(computeCostMicro(sonnet, u)).toBe(10_200n);
  });

  it("不足 1 micro-USD 無條件進位，零用量為零", () => {
    expect(computeCostMicro(haiku, { ...ZERO_USAGE, inputTokens: 1 })).toBe(1n);
    expect(computeCostMicro(haiku, ZERO_USAGE)).toBe(0n);
  });

  it("Haiku 的提示超過 100,000 token 時整個請求改用較高單價", () => {
    const at = { ...ZERO_USAGE, inputTokens: 100_000, outputTokens: 1000 };
    const over = { ...ZERO_USAGE, inputTokens: 100_001, outputTokens: 1000 };
    expect(computeCostMicro(haiku, at)).toBe(10_000n + 500n);
    expect(computeCostMicro(haiku, over)).toBe(50_001n + 2_500n);
  });

  it("提示長度包含快取讀寫的 token", () => {
    const u = { ...ZERO_USAGE, inputTokens: 1, cacheReadTokens: 100_000 };
    expect(selectTier(haiku, 100_001).minPromptTokens).toBe(100_001);
    // Info: (20261219 - Luphia) 1×0.50 + 100,000×0.05 = 5,000.5 → 進位
    expect(computeCostMicro(haiku, u)).toBe(5_001n);
  });
});
