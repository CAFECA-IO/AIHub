/**
 * 保證金加每 30 日結算的規則。這裡只有純計算，不碰資料庫。
 *
 * 名詞：
 * - 保證金：使用者存入的 USDC。不會被用量消耗，只在逾期未繳時扣抵。
 * - 應付金額：已發生的用量加手續費，減去已繳的金額。
 * - 本期上限：等級上限與保證金取較小者。應付金額不可超過它，所以保證金永遠足以抵付。
 */
const MICRO = 1_000_000n;

export interface CyclePolicy {
  /** 每期天數 */
  cycleDays: number;
  /** 用量手續費，以萬分之一為單位（500 = 5%） */
  usageFeeBps: bigint;
  /** 最低保證金，micro-USD；低於這個金額不能呼叫模型 */
  minCollateralMicro: bigint;
  /** 各等級的每期上限，micro-USD；等級從 1 起算 */
  tierLimitsMicro: readonly bigint[];
  /** 出帳後幾天內繳清算準時（等級提高一級） */
  onTimeDays: number;
  /** 出帳後幾天仍未繳清就從保證金扣抵並降一級 */
  overdueDays: number;
}

export const DEFAULT_CYCLE_POLICY: CyclePolicy = {
  cycleDays: 30,
  usageFeeBps: 500n,
  minCollateralMicro: 100n * MICRO,
  tierLimitsMicro: [100n, 300n, 1_000n, 3_000n, 10_000n].map((d) => d * MICRO),
  onTimeDays: 7,
  overdueDays: 14,
};

export const MAX_TIER = (p: CyclePolicy = DEFAULT_CYCLE_POLICY): number => p.tierLimitsMicro.length;

/** 一筆用量的手續費（無條件捨去至 micro-USD） */
export function usageFeeMicro(costMicro: bigint, p: CyclePolicy = DEFAULT_CYCLE_POLICY): bigint {
  return (costMicro * p.usageFeeBps) / 10_000n;
}

/** 用量加手續費 */
export function withUsageFee(costMicro: bigint, p: CyclePolicy = DEFAULT_CYCLE_POLICY): bigint {
  return costMicro + usageFeeMicro(costMicro, p);
}

/** 本期上限：等級上限與保證金取較小者 */
export function cycleLimitMicro(tier: number, collateralMicro: bigint, p: CyclePolicy = DEFAULT_CYCLE_POLICY): bigint {
  const t = Math.min(Math.max(tier, 1), p.tierLimitsMicro.length);
  const tierLimit = p.tierLimitsMicro[t - 1]!;
  return collateralMicro < tierLimit ? collateralMicro : tierLimit;
}

/** 剩餘額度（含手續費）最多能負擔多少上游原價的用量 */
export function spendableCostMicro(availableMicro: bigint, p: CyclePolicy = DEFAULT_CYCLE_POLICY): bigint {
  if (availableMicro <= 0n) return 0n;
  let cost = (availableMicro * 10_000n) / (10_000n + p.usageFeeBps);
  // 捨去誤差可能讓結果少 1；往上補到剛好負擔得起
  while (withUsageFee(cost + 1n, p) <= availableMicro) cost += 1n;
  return cost;
}

export const addDays = (d: Date, days: number): Date => new Date(d.getTime() + days * 86_400_000);
