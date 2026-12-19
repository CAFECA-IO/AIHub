/** Info: (20261219 - Luphia) 一次呼叫的 token 用量（上游回報） */
export interface Usage {
  /** Info: (20261219 - Luphia) 未命中快取的輸入 token */
  inputTokens: number;
  /** Info: (20261219 - Luphia) 輸出 token（含思考 token） */
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };

/** Info: (20261219 - Luphia) 提示長度：所有輸入 token，含快取讀寫。價格級距以它判斷。 */
export const promptTokens = (u: Usage): number => u.inputTokens + u.cacheReadTokens + u.cacheWrite5mTokens + u.cacheWrite1hTokens;

/** Info: (20261219 - Luphia) 一個價格級距；單位是「每百萬 token 的 micro-USD」，等同「每個 token 的 pico-USD」 */
export interface PriceTier {
  /** Info: (20261219 - Luphia) 提示長度達到這個 token 數才適用（含）。基本級距為 0。 */
  minPromptTokens: number;
  input: bigint;
  output: bigint;
  cacheRead: bigint;
  cacheWrite5m: bigint;
  cacheWrite1h: bigint;
}

/** Info: (20261219 - Luphia) 依提示長度選出適用的級距：門檻不超過提示長度者之中門檻最高的一個 */
export function selectTier(tiers: readonly PriceTier[], prompt: number): PriceTier {
  let best: PriceTier | undefined;
  for (const t of tiers) {
    if (t.minPromptTokens <= prompt && (!best || t.minPromptTokens > best.minPromptTokens)) best = t;
  }
  if (!best) throw new RangeError("price tiers must include a base tier with minPromptTokens = 0");
  return best;
}

/** Info: (20261219 - Luphia) 成本（micro-USD），不足 1 micro-USD 無條件進位 */
export function computeCostMicro(tiers: readonly PriceTier[], u: Usage): bigint {
  const t = selectTier(tiers, promptTokens(u));
  const pico =
    BigInt(u.inputTokens) * t.input +
    BigInt(u.outputTokens) * t.output +
    BigInt(u.cacheReadTokens) * t.cacheRead +
    BigInt(u.cacheWrite5mTokens) * t.cacheWrite5m +
    BigInt(u.cacheWrite1hTokens) * t.cacheWrite1h;
  return (pico + 999_999n) / 1_000_000n;
}

/** Info: (20261219 - Luphia) 以美元報價建立級距（每百萬 token 的美元價，最多 6 位小數） */
export function tier(p: { minPromptTokens?: number; input: string; output: string; cacheRead: string; cacheWrite5m: string; cacheWrite1h: string }): PriceTier {
  return {
    minPromptTokens: p.minPromptTokens ?? 0,
    input: usdToMicro(p.input),
    output: usdToMicro(p.output),
    cacheRead: usdToMicro(p.cacheRead),
    cacheWrite5m: usdToMicro(p.cacheWrite5m),
    cacheWrite1h: usdToMicro(p.cacheWrite1h),
  };
}

/** Info: (20261219 - Luphia) "2.50" → 2_500_000n；避免浮點誤差 */
export function usdToMicro(usd: string): bigint {
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(usd);
  if (!m) throw new RangeError(`invalid USD amount: ${usd}`);
  const micro = BigInt(m[2]!) * 1_000_000n + BigInt((m[3] ?? "").padEnd(6, "0"));
  return m[1] ? -micro : micro;
}
