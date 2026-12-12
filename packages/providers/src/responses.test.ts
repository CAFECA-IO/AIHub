import { tier } from "@aihub/billing";
import { describe, expect, it } from "vitest";
import { DEFAULT_CAPABILITIES } from "./capabilities";
import type { ModelInfo } from "./catalog";
import { toolCallIdFor } from "./interop";
import { BadRequestError, type ChatCompletionChunk, type ChatMessage } from "./openai";
import { fromResponsesResult, newResponsesStreamState, prepareResponsesRequest, responsesToChatChunks, wantsResponsesApi } from "./responses";

const gpt: ModelInfo = {
  id: "openai/gpt-6.2-sol",
  provider: "openai",
  upstreamId: "gpt-6.2-sol",
  name: "GPT-6.2 Sol",
  contextWindow: null,
  maxOutputTokens: 64_000,
  prices: [tier({ input: "2", output: "10", cacheRead: "0.1", cacheWrite5m: "2", cacheWrite1h: "2" })],
  capabilities: { ...DEFAULT_CAPABILITIES, reasoning: true },
};
const TOOLS = [{ type: "function", function: { name: "get_time", description: "time", parameters: { type: "object", properties: { tz: { type: "string" } } } } }];
const prep = (over: Record<string, unknown>) => prepareResponsesRequest({ model: "x", messages: [{ role: "user", content: "hi" }], tools: TOOLS, ...over }, gpt, 100);

describe("wantsResponsesApi", () => {
  it("只有 OpenAI 的模型且帶工具時改走 Responses API", () => {
    expect(wantsResponsesApi({ model: "x", messages: [], tools: TOOLS }, gpt)).toBe(true);
    expect(wantsResponsesApi({ model: "x", messages: [], functions: [TOOLS[0]!.function] }, gpt)).toBe(true);
    expect(wantsResponsesApi({ model: "x", messages: [], tools: [] }, gpt)).toBe(false);
    expect(wantsResponsesApi({ model: "x", messages: [], tools: TOOLS }, { ...gpt, provider: "xai" })).toBe(false);
  });
});

describe("prepareResponsesRequest", () => {
  it("無狀態、取回加密思考；工具攤平且明確設定 strict；輸出上限改名並以模型上限為界", () => {
    const r = prep({ max_tokens: 999_999, tool_choice: { type: "function", function: { name: "get_time" } }, parallel_tool_calls: false, reasoning_effort: "low", stop: ["x"] });
    expect(r.body).toEqual({
      model: "gpt-6.2-sol",
      input: [{ role: "user", content: "hi" }],
      store: false,
      include: ["reasoning.encrypted_content"],
      tools: [{ type: "function", name: "get_time", description: "time", parameters: TOOLS[0]!.function.parameters, strict: false }],
      tool_choice: { type: "function", name: "get_time" },
      parallel_tool_calls: false,
      reasoning: { effort: "low" },
      max_output_tokens: 64_000,
    });
    expect(r).toMatchObject({ maxTokensParam: "max_output_tokens", maxTokens: 64_000, maxTokensExplicit: true, stream: false });
  });

  it("strict 工具轉成 OpenAI 的 strict schema", () => {
    const r = prep({ tools: [{ type: "function", function: { name: "f", strict: true, parameters: { type: "object", properties: { a: { type: "string" } } } } }] });
    expect((r.body.tools as any)[0]).toMatchObject({ strict: true, parameters: { additionalProperties: false, required: ["a"], properties: { a: { type: ["string", "null"] } } } });
  });

  it("對話歷史：圖片、工具呼叫與結果、帶回的加密思考；別家的 ID 換掉、別家的欄位不送", () => {
    const longId = `call_${"x".repeat(50)}`;
    const messages: ChatMessage[] = [
      { role: "system", content: "rules" },
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "https://img.test/a.png" } }] },
      {
        role: "assistant",
        content: "checking",
        reasoning_content: "kimi thoughts",
        reasoning_details: [
          { type: "reasoning.summary", summary: "plan", id: "rs_1", format: "openai-responses-v1", index: 0 },
          { type: "reasoning.encrypted", data: "ENC", id: "rs_1", format: "openai-responses-v1", index: 0 },
          { type: "reasoning.text", text: "claude", signature: "S", format: "anthropic-claude-v1" },
        ],
        tool_calls: [
          { id: longId, type: "function", function: { name: "get_time", arguments: '{"tz":"UTC"}' }, extra_content: { google: { thought_signature: "G" } } },
          { id: "functions.get_time:1", type: "function", function: { name: "get_time", arguments: "" } },
        ],
      },
      { role: "tool", tool_call_id: longId, content: "10:00" },
      { role: "tool", tool_call_id: "functions.get_time:1", content: [{ type: "text", text: "11:00" }] },
    ];
    const r = prepareResponsesRequest({ model: "x", tools: TOOLS, messages }, gpt, 100);
    const id = toolCallIdFor("compat", longId);
    expect(r.body.input).toEqual([
      { role: "system", content: "rules" },
      { role: "user", content: [{ type: "input_text", text: "look" }, { type: "input_image", image_url: "https://img.test/a.png" }] },
      { type: "reasoning", id: "rs_1", encrypted_content: "ENC", summary: [{ type: "summary_text", text: "plan" }] },
      { role: "assistant", content: "checking" },
      { type: "function_call", call_id: id, name: "get_time", arguments: '{"tz":"UTC"}' },
      { type: "function_call", call_id: "functions.get_time:1", name: "get_time", arguments: "{}" },
      { type: "function_call_output", call_id: id, output: "10:00" },
      { type: "function_call_output", call_id: "functions.get_time:1", output: "11:00" },
    ]);
  });

  it("response_format 轉成 text.format", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    expect(prep({ response_format: { type: "json_schema", json_schema: { name: "s", schema } } }).body.text).toEqual({ format: { type: "json_schema", name: "s", schema, strict: false } });
    expect((prep({ response_format: { type: "json_schema", json_schema: { name: "s", strict: true, schema } } }).body.text as any).format.schema.additionalProperties).toBe(false);
    expect(prep({ response_format: { type: "json_object" } }).body.text).toEqual({ format: { type: "json_object" } });
  });

  it("舊版 functions 一樣可用；錯誤的訊息回 400", () => {
    const r = prepareResponsesRequest({ model: "x", functions: [TOOLS[0]!.function], function_call: { name: "get_time" }, messages: [{ role: "user", content: "x" }] }, gpt, 1);
    expect(r.body.tool_choice).toEqual({ type: "function", name: "get_time" });
    expect(() => prep({ messages: [{ role: "tool", content: "x" }] })).toThrow(BadRequestError);
  });
});

describe("回應轉換", () => {
  it("非串流：文字、工具呼叫、思考內容、用量；輸出被截斷時為 length", () => {
    const done = fromResponsesResult(
      {
        id: "resp_1",
        status: "completed",
        output: [
          { type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: "plan" }], encrypted_content: "ENC" },
          { type: "message", content: [{ type: "output_text", text: "ok" }] },
        ],
        usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 4 } },
      },
      "openai/gpt-6.2-sol",
      "c",
      1,
    )!;
    expect(done.completion.choices[0]).toEqual({
      index: 0,
      message: {
        role: "assistant",
        content: "ok",
        refusal: null,
        reasoning: "plan",
        reasoning_details: [
          { type: "reasoning.summary", summary: "plan", id: "rs_1", format: "openai-responses-v1", index: 0 },
          { type: "reasoning.encrypted", data: "ENC", id: "rs_1", format: "openai-responses-v1", index: 0 },
        ],
      },
      finish_reason: "stop",
      logprobs: null,
    });
    expect(done.usage).toMatchObject({ inputTokens: 6, cacheReadTokens: 4, outputTokens: 5 });
    expect(fromResponsesResult({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [], usage: { input_tokens: 1, output_tokens: 1 } }, "m", "c", 1)!.completion.choices[0].finish_reason).toBe("length");
    expect(fromResponsesResult({ output: [] }, "m", "c", 1)).toBeNull();
  });

  it("回應的思考內容帶回下一輪可還原", () => {
    const done = fromResponsesResult(
      { status: "completed", output: [{ type: "reasoning", id: "rs_9", summary: [], encrypted_content: "E9" }, { type: "function_call", call_id: "call_9", name: "get_time", arguments: "{}" }], usage: { input_tokens: 1, output_tokens: 1 } },
      "m",
      "c",
      1,
    )!;
    const msg = done.completion.choices[0].message as unknown as ChatMessage;
    const r = prepareResponsesRequest({ model: "x", tools: TOOLS, messages: [{ role: "user", content: "x" }, msg, { role: "tool", tool_call_id: "call_9", content: "1" }] }, gpt, 1);
    expect((r.body.input as unknown[]).slice(1)).toEqual([
      { type: "reasoning", id: "rs_9", encrypted_content: "E9", summary: [] },
      { type: "function_call", call_id: "call_9", name: "get_time", arguments: "{}" },
      { type: "function_call_output", call_id: "call_9", output: "1" },
    ]);
  });

  it("串流：上游失敗時記下錯誤", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.created", response: { id: "r" } })}\n\ndata: ${JSON.stringify({ type: "response.failed", response: { error: { code: "server_error", message: "boom" } } })}\n\n`));
        c.close();
      },
    });
    const { sseData } = await import("./anthropic");
    const state = newResponsesStreamState();
    const chunks: ChatCompletionChunk[] = [];
    for await (const ch of responsesToChatChunks(sseData(body), state, { id: "c", created: 1, model: "m", includeUsage: false })) chunks.push(ch);
    expect(state).toMatchObject({ finished: false, upstreamId: "r", error: { type: "server_error", message: "boom" } });
    expect(chunks).toHaveLength(1);
  });
});
