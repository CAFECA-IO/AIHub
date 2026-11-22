import { tier, type PriceTier } from "@aihub/billing";

export interface ModelInfo {
  /** 對外名稱：provider/model */
  id: string;
  provider: "anthropic";
  /** 上游實際的模型代號 */
  upstreamId: string;
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
  /** 上游原價（不加成）。多個級距時依提示長度選用。 */
  prices: readonly PriceTier[];
}

/**
 * 模型目錄與上游原價（美元／百萬 token）。
 * 來源：https://platform.claude.com/docs/en/about-claude/pricing（2026-11-22 核對）。
 * 上游調價時修改這裡並重新部署；已完成的請求以當時的價格入帳，不受影響。
 */
export const MODELS: readonly ModelInfo[] = [
  {
    id: "anthropic/claude-fable-5-2",
    provider: "anthropic",
    upstreamId: "claude-fable-5-2",
    name: "Claude Fable 5.2",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    prices: [tier({ input: "8", output: "40", cacheRead: "0.20", cacheWrite5m: "10", cacheWrite1h: "16" })],
  },
  {
    id: "anthropic/claude-opus-5-5",
    provider: "anthropic",
    upstreamId: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    prices: [tier({ input: "4", output: "20", cacheRead: "0.20", cacheWrite5m: "5", cacheWrite1h: "8" })],
  },
  {
    id: "anthropic/claude-sonnet-5-5",
    provider: "anthropic",
    upstreamId: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    prices: [tier({ input: "2", output: "10", cacheRead: "0.10", cacheWrite5m: "2.50", cacheWrite1h: "4" })],
  },
  {
    id: "anthropic/claude-haiku-5-5",
    provider: "anthropic",
    upstreamId: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    // 提示超過 100,000 token 的請求，整個請求改用較高單價
    prices: [
      tier({ input: "0.10", output: "0.50", cacheRead: "0.01", cacheWrite5m: "0.125", cacheWrite1h: "0.20" }),
      tier({ minPromptTokens: 100_001, input: "0.50", output: "2.50", cacheRead: "0.05", cacheWrite5m: "0.625", cacheWrite1h: "1" }),
    ],
  },
];

const BY_ID = new Map(MODELS.map((m) => [m.id, m]));

export const findModel = (id: string): ModelInfo | undefined => BY_ID.get(id);
