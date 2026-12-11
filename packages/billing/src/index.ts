/** 記帳單位：micro-USD（1 USD = 1,000,000）。Solana 上的 USDC 是 6 位小數，鏈上最小單位 1:1 對應。 */
export const MICRO_PER_USD = 1_000_000n;

export const usd = (dollars: number | bigint): bigint => BigInt(dollars) * MICRO_PER_USD;

export * from "./cost";
export * from "./cycle";
