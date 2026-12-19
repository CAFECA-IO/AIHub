/** Info: (20261219 - Luphia) 記帳單位：micro-USD（1 USD = 1,000,000）。BOLT 在入金時由合約依牌價折算成 micro-USD。 */
export const MICRO_PER_USD = 1_000_000n;

export const usd = (dollars: number | bigint): bigint => BigInt(dollars) * MICRO_PER_USD;

export interface DepositPolicy {
  /** Info: (20261219 - Luphia) 儲值手續費，以萬分之一為單位（500 = 5%） */
  feeBps: bigint;
  /** Info: (20261219 - Luphia) 最低儲值金額（內扣手續費前），micro-USD */
  minDepositMicro: bigint;
}

export const DEFAULT_DEPOSIT_POLICY: DepositPolicy = {
  feeBps: 500n,
  minDepositMicro: usd(100),
};

export interface DepositQuote {
  /** Info: (20261219 - Luphia) 鏈上入金金額 */
  grossMicro: bigint;
  /** Info: (20261219 - Luphia) 手續費（無條件捨去至 micro-USD） */
  feeMicro: bigint;
  /** Info: (20261219 - Luphia) 入帳額度 = 入金 − 手續費 */
  creditMicro: bigint;
}

export class BelowMinimumDepositError extends Error {
  constructor(
    readonly grossMicro: bigint,
    readonly minDepositMicro: bigint,
  ) {
    super(`deposit ${grossMicro} is below minimum ${minDepositMicro}`);
    this.name = "BelowMinimumDepositError";
  }
}

/** Info: (20261219 - Luphia) 計算一筆入金的手續費與入帳額度。門檻以內扣前金額判斷。 */
export function quoteDeposit(grossMicro: bigint, policy: DepositPolicy = DEFAULT_DEPOSIT_POLICY): DepositQuote {
  if (policy.feeBps < 0n || policy.feeBps >= 10_000n) throw new RangeError("feeBps must be in [0, 10000)");
  if (grossMicro < policy.minDepositMicro) throw new BelowMinimumDepositError(grossMicro, policy.minDepositMicro);
  const feeMicro = (grossMicro * policy.feeBps) / 10_000n;
  return { grossMicro, feeMicro, creditMicro: grossMicro - feeMicro };
}
export * from "./cost";

/** Info: (20261219 - Luphia) 儲值手續費（無條件捨去至 micro-USD）；不檢查最低金額，用於鏈上已歸集的入金 */
export function depositFeeMicro(grossMicro: bigint, feeBps: bigint = DEFAULT_DEPOSIT_POLICY.feeBps): bigint {
  return (grossMicro * feeBps) / 10_000n;
}
