import { tier, type PriceTier } from "@aihub/billing";
import { DEFAULT_CAPABILITIES, type ModelCapabilities } from "./capabilities";

export interface ModelInfo {
  /** Info: (20261219 - Luphia) 對外名稱：provider/model */
  id: string;
  /** Info: (20261219 - Luphia) 供應商 id：anthropic、openai、google、xai、deepseek、dashscope、moonshot */
  provider: string;
  /** Info: (20261219 - Luphia) 上游實際的模型代號 */
  upstreamId: string;
  name: string;
  /** Info: (20261219 - Luphia) 上游沒公布或尚未填寫時為 null */
  contextWindow: number | null;
  maxOutputTokens: number | null;
  /** Info: (20261219 - Luphia) 上游原價（不加成）。多個級距時依提示長度選用。 */
  prices: readonly PriceTier[];
  /** Info: (20261219 - Luphia) 工具呼叫、結構化輸出等能力；省略時為預設值（DEFAULT_CAPABILITIES） */
  capabilities?: ModelCapabilities;
  /** Info: (20270102 - Luphia) 上游已排定退役（仍可呼叫）時的預定日期，ISO 8601；未排定時省略 */
  retiresAt?: string;
  /** Info: (20270102 - Luphia) 上游宣告棄用的時間，ISO 8601 */
  deprecatedAt?: string;
}

// Info: (20270101 - Luphia) 舊節點沒有宣告能力時，不能套用一般供應商的樂觀預設。
const UNREPORTED: ModelCapabilities = Object.freeze({ tools: false, toolChoice: "auto", parallelToolCalls: false, responseFormat: "none", reasoning: false });
export const capsOf = (m: ModelInfo): ModelCapabilities => m.capabilities ?? (m.provider === "locutus" ? UNREPORTED : DEFAULT_CAPABILITIES);

/** Info: (20261219 - Luphia) Claude 5.x 的 Opus／Sonnet／Fable 會自行思考，不接受強制呼叫工具（2026-12-12 以真實請求確認） */
const CLAUDE_THINKING: ModelCapabilities = { ...DEFAULT_CAPABILITIES, toolChoice: "auto", reasoning: true };

/**
 * Info: (20261219 - Luphia) 測試用的固定目錄。執行時的模型目錄在資料庫（models 資料表，後臺「供應商與模型」管理），
 * 這份清單只供單元測試使用，不代表線上的模型與價格。
 */
export const MODELS: readonly ModelInfo[] = [
  {
    id: "anthropic/claude-fable-5-2",
    provider: "anthropic",
    upstreamId: "claude-fable-5-2",
    capabilities: CLAUDE_THINKING,
    name: "Claude Fable 5.2",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    prices: [tier({ input: "8", output: "40", cacheRead: "0.20", cacheWrite5m: "10", cacheWrite1h: "16" })],
  },
  {
    id: "anthropic/claude-opus-5-5",
    provider: "anthropic",
    upstreamId: "claude-opus-5-5",
    capabilities: CLAUDE_THINKING,
    name: "Claude Opus 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    prices: [tier({ input: "4", output: "20", cacheRead: "0.20", cacheWrite5m: "5", cacheWrite1h: "8" })],
  },
  {
    id: "anthropic/claude-sonnet-5-5",
    provider: "anthropic",
    upstreamId: "claude-sonnet-5-5",
    capabilities: CLAUDE_THINKING,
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
    // Info: (20261219 - Luphia) 提示超過 100,000 token 的請求，整個請求改用較高單價
    prices: [
      tier({ input: "0.10", output: "0.50", cacheRead: "0.01", cacheWrite5m: "0.125", cacheWrite1h: "0.20" }),
      tier({ minPromptTokens: 100_001, input: "0.50", output: "2.50", cacheRead: "0.05", cacheWrite5m: "0.625", cacheWrite1h: "1" }),
    ],
  },
];

const BY_ID = new Map(MODELS.map((m) => [m.id, m]));

export const findModel = (id: string): ModelInfo | undefined => BY_ID.get(id);

/** Info: (20261219 - Luphia) 資料庫的價格列（美元字串）→ 計費用的級距；格式不對時丟出 RangeError */
export function toPriceTiers(rows: readonly { minPromptTokens: number; input: string; output: string; cacheRead: string; cacheWrite5m: string; cacheWrite1h: string }[]): PriceTier[] {
  const tiers = rows.map((r) => {
    if (!Number.isInteger(r.minPromptTokens) || r.minPromptTokens < 0) throw new RangeError("minPromptTokens must be a non-negative integer");
    return tier(r);
  });
  if (!tiers.some((t) => t.minPromptTokens === 0)) throw new RangeError("price tiers must include a base tier with minPromptTokens = 0");
  if (new Set(tiers.map((t) => t.minPromptTokens)).size !== tiers.length) throw new RangeError("duplicate minPromptTokens");
  if (tiers.some((t) => [t.input, t.output, t.cacheRead, t.cacheWrite5m, t.cacheWrite1h].some((v) => v < 0n))) throw new RangeError("prices must not be negative");
  return tiers.sort((a, b) => a.minPromptTokens - b.minPromptTokens);
}
