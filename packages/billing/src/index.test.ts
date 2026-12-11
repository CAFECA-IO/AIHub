import { describe, expect, it } from "vitest";
import { BelowMinimumDepositError, quoteDeposit, usd } from "./index";

describe("quoteDeposit", () => {
  it("轉入 100 USD 內扣 5%，入帳 95 USD", () => {
    expect(quoteDeposit(usd(100))).toEqual({ grossMicro: usd(100), feeMicro: usd(5), creditMicro: usd(95) });
  });

  it("手續費無條件捨去，入帳加手續費等於入金", () => {
    const q = quoteDeposit(123_456_789n);
    expect(q.feeMicro).toBe(6_172_839n);
    expect(q.creditMicro + q.feeMicro).toBe(123_456_789n);
  });

  it("低於 100 USD（內扣前）拒絕", () => {
    expect(() => quoteDeposit(usd(100) - 1n)).toThrow(BelowMinimumDepositError);
  });

  it("拒絕不合理的費率", () => {
    expect(() => quoteDeposit(usd(100), { feeBps: 10_000n, minDepositMicro: 0n })).toThrow(RangeError);
  });
});
