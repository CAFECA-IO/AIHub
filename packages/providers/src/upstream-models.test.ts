import { describe, expect, it } from "vitest";
import { nameFromId, resolveSpec } from "./known-models";
import { UpstreamListError, isChatModelId, listUpstreamModels, usdString } from "./upstream-models";

type Handler = (url: URL, init: RequestInit) => unknown;
function fakeFetch(handler: Handler) {
  const calls: string[] = [];
  const send = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const out = handler(url, init ?? {});
    if (out instanceof Response) return out;
    return Response.json(out);
  }) as typeof fetch;
  return { send, calls };
}

describe("listUpstreamModels", () => {
  it("reads Anthropic names, limits, lifecycle and pages", async () => {
    const { send, calls } = fakeFetch((url) =>
      url.searchParams.get("after_id")
        ? { data: [{ id: "claude-old-4", display_name: "Claude Old 4", lifecycle: "retired", deprecated_at: "2026-01-01T00:00:00Z", retires_at: "2026-06-01T00:00:00Z" }], has_more: false }
        : {
            data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", max_input_tokens: 1_000_000, max_tokens: 128_000, lifecycle: "active", capabilities: { thinking: { supported: true }, structured_outputs: { supported: true } } }],
            has_more: true,
            last_id: "claude-opus-5-5",
          },
    );
    const r = await listUpstreamModels({ id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" }, "k", send);
    expect(calls[0]).toContain("lifecycle[]=retired");
    expect(r.models).toEqual([
      { upstreamId: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 1_000_000, maxOutputTokens: 128_000, lifecycle: "active", deprecatedAt: undefined, retiresAt: undefined, reasoning: true, structuredOutputs: true },
      { upstreamId: "claude-old-4", name: "Claude Old 4", contextWindow: undefined, maxOutputTokens: undefined, lifecycle: "retired", deprecatedAt: "2026-01-01T00:00:00.000Z", retiresAt: "2026-06-01T00:00:00.000Z", reasoning: undefined, structuredOutputs: undefined },
    ]);
  });

  it("falls back to the default Anthropic list when lifecycle is not accepted", async () => {
    const { send } = fakeFetch((url) => (url.searchParams.has("lifecycle[]") ? new Response("{}", { status: 400 }) : { data: [{ id: "claude-haiku-5-5" }] }));
    const r = await listUpstreamModels({ id: "anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com" }, "k", send);
    expect(r.models.map((m) => m.upstreamId)).toEqual(["claude-haiku-5-5"]);
  });

  it("uses the native Gemini list and keeps only generateContent models", async () => {
    const { send, calls } = fakeFetch(() => ({
      models: [
        { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, thinking: true, supportedGenerationMethods: ["generateContent"] },
        { name: "models/text-embedding-5", supportedGenerationMethods: ["embedContent"] },
      ],
    }));
    const r = await listUpstreamModels({ id: "google", kind: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" }, "k", send);
    expect(calls[0]).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\?/);
    expect(r.models).toEqual([{ upstreamId: "gemini-3.8-flash", name: "Gemini 3.8 Flash", contextWindow: 1_048_576, maxOutputTokens: 65_536, reasoning: true }]);
  });

  it("converts xAI prices from cents per 100 million tokens", async () => {
    const { send } = fakeFetch(() => ({
      data: [{ id: "grok-4.7", context_length: 500_000, prompt_text_token_price: 20_000, cached_prompt_text_token_price: 5_000, completion_text_token_price: 60_000, prompt_text_token_price_long_context: 40_000, completion_text_token_price_long_context: 120_000 }],
    }));
    const r = await listUpstreamModels({ id: "xai", kind: "openai", baseUrl: "https://api.x.ai/v1" }, "k", send);
    expect(r.models[0]!.prices).toEqual([
      { minPromptTokens: 0, input: "2", output: "6", cacheRead: "0.5", cacheWrite5m: "2", cacheWrite1h: "2" },
      { minPromptTokens: -1, input: "4", output: "12", cacheRead: "4", cacheWrite5m: "4", cacheWrite1h: "4" },
    ]);
    expect(resolveSpec("xai", r.models[0]!).referencePrices?.map((p) => p.minPromptTokens)).toEqual([0, 200_000]);
  });

  it("reads DashScope model info, features, offline time and tiered prices", async () => {
    const { send, calls } = fakeFetch(() => ({
      output: {
        total: 1,
        models: [
          {
            model: "qwen4-max",
            name: "Qwen4-Max",
            capabilities: ["TG", "Reasoning"],
            features: ["function-calling"],
            model_info: { context_window: 1_000_000, max_output_tokens: 65_536 },
            inference_offline_info: { offline_time: "2099-01-01 00:00:00" },
            prices: [
              { range_name: "Default", prices: [{ price_name: "Input", price: "1.5", price_unit: "per million tokens" }, { price_name: "Output", price: "4.5", price_unit: "per million tokens" }, { price_name: "Cached input", price: "0.15", price_unit: "per million tokens" }] },
              { range_name: "128k<Input<=1M", prices: [{ price_name: "Input", price: "3", price_unit: "per million tokens" }, { price_name: "Output", price: "9", price_unit: "per million tokens" }] },
            ],
          },
        ],
      },
    }));
    const r = await listUpstreamModels({ id: "dashscope", kind: "openai", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" }, "k", send);
    expect(calls[0]).toContain("https://dashscope-intl.aliyuncs.com/api/v1/models?providers=qwen");
    expect(r.models[0]).toMatchObject({ upstreamId: "qwen4-max", contextWindow: 1_000_000, maxOutputTokens: 65_536, lifecycle: "deprecated", reasoning: true, tools: true, structuredOutputs: false });
    expect(r.models[0]!.prices).toEqual([
      { minPromptTokens: 0, input: "1.5", output: "4.5", cacheRead: "0.15", cacheWrite5m: "1.5", cacheWrite1h: "1.5" },
      { minPromptTokens: 128_001, input: "3", output: "9", cacheRead: "3", cacheWrite5m: "3", cacheWrite1h: "3" },
    ]);
  });

  it("falls back to the compatible-mode id list when the native DashScope list fails", async () => {
    const { send } = fakeFetch((url) => (url.pathname.includes("/api/v1/models") ? new Response("no", { status: 403 }) : { data: [{ id: "qwen4-max" }, { id: "qwen-tts" }] }));
    const r = await listUpstreamModels({ id: "dashscope", kind: "openai", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" }, "k", send);
    expect(r.models).toEqual([{ upstreamId: "qwen4-max" }]);
  });

  it("keeps only chat models from id-only lists and reports HTTP errors", async () => {
    const { send } = fakeFetch(() => ({ data: [{ id: "gpt-6.2-astra" }, { id: "text-embedding-4-large" }, { id: "gpt-image-2" }, { id: "whisper-2" }, { id: "gpt-6.2-astra" }] }));
    const r = await listUpstreamModels({ id: "openai", kind: "openai", baseUrl: "https://api.openai.com/v1" }, "k", send);
    expect(r.models).toEqual([{ upstreamId: "gpt-6.2-astra" }]);
    const denied = fakeFetch(() => new Response("{}", { status: 401 }));
    await expect(listUpstreamModels({ id: "deepseek", kind: "openai", baseUrl: "https://api.deepseek.com" }, "k", denied.send)).rejects.toBeInstanceOf(UpstreamListError);
  });
});

describe("resolveSpec", () => {
  it("prefers probe, then upstream, then built-in values", () => {
    const s = resolveSpec("moonshot", { upstreamId: "kimi-k3.1-pro", contextWindow: 2_000_000, reasoning: true }, { tools: true, toolChoice: "any", responseFormat: "json_object" });
    expect(s.name).toBe("Kimi K3.1 Pro");
    expect(s.contextWindow).toBe(2_000_000);
    expect(s.capabilities).toEqual({ reasoning: true, responseFormat: "json_object" });
    expect(s.sources).toMatchObject({ name: "builtin", contextWindow: "upstream", maxOutputTokens: "default", toolChoice: "probe", reasoning: "upstream", responseFormat: "probe" });
  });

  it("uses provider defaults when nothing else is known", () => {
    const s = resolveSpec("deepseek", { upstreamId: "deepseek-v5" });
    expect(s).toMatchObject({ name: "DeepSeek V5", contextWindow: null, capabilities: { responseFormat: "json_object" }, referencePrices: null });
    expect(resolveSpec("anthropic", { upstreamId: "claude-opus-5-5" }).capabilities).toEqual({ toolChoice: "auto", reasoning: true });
    expect(resolveSpec("openai", { upstreamId: "gpt-7" }, { tools: false }).capabilities).toEqual({ tools: false, parallelToolCalls: false, reasoning: true });
  });

  it("names models from their ids", () => {
    expect(nameFromId("gpt-6.2-astra")).toBe("GPT-6.2 Astra");
    expect(nameFromId("qwen4-max")).toBe("Qwen4 Max");
    expect(nameFromId("grok-4.7")).toBe("Grok 4.7");
    expect(isChatModelId("gemini-3.8-flash-live")).toBe(false);
    expect(usdString(0.000125)).toBe("0.000125");
  });
});
