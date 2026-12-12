import { describe, expect, it } from "vitest";
import { tier } from "@aihub/billing";
import type { ModelInfo } from "./catalog";
import { estimateCompatUsage, fixCompatFinishReason, newCompatStreamState, parseCompatUsage, prepareCompatRequest, relayCompatEvent } from "./compat";
import { BadRequestError } from "./openai";

const model: ModelInfo = { id: "openai/gpt-test", provider: "openai", upstreamId: "gpt-test", name: "GPT Test", contextWindow: null, maxOutputTokens: 32_000, prices: [tier({ input: "2", output: "10", cacheRead: "0.10", cacheWrite5m: "2.50", cacheWrite1h: "5" })] };
const msg = [{ role: "user" as const, content: "hi" }];

describe("prepareCompatRequest", () => {
  it("換成上游模型代號，沒指定上限時補上預設值", () => {
    const r = prepareCompatRequest({ model: "openai/gpt-test", messages: msg, temperature: 0.2 }, model, "max_completion_tokens");
    expect(r.body).toMatchObject({ model: "gpt-test", max_completion_tokens: 16_000, temperature: 0.2 });
    expect(r.body.max_tokens).toBeUndefined();
    expect(r.maxTokensExplicit).toBe(false);
    expect(r.stream).toBe(false);
    expect(r.body.stream_options).toBeUndefined();
  });
  it("呼叫端寫 max_tokens 也改用供應商設定的欄位（OpenAI 新模型不接受 max_tokens），並以模型上限為界", () => {
    const r = prepareCompatRequest({ model: "x", messages: msg, max_tokens: 999_999 }, model, "max_completion_tokens");
    expect(r.body.max_completion_tokens).toBe(32_000);
    expect(r.body.max_tokens).toBeUndefined();
    expect(r.maxTokensExplicit).toBe(true);
    const k = prepareCompatRequest({ model: "x", messages: msg, max_completion_tokens: 100 }, model, "max_tokens");
    expect(k.body.max_tokens).toBe(100);
    expect(k.body.max_completion_tokens).toBeUndefined();
  });
  it("串流一律向上游要用量，並記住呼叫端有沒有要", () => {
    const a = prepareCompatRequest({ model: "x", messages: msg, stream: true }, model, "max_tokens");
    expect(a.body.stream_options).toEqual({ include_usage: true });
    expect(a.includeUsage).toBe(false);
    const b = prepareCompatRequest({ model: "x", messages: msg, stream: true, stream_options: { include_usage: true } }, model, "max_tokens");
    expect(b.includeUsage).toBe(true);
  });
  it("工具與結構化輸出原樣轉發", () => {
    const tools = [{ type: "function", function: { name: "f", parameters: {} } }];
    const r = prepareCompatRequest({ model: "x", messages: msg, tools, tool_choice: "auto", response_format: { type: "json_object" } }, model, "max_tokens");
    expect(r.body.tools).toEqual(tools);
    expect(r.body.response_format).toEqual({ type: "json_object" });
  });
  it("拒絕會另外計價的選項", () => {
    const bad = (extra: Record<string, unknown>) => () => prepareCompatRequest({ model: "x", messages: msg, ...extra }, model, "max_tokens");
    expect(bad({ service_tier: "priority" })).toThrow(BadRequestError);
    expect(bad({ web_search_options: {} })).toThrow(BadRequestError);
    expect(bad({ search_parameters: { mode: "on" } })).toThrow(BadRequestError);
    expect(bad({ enable_search: true })).toThrow(BadRequestError);
    expect(bad({ n: 2 })).toThrow(BadRequestError);
    expect(bad({ modalities: ["text", "audio"] })).toThrow(BadRequestError);
    expect(bad({ tools: [{ type: "web_search" }] })).toThrow(BadRequestError);
    expect(bad({ max_tokens: 0 })).toThrow(BadRequestError);
    expect(bad({ service_tier: "default" })).not.toThrow();
    expect(() => prepareCompatRequest({ model: "x", messages: [] }, model, "max_tokens")).toThrow(BadRequestError);
  });
  it("圖片以固定值估計，不看 base64 長度", () => {
    const big = "data:image/png;base64," + "A".repeat(2_000_000);
    const r = prepareCompatRequest({ model: "x", messages: [{ role: "user", content: [{ type: "text", text: "what" }, { type: "image_url", image_url: { url: big } }] }] }, model, "max_tokens");
    expect(r.estimatedInputTokens).toBeLessThan(6_000);
    expect(r.estimatedInputTokens).toBeGreaterThan(5_000);
  });
});

describe("parseCompatUsage", () => {
  it("OpenAI 格式：快取命中從輸入扣除", () => {
    expect(parseCompatUsage({ prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_tokens_details: { cached_tokens: 600 } })).toEqual({ inputTokens: 400, outputTokens: 200, cacheReadTokens: 600, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 });
  });
  it("DeepSeek 格式", () => {
    expect(parseCompatUsage({ prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_cache_hit_tokens: 900, prompt_cache_miss_tokens: 100 })).toMatchObject({ inputTokens: 100, cacheReadTokens: 900, outputTokens: 50 });
  });
  it("completion_tokens 不含思考 token 時，以 total_tokens 補上", () => {
    expect(parseCompatUsage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 420, completion_tokens_details: { reasoning_tokens: 300 } })).toMatchObject({ inputTokens: 100, outputTokens: 320 });
  });
  it("快取寫入有回報才計，且不超過提示長度", () => {
    expect(parseCompatUsage({ prompt_tokens: 1000, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 300, cache_write_tokens: 5000 } })).toMatchObject({ inputTokens: 0, cacheReadTokens: 300, cacheWrite5mTokens: 700 });
  });
  it("沒有用量", () => {
    expect(parseCompatUsage(null)).toBeNull();
    expect(parseCompatUsage({})).toBeNull();
  });
});

describe("relayCompatEvent", () => {
  const o = { model: "openai/gpt-test", includeUsage: false };
  it("換回對外模型名稱、累計輸出、拿掉呼叫端沒要的用量", () => {
    const s = newCompatStreamState();
    const out = relayCompatEvent(JSON.stringify({ id: "up-1", model: "gpt-test", choices: [{ index: 0, delta: { content: "héllo" } }], usage: null }), s, o)!;
    expect(JSON.parse(out)).toEqual({ id: "up-1", model: "openai/gpt-test", choices: [{ index: 0, delta: { content: "héllo" } }] });
    expect(s.upstreamId).toBe("up-1");
    expect(s.emittedBytes).toBe(6);
    expect(relayCompatEvent(JSON.stringify({ id: "up-1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }), s, o)).not.toBeNull();
    expect(s.finished).toBe(true);
    expect(relayCompatEvent(JSON.stringify({ id: "up-1", choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }), s, o)).toBeNull();
    expect(s.usage).toMatchObject({ inputTokens: 5, outputTokens: 2 });
    expect(relayCompatEvent("[DONE]", s, o)).toBeNull();
  });
  it("呼叫端要求用量時原樣保留", () => {
    const s = newCompatStreamState();
    const out = relayCompatEvent(JSON.stringify({ id: "a", model: "m", choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }), s, { ...o, includeUsage: true })!;
    expect(JSON.parse(out).usage.total_tokens).toBe(7);
  });
  it("串流中的錯誤與無法解析的資料不轉發", () => {
    const s = newCompatStreamState();
    expect(relayCompatEvent(JSON.stringify({ error: { type: "server_error", message: "boom sk-secret" } }), s, o)).toBeNull();
    expect(s.error?.type).toBe("server_error");
    expect(relayCompatEvent("not json", s, o)).toBeNull();
  });
  it("拿不到用量時估算", () => {
    const s = newCompatStreamState();
    relayCompatEvent(JSON.stringify({ choices: [{ delta: { content: "abcd", reasoning_content: "xy" } }] }), s, o);
    expect(estimateCompatUsage(s, 100)).toMatchObject({ inputTokens: 100, outputTokens: 3 });
  });
});

describe("結束原因修正", () => {
  it("串流有工具呼叫但結束原因是 stop（Gemini）時改成 tool_calls", () => {
    const state = newCompatStreamState();
    relayCompatEvent(JSON.stringify({ id: "x", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c", function: { name: "f", arguments: "{}" } }] } }] }), state, { model: "m", includeUsage: false });
    const out = JSON.parse(relayCompatEvent(JSON.stringify({ id: "x", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }), state, { model: "m", includeUsage: false })!);
    expect(out.choices[0].finish_reason).toBe("tool_calls");
    const plain = newCompatStreamState();
    const o2 = JSON.parse(relayCompatEvent(JSON.stringify({ id: "y", choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }] }), plain, { model: "m", includeUsage: false })!);
    expect(o2.choices[0].finish_reason).toBe("stop");
  });
  it("非串流同樣修正", () => {
    const body = { choices: [{ message: { tool_calls: [{ id: "c" }] }, finish_reason: "stop" }, { message: { content: "x" }, finish_reason: "stop" }] };
    fixCompatFinishReason(body);
    expect(body.choices.map((c) => c.finish_reason)).toEqual(["tool_calls", "stop"]);
  });
});
