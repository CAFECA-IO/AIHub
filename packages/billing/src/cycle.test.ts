import { describe, expect, it } from "vitest";
import { DEFAULT_CYCLE_POLICY, cycleLimitMicro, spendableCostMicro, usageFeeMicro, withUsageFee } from "./cycle";

const usd = (n: number) => BigInt(n) * 1_000_000n;

describe("usage fee", () => {
  it("is 5% rounded down", () => {
    expect(usageFeeMicro(usd(20))).toBe(usd(1));
    expect(usageFeeMicro(19n)).toBe(0n);
    expect(usageFeeMicro(39n)).toBe(1n);
    expect(withUsageFee(usd(100))).toBe(usd(105));
  });
});

describe("cycleLimitMicro", () => {
  it("is the smaller of the tier limit and the collateral", () => {
    expect(cycleLimitMicro(1, usd(100))).toBe(usd(100));
    expect(cycleLimitMicro(1, usd(5000))).toBe(usd(100));
    expect(cycleLimitMicro(3, usd(500))).toBe(usd(500));
    expect(cycleLimitMicro(3, usd(5000))).toBe(usd(1000));
    expect(cycleLimitMicro(5, usd(50_000))).toBe(usd(10_000));
  });
  it("clamps out-of-range tiers", () => {
    expect(cycleLimitMicro(0, usd(5000))).toBe(usd(100));
    expect(cycleLimitMicro(99, usd(50_000))).toBe(usd(10_000));
  });
});

describe("spendableCostMicro", () => {
  it("is the largest cost whose cost plus fee fits", () => {
    for (const available of [0n, 1n, 20n, 21n, 104n, 105n, 106n, usd(100), 123_456_789n]) {
      const cost = spendableCostMicro(available);
      expect(withUsageFee(cost)).toBeLessThanOrEqual(available);
      expect(withUsageFee(cost + 1n)).toBeGreaterThan(available);
    }
    expect(spendableCostMicro(usd(105))).toBe(usd(100));
    expect(spendableCostMicro(-5n)).toBe(0n);
  });
});

describe("policy", () => {
  it("has five tiers starting at the minimum collateral", () => {
    expect(DEFAULT_CYCLE_POLICY.tierLimitsMicro.map((m) => Number(m / 1_000_000n))).toEqual([100, 300, 1000, 3000, 10000]);
    expect(DEFAULT_CYCLE_POLICY.tierLimitsMicro[0]).toBe(DEFAULT_CYCLE_POLICY.minCollateralMicro);
  });
});
