/**
 * Info: (20270102 - Luphia) 上游清單沒有提供的欄位，由這裡的內建值補上，並決定每個欄位採用哪個來源。
 * 優先順序：能力實測 > 上游 API > 內建值 > 預設值。管理者不能修改這些欄位，只能調整報價與開放。
 * 內建值隨程式版本更新；上游 API 或實測有值時一律以它們為準。
 */
import { DEFAULT_CAPABILITIES, capabilityOverrides, type ModelCapabilities } from "./capabilities";
import type { PriceRow, UpstreamModel } from "./upstream-models";

export type SpecSource = "upstream" | "probe" | "builtin" | "default";

interface KnownModel {
  match: string | RegExp;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<ModelCapabilities>;
  /** Info: (20270102 - Luphia) 長上下文加價的門檻（提示 token 數）；上游牌價有長上下文價格時用來建立第二個級距 */
  longContextFrom?: number;
}

/** Info: (20270102 - Luphia) 各家的預設能力（migration 0013 依官方文件與真實請求整理的值） */
const PROVIDER_DEFAULTS: Record<string, Partial<ModelCapabilities>> = {
  openai: { reasoning: true },
  google: { reasoning: true },
  xai: { reasoning: true },
  deepseek: { responseFormat: "json_object" },
  dashscope: { responseFormat: "json_object" },
};

const KNOWN: Record<string, KnownModel[]> = {
  anthropic: [
    // Info: (20261219 - Luphia) Claude 5.x 的 Opus／Sonnet／Fable 會自行思考，不接受強制呼叫工具（2026-12-12 以真實請求確認）
    { match: /^claude-(opus|sonnet|fable|mythos)-5/, capabilities: { toolChoice: "auto", reasoning: true } },
    { match: /^claude-haiku-5/, longContextFrom: 100_001 },
  ],
  openai: [{ match: /^gpt-6/, longContextFrom: 272_001 }],
  xai: [
    { match: /^grok-4\.7/, contextWindow: 500_000, longContextFrom: 200_000 },
    { match: /^grok-4\.3/, contextWindow: 1_000_000, longContextFrom: 200_000 },
    { match: /^grok/, longContextFrom: 200_000 },
  ],
  deepseek: [
    { match: /^deepseek-v4-pro/, name: "DeepSeek V4 Pro", contextWindow: 1_000_000, maxOutputTokens: 384_000 },
    { match: "deepseek-flash", name: "DeepSeek V4.1 Flash", contextWindow: 1_000_000, maxOutputTokens: 384_000 },
  ],
  dashscope: [{ match: /^(qwen4-max|qwen3\.8-max|qwen3\.8-flash)$/, contextWindow: 1_000_000 }],
  moonshot: [
    // Info: (20261219 - Luphia) Kimi K3 一律思考：只能 required，指定工具會被拒絕
    { match: /^kimi-k3/, contextWindow: 1_000_000, capabilities: { toolChoice: "required", reasoning: true } },
  ],
};

const BRAND: Record<string, string> = { gpt: "GPT", deepseek: "DeepSeek", qwen: "Qwen", kimi: "Kimi", grok: "Grok", gemini: "Gemini", claude: "Claude", moonshot: "Moonshot", gemma: "Gemma" };

/** Info: (20270102 - Luphia) 上游沒給顯示名稱時，由代號產生（gpt-6.2-astra → GPT-6.2 Astra） */
export function nameFromId(id: string): string {
  const parts = id.split("-").filter(Boolean);
  const out: string[] = [];
  for (const [i, part] of parts.entries()) {
    const lower = part.toLowerCase();
    const brand = Object.keys(BRAND).find((b) => lower === b || (lower.startsWith(b) && /^\d/.test(lower.slice(b.length))));
    if (brand) out.push(BRAND[brand] + part.slice(brand.length));
    else if (i > 0 && parts[i - 1]?.toLowerCase() === "gpt" && /^\d/.test(part)) out[out.length - 1] += `-${part}`;
    else out.push(part.charAt(0).toUpperCase() + part.slice(1));
  }
  return out.join(" ");
}

const known = (providerId: string, upstreamId: string): KnownModel | undefined =>
  (KNOWN[providerId] ?? []).find((k) => (typeof k.match === "string" ? k.match === upstreamId : k.match.test(upstreamId)));

export interface ProbeCapabilities {
  tools?: boolean;
  toolChoice?: ModelCapabilities["toolChoice"];
  responseFormat?: ModelCapabilities["responseFormat"];
}

export interface ResolvedSpec {
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  /** Info: (20270102 - Luphia) 只含與預設值不同的能力，與 models.capabilities 相同 */
  capabilities: Partial<ModelCapabilities>;
  sources: Record<string, SpecSource>;
  /** Info: (20270102 - Luphia) 上游牌價（預填報價用）；上游沒有公布時為 null */
  referencePrices: PriceRow[] | null;
}

/** Info: (20270102 - Luphia) 上游資訊 + 內建值 + 實測結果 → 模型的規格與能力 */
export function resolveSpec(providerId: string, up: UpstreamModel, probe?: ProbeCapabilities | null): ResolvedSpec {
  const k = known(providerId, up.upstreamId);
  const sources: Record<string, SpecSource> = {};
  const pick = <T>(field: string, upstream: T | undefined, builtin: T | undefined, fallback: T): T => {
    if (upstream !== undefined) return (sources[field] = "upstream"), upstream;
    if (builtin !== undefined) return (sources[field] = "builtin"), builtin;
    sources[field] = "default";
    return fallback;
  };
  const name = pick("name", up.name, k?.name, nameFromId(up.upstreamId));
  if (sources.name === "default") sources.name = "builtin";
  const contextWindow = pick<number | null>("contextWindow", up.contextWindow, k?.contextWindow, null);
  const maxOutputTokens = pick<number | null>("maxOutputTokens", up.maxOutputTokens, k?.maxOutputTokens, null);

  const caps: ModelCapabilities = { ...DEFAULT_CAPABILITIES };
  for (const key of Object.keys(caps) as (keyof ModelCapabilities)[]) sources[key] = "default";
  const apply = (partial: Partial<ModelCapabilities> | undefined, source: SpecSource) => {
    for (const [key, value] of Object.entries(partial ?? {})) {
      if (value === undefined) continue;
      (caps as unknown as Record<string, unknown>)[key] = value;
      sources[key] = source;
    }
  };
  apply(PROVIDER_DEFAULTS[providerId], "builtin");
  apply(k?.capabilities, "builtin");
  apply(
    {
      reasoning: up.reasoning,
      tools: up.tools === false ? false : undefined,
      responseFormat: up.structuredOutputs === true ? "json_schema" : undefined,
    },
    "upstream",
  );
  if (probe) apply({ tools: probe.tools, toolChoice: probe.toolChoice, responseFormat: probe.responseFormat }, "probe");
  if (!caps.tools) caps.parallelToolCalls = false;

  let referencePrices: PriceRow[] | null = null;
  if (up.prices?.length) {
    const rows = up.prices.flatMap((r) => (r.minPromptTokens >= 0 ? [r] : k?.longContextFrom ? [{ ...r, minPromptTokens: k.longContextFrom }] : []));
    const unique = rows.filter((r, i) => rows.findIndex((o) => o.minPromptTokens === r.minPromptTokens) === i);
    referencePrices = unique.some((r) => r.minPromptTokens === 0) ? unique.sort((a, b) => a.minPromptTokens - b.minPromptTokens) : null;
  }
  return { name: name.slice(0, 80), contextWindow, maxOutputTokens, capabilities: capabilityOverrides(caps), sources, referencePrices };
}
