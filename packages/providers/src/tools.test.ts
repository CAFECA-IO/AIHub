/**
 * Info: (20261219 - Luphia) 工具呼叫、結構化輸出與跨供應商互通。
 * 重點情境：同一段對話輪流交給 Kimi K3、Gemini 4、Claude Fable，每一輪的歷史都要被目標上游接受。
 */
import { tier } from "@aihub/billing";
import { describe, expect, it } from "vitest";
import { fromAnthropicMessage, newStreamState, sseData, toAnthropicRequest, toChatChunks } from "./anthropic";
import { DEFAULT_CAPABILITIES, capabilityOverrides, supportedParameters, toCapabilities } from "./capabilities";
import { findModel, type ModelInfo } from "./catalog";
import { prepareCompatRequest } from "./compat";
import { GEMINI_SKIP_SIGNATURE, anthropicToolName, inlineSchemaRefs, normalizeCompatMessages, strictObjectSchema, toolCallIdFor } from "./interop";
import { prepareNativeRequest } from "./native";
import { BadRequestError, type ChatCompletionChunk, type ChatCompletionRequest, type ChatMessage } from "./openai";

const fable = findModel("anthropic/claude-fable-5-2")!;
const haiku = findModel("anthropic/claude-haiku-5-5")!;
const price = [tier({ input: "1", output: "2", cacheRead: "0.1", cacheWrite5m: "1", cacheWrite1h: "1" })];
const compat = (provider: string, id: string, caps: Partial<typeof DEFAULT_CAPABILITIES> = {}): ModelInfo => ({
  id: `${provider}/${id}`,
  provider,
  upstreamId: id,
  name: id,
  contextWindow: null,
  maxOutputTokens: null,
  prices: price,
  capabilities: { ...DEFAULT_CAPABILITIES, ...caps },
});
const kimi = compat("moonshot", "kimi-k3.1-pro", { toolChoice: "required", reasoning: true });
const gemini = compat("google", "gemini-4-argon", { reasoning: true });
const gpt = compat("openai", "gpt-6.2-sol");
const deepseek = compat("deepseek", "deepseek-v4-pro", { responseFormat: "json_object" });

const TOOLS = [
  { type: "function", function: { name: "get_time", description: "現在時間", parameters: { type: "object", properties: { tz: { type: "string" } }, required: ["tz"] } } },
  { type: "function", function: { name: "files.read", parameters: { type: "object", properties: { path: { type: "string" } } } } },
];
const ask = (over: Partial<ChatCompletionRequest> = {}): ChatCompletionRequest => ({ model: "x", messages: [{ role: "user", content: "台北幾點？" }], tools: TOOLS, ...over });
const param = (f: () => unknown) => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof BadRequestError ? e.param : `unexpected ${e}`;
  }
};

describe("Anthropic：工具定義與工具選擇", () => {
  it("轉成 Anthropic 的 tools；不合格式的名稱換掉，回應時換回原名", () => {
    const t = toAnthropicRequest(ask(), fable);
    expect(t.body.tools).toEqual([
      { name: "get_time", description: "現在時間", input_schema: TOOLS[0]!.function.parameters },
      { name: anthropicToolName("files.read"), input_schema: TOOLS[1]!.function.parameters },
    ]);
    expect(t.body.tools![1]!.name).toMatch(/^files_read_[0-9a-f]{8}$/);
    expect(t.toolNames.get(t.body.tools![1]!.name)).toBe("files.read");
    expect(t.body.tool_choice).toBeUndefined();
  });

  it("Fable 不能強制呼叫工具：required 與指定工具都降級為 auto", () => {
    expect(toAnthropicRequest(ask({ tool_choice: "required" }), fable).body.tool_choice).toEqual({ type: "auto" });
    expect(toAnthropicRequest(ask({ tool_choice: { type: "function", function: { name: "get_time" } } }), fable).body.tool_choice).toEqual({ type: "auto" });
  });

  it("Haiku 可以強制：required → any，指定工具 → tool；parallel_tool_calls: false → disable_parallel_tool_use", () => {
    expect(toAnthropicRequest(ask({ tool_choice: "required" }), haiku).body.tool_choice).toEqual({ type: "any" });
    expect(toAnthropicRequest(ask({ tool_choice: { type: "function", function: { name: "files.read" } }, parallel_tool_calls: false }), haiku).body.tool_choice).toEqual({
      type: "tool",
      name: anthropicToolName("files.read"),
      disable_parallel_tool_use: true,
    });
    expect(toAnthropicRequest(ask({ parallel_tool_calls: false }), fable).body.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(toAnthropicRequest(ask({ tool_choice: "none" }), fable).body.tool_choice).toEqual({ type: "none" });
  });

  it("strict 工具補上 additionalProperties: false", () => {
    const t = toAnthropicRequest(ask({ tools: [{ type: "function", function: { name: "f", strict: true, parameters: { type: "object", properties: { a: { type: "object", properties: {} } } } } }] }), fable);
    expect(t.body.tools![0]).toMatchObject({ strict: true, input_schema: { additionalProperties: false, properties: { a: { additionalProperties: false } } } });
  });

  it("錯誤的工具設定回 400 並指出欄位", () => {
    expect(param(() => toAnthropicRequest(ask({ tool_choice: { type: "function", function: { name: "nope" } } }), haiku))).toBe("tool_choice");
    expect(param(() => toAnthropicRequest(ask({ tools: [{ type: "function", function: {} }] }), fable))).toBe("tools[0].function.name");
    expect(param(() => toAnthropicRequest(ask({ tools: [TOOLS[0], TOOLS[0]] }), fable))).toBe("tools");
    expect(param(() => toAnthropicRequest(ask(), { ...fable, capabilities: { ...DEFAULT_CAPABILITIES, tools: false } }))).toBe("tools");
  });

  it("舊版 functions／function_call 一樣可用", () => {
    const t = toAnthropicRequest(
      {
        model: "x",
        functions: [TOOLS[0]!.function],
        function_call: { name: "get_time" },
        messages: [
          { role: "user", content: "幾點？" },
          { role: "assistant", content: null, function_call: { name: "get_time", arguments: '{"tz":"Asia/Taipei"}' } },
          { role: "function", name: "get_time", content: "10:00" },
        ],
      },
      haiku,
    );
    expect(t.body.tool_choice).toEqual({ type: "tool", name: "get_time" });
    expect(t.body.messages[1]!.content).toEqual([{ type: "tool_use", id: "call_fn_0", name: "get_time", input: { tz: "Asia/Taipei" } }]);
    expect(t.body.messages[2]!.content).toEqual([{ type: "tool_result", tool_use_id: "call_fn_0", content: "10:00" }]);
  });
});

describe("Anthropic：工具呼叫的對話歷史", () => {
  const history: ChatMessage[] = [
    { role: "system", content: "簡短回答" },
    { role: "user", content: "台北和東京幾點？" },
    {
      role: "assistant",
      content: "我查一下。",
      tool_calls: [
        { id: "functions.get_time:0", type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Taipei"}' } },
        { id: "functions.get_time:1", type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Tokyo"}' } },
      ],
    },
    { role: "tool", tool_call_id: "functions.get_time:0", content: "10:00" },
    { role: "tool", tool_call_id: "functions.get_time:1", content: [{ type: "text", text: "11:00" }] },
    { role: "user", content: "謝謝" },
  ];

  it("平行呼叫的結果合併成一則 user 訊息，工具結果排在最前面；別家的 ID 兩邊換成同一個", () => {
    const t = toAnthropicRequest({ model: "x", tools: TOOLS, messages: history }, fable);
    const [u, a, r] = t.body.messages;
    expect(u).toEqual({ role: "user", content: [{ type: "text", text: "台北和東京幾點？" }] });
    const id0 = toolCallIdFor("anthropic", "functions.get_time:0");
    const id1 = toolCallIdFor("anthropic", "functions.get_time:1");
    expect(id0).toMatch(/^call_[0-9a-f]{24}$/);
    expect(id0).not.toBe(id1);
    expect(a!.content).toEqual([
      { type: "text", text: "我查一下。" },
      { type: "tool_use", id: id0, name: "get_time", input: { tz: "Asia/Taipei" } },
      { type: "tool_use", id: id1, name: "get_time", input: { tz: "Asia/Tokyo" } },
    ]);
    expect(r!.content).toEqual([
      { type: "tool_result", tool_use_id: id0, content: "10:00" },
      { type: "tool_result", tool_use_id: id1, content: "11:00" },
      { type: "text", text: "謝謝" },
    ]);
    expect(t.body.system).toBe("簡短回答");
  });

  it("工具結果出現在 user 文字之後也會被排到前面", () => {
    const t = toAnthropicRequest(
      {
        model: "x",
        tools: TOOLS,
        messages: [
          { role: "user", content: "幾點？" },
          { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_time", arguments: "{}" } }] },
          { role: "user", content: "順便說一聲" },
          { role: "tool", tool_call_id: "c1", content: "10:00" },
        ],
      },
      fable,
    );
    expect(t.body.messages[2]!.content.map((b) => b.type)).toEqual(["tool_result", "text"]);
  });

  it("帶回的 reasoning_details 還原成 thinking 區塊；別家格式與沒有簽章的不還原", () => {
    const t = toAnthropicRequest(
      {
        model: "x",
        tools: TOOLS,
        messages: [
          { role: "user", content: "幾點？" },
          {
            role: "assistant",
            content: null,
            reasoning_content: "Kimi 的思考",
            reasoning_details: [
              { type: "reasoning.text", text: "想一下", signature: "sig1", format: "anthropic-claude-v1", index: 0 },
              { type: "reasoning.encrypted", data: "REDACTED", format: "anthropic-claude-v1", index: 1 },
              { type: "reasoning.text", text: "沒有簽章", format: "anthropic-claude-v1" },
              { type: "reasoning.encrypted", data: "gem", format: "google-gemini-v1", id: "c1" },
            ],
            tool_calls: [{ id: "c1", type: "function", function: { name: "get_time", arguments: "{}" } }],
          },
          { role: "tool", tool_call_id: "c1", content: "10:00" },
        ],
      },
      fable,
    );
    expect(t.body.messages[1]!.content).toEqual([
      { type: "thinking", thinking: "想一下", signature: "sig1" },
      { type: "redacted_thinking", data: "REDACTED" },
      { type: "tool_use", id: "c1", name: "get_time", input: {} },
    ]);
  });

  it("工具參數不是合法 JSON 時回 400", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "x" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_time", arguments: "{oops" } }] },
    ];
    expect(param(() => toAnthropicRequest({ model: "x", tools: TOOLS, messages }, fable))).toBe("messages[1].tool_calls[0].function.arguments");
  });
});

describe("Anthropic：結構化輸出", () => {
  it("json_schema 轉成 output_config.format，每個 object 補上 additionalProperties: false", () => {
    const schema = { type: "object", properties: { city: { type: "string" }, geo: { type: "object", properties: { lat: { type: "number" } } } }, required: ["city"] };
    const t = toAnthropicRequest(ask({ tools: undefined, response_format: { type: "json_schema", json_schema: { name: "city", schema } } }), fable);
    expect(t.body.output_config).toEqual({
      format: { type: "json_schema", schema: { ...schema, additionalProperties: false, properties: { city: { type: "string" }, geo: { type: "object", properties: { lat: { type: "number" } }, additionalProperties: false } } } },
    });
    expect(t.body.system).toBeUndefined();
  });

  it("additionalProperties 不是 false 的 schema 無法轉換，回 400", () => {
    const schema = { type: "object", properties: {}, additionalProperties: true };
    expect(param(() => toAnthropicRequest(ask({ response_format: { type: "json_schema", json_schema: { name: "x", schema } } }), fable))).toBe("response_format.json_schema.schema");
  });

  it("json_object 沒有原生對應：改在 system 訊息說明", () => {
    const t = toAnthropicRequest(ask({ response_format: { type: "json_object" }, messages: [{ role: "system", content: "你是助理" }, { role: "user", content: "x" }] }), fable);
    expect(t.body.output_config).toBeUndefined();
    expect(t.body.system).toMatch(/^你是助理\n\nRespond with a single valid JSON object/);
  });
});

describe("Anthropic：回應", () => {
  it("tool_use → tool_calls（名稱換回原名）；思考內容放在 reasoning 與 reasoning_details", () => {
    const safe = anthropicToolName("files.read");
    const done = fromAnthropicMessage(
      {
        id: "msg_1",
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "要讀檔", signature: "sig" },
          { type: "tool_use", id: "toolu_1", name: safe, input: { path: "/a" } },
          { type: "tool_use", id: "toolu_2", name: "get_time", input: {} },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      "anthropic/claude-fable-5-2",
      "chatcmpl-1",
      1,
      new Map([[safe, "files.read"]]),
    );
    const c = done.completion.choices[0];
    expect(c.finish_reason).toBe("tool_calls");
    expect(c.message).toEqual({
      role: "assistant",
      content: null,
      refusal: null,
      reasoning: "要讀檔",
      reasoning_details: [{ type: "reasoning.text", text: "要讀檔", signature: "sig", format: "anthropic-claude-v1", index: 0 }],
      tool_calls: [
        { id: "toolu_1", type: "function", function: { name: "files.read", arguments: '{"path":"/a"}' } },
        { id: "toolu_2", type: "function", function: { name: "get_time", arguments: "{}" } },
      ],
    });
  });

  it("回應原樣帶回下一輪，能還原成同樣的 Anthropic 內容", () => {
    const done = fromAnthropicMessage(
      { stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "toolu_9", name: "get_time", input: { tz: "UTC" } }] },
      fable.id,
      "c",
      1,
    );
    const t = toAnthropicRequest({ model: "x", tools: TOOLS, messages: [{ role: "user", content: "x" }, done.completion.choices[0].message as unknown as ChatMessage, { role: "tool", tool_call_id: "toolu_9", content: "0:00" }] }, fable);
    expect(t.body.messages[1]!.content).toEqual([
      { type: "thinking", thinking: "", signature: "s" },
      { type: "tool_use", id: "toolu_9", name: "get_time", input: { tz: "UTC" } },
    ]);
  });

  const ev = (o: unknown) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;
  async function stream(events: unknown[], toolNames = new Map<string, string>()) {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(events.map(ev).join("")));
        c.close();
      },
    });
    const state = newStreamState();
    const chunks: ChatCompletionChunk[] = [];
    for await (const ch of toChatChunks(sseData(body), state, { id: "c", created: 1, model: fable.id, includeUsage: false, toolNames })) chunks.push(ch);
    return { state, deltas: chunks.map((c) => c.choices[0]!.delta), finish: chunks.at(-1)!.choices[0]!.finish_reason };
  }

  it("串流：工具呼叫依 index 分段送出；沒有參數的工具補上 {}；思考文字與簽章分開送", async () => {
    const safe = anthropicToolName("files.read");
    const { deltas, finish, state } = await stream(
      [
        { type: "message_start", message: { id: "m", usage: { input_tokens: 5 } } },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "想" } },
        { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "S" } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_a", name: safe, input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"/a"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_b", name: "get_time", input: {} } },
        { type: "content_block_stop", index: 2 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } },
        { type: "message_stop" },
      ],
      new Map([[safe, "files.read"]]),
    );
    expect(deltas.slice(1, -1)).toEqual([
      { reasoning: "想", reasoning_details: [{ type: "reasoning.text", text: "想", format: "anthropic-claude-v1", index: 0 }] },
      { reasoning_details: [{ type: "reasoning.text", signature: "S", format: "anthropic-claude-v1", index: 0 }] },
      { tool_calls: [{ index: 0, id: "toolu_a", type: "function", function: { name: "files.read", arguments: "" } }] },
      { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] },
      { tool_calls: [{ index: 0, function: { arguments: '"/a"}' } }] },
      { tool_calls: [{ index: 1, id: "toolu_b", type: "function", function: { name: "get_time", arguments: "" } }] },
      { tool_calls: [{ index: 1, function: { arguments: "{}" } }] },
    ]);
    expect(finish).toBe("tool_calls");
    expect(state.complete).toBe(true);
    expect(state.emittedBytes).toBeGreaterThan(10);
  });
});

describe("OpenAI 相容上游：依模型能力調整", () => {
  it("Kimi K3 不能指定工具：改成 required", () => {
    const r = prepareCompatRequest(ask({ tool_choice: { type: "function", function: { name: "get_time" } } }), kimi, "max_tokens");
    expect(r.body.tool_choice).toBe("required");
  });

  it("沒有 tools 時拿掉 tool_choice 與 parallel_tool_calls（OpenAI 會回 400）", () => {
    const r = prepareCompatRequest({ model: "x", messages: [{ role: "user", content: "x" }], tools: [], tool_choice: "auto", parallel_tool_calls: true }, gpt, "max_completion_tokens");
    expect(r.body).not.toHaveProperty("tools");
    expect(r.body).not.toHaveProperty("tool_choice");
    expect(r.body).not.toHaveProperty("parallel_tool_calls");
  });

  it("不支援工具的模型帶 tools 回 400", () => {
    expect(param(() => prepareCompatRequest(ask(), compat("x", "y", { tools: false }), "max_tokens"))).toBe("tools");
  });

  it("DeepSeek 只支援 json_object：json_schema 降級並把 schema 寫進 system 訊息", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    const r = prepareCompatRequest({ model: "x", messages: [{ role: "system", content: "規則" }, { role: "user", content: "x" }], response_format: { type: "json_schema", json_schema: { name: "a", schema } } }, deepseek, "max_tokens");
    expect(r.body.response_format).toEqual({ type: "json_object" });
    const msgs = r.body.messages as ChatMessage[];
    expect(msgs.map((m) => m.role)).toEqual(["system", "system", "user"]);
    expect(msgs[1]!.content).toContain(JSON.stringify(schema));
  });

  it("Gemini：展開 schema 裡的 $ref", () => {
    const parameters = { type: "object", $defs: { Tz: { type: "string", enum: ["UTC"] } }, properties: { tz: { $ref: "#/$defs/Tz" } } };
    const r = prepareCompatRequest(ask({ tools: [{ type: "function", function: { name: "t", parameters } }] }), gemini, "max_completion_tokens");
    expect((r.body.tools as { function: { parameters: unknown } }[])[0]!.function.parameters).toEqual({ type: "object", properties: { tz: { type: "string", enum: ["UTC"] } } });
    expect(param(() => inlineSchemaRefs({ $defs: { A: { $ref: "#/$defs/A" } }, $ref: "#/$defs/A" }, "s"))).toBe("s");
  });

  it("OpenRouter 的 reasoning.effort 改成 reasoning_effort，其他 OpenRouter 專屬欄位拿掉", () => {
    const r = prepareCompatRequest({ model: "x", messages: [{ role: "user", content: "x" }], reasoning: { effort: "low" }, provider: { order: ["a"] }, transforms: [] }, kimi, "max_tokens");
    expect(r.body.reasoning_effort).toBe("low");
    expect(r.body).not.toHaveProperty("reasoning");
    expect(r.body).not.toHaveProperty("provider");
    expect(r.body).not.toHaveProperty("transforms");
  });

  it("舊版 functions 轉成 tools", () => {
    const r = prepareCompatRequest(
      {
        model: "x",
        functions: [TOOLS[0]!.function],
        function_call: "auto",
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: null, function_call: { name: "get_time", arguments: "{}" } },
          { role: "function", name: "get_time", content: "1" },
        ],
      },
      gpt,
      "max_completion_tokens",
    );
    expect(r.body.tools).toEqual([{ type: "function", function: TOOLS[0]!.function }]);
    expect(r.body.tool_choice).toBe("auto");
    expect(r.body).not.toHaveProperty("functions");
    const msgs = r.body.messages as ChatMessage[];
    expect(msgs[1]).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "call_fn_0", type: "function", function: { name: "get_time", arguments: "{}" } }] });
    expect(msgs[2]).toEqual({ role: "tool", tool_call_id: "call_fn_0", content: "1" });
  });
});

describe("混用 Kimi K3 → Gemini 4 → Claude Fable → Kimi K3", () => {
  const user: ChatMessage = { role: "user", content: "台北幾點？順便查東京。" };
  // Info: (20261219 - Luphia) 第 1 輪：Kimi 回的工具呼叫（Kimi 的 ID 格式、reasoning_content）
  const fromKimi: ChatMessage = {
    role: "assistant",
    content: "",
    reasoning_content: "先查台北",
    tool_calls: [{ id: "functions.get_time:0", type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Taipei"}' } }],
  };
  const kimiResult: ChatMessage = { role: "tool", tool_call_id: "functions.get_time:0", content: "10:00" };
  // Info: (20261219 - Luphia) 第 2 輪：Gemini 回的工具呼叫（思考簽章在 extra_content）
  const fromGemini: ChatMessage = {
    role: "assistant",
    content: null,
    tool_calls: [{ id: "gem-call-1", type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Tokyo"}' }, extra_content: { google: { thought_signature: "GEMSIG" } } }],
  };
  const geminiResult: ChatMessage = { role: "tool", tool_call_id: "gem-call-1", content: "11:00" };

  it("交給 Gemini：Kimi 的工具呼叫補上略過簽章，reasoning_content 拿掉", () => {
    const msgs = normalizeCompatMessages([user, fromKimi, kimiResult], "google");
    expect(msgs[1]).toEqual({
      role: "assistant",
      content: "",
      tool_calls: [{ id: "functions.get_time:0", type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Taipei"}' }, extra_content: { google: { thought_signature: GEMINI_SKIP_SIGNATURE } } }],
    });
    expect(msgs[2]).toEqual(kimiResult);
  });

  it("交給 Gemini：Gemini 自己的簽章原樣保留", () => {
    const msgs = normalizeCompatMessages([user, fromKimi, kimiResult, fromGemini, geminiResult], "google");
    expect(msgs[3]).toEqual(fromGemini);
  });

  it("交給 Fable：兩家的 ID 都轉成合格格式且互相對得上，Gemini 簽章與 Kimi 思考不送", () => {
    const t = toAnthropicRequest({ model: "x", tools: TOOLS, messages: [user, fromKimi, kimiResult, fromGemini, geminiResult] }, fable);
    const kimiId = toolCallIdFor("anthropic", "functions.get_time:0");
    expect(t.body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "台北幾點？順便查東京。" }] },
      { role: "assistant", content: [{ type: "tool_use", id: kimiId, name: "get_time", input: { tz: "Asia/Taipei" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: kimiId, content: "10:00" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "gem-call-1", name: "get_time", input: { tz: "Asia/Tokyo" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "gem-call-1", content: "11:00" }] },
    ]);
  });

  it("回到 Kimi：Fable 的思考文字補成 reasoning_content；別家格式欄位拿掉", () => {
    const fromFable = fromAnthropicMessage(
      { stop_reason: "end_turn", content: [{ type: "thinking", thinking: "整理答案", signature: "S" }, { type: "text", text: "台北 10 點，東京 11 點。" }] },
      fable.id,
      "c",
      1,
    ).completion.choices[0].message as unknown as ChatMessage;
    const fromFableTool = { ...fromFable, tool_calls: [{ id: "toolu_x", type: "function", function: { name: "get_time", arguments: "{}" } }] };
    const msgs = normalizeCompatMessages([user, fromKimi, kimiResult, fromGemini, geminiResult, fromFableTool], "moonshot");
    expect(msgs[1]).toEqual(fromKimi); // Info: (20261219 - Luphia) Kimi 自己的訊息不變
    expect(msgs[3]).toEqual({ role: "assistant", content: null, reasoning_content: "", tool_calls: [{ id: "gem-call-1", type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Tokyo"}' } }] });
    expect(msgs[5]).toMatchObject({ role: "assistant", content: "台北 10 點，東京 11 點。", reasoning_content: "整理答案" });
    expect(msgs[5]).not.toHaveProperty("reasoning");
    expect(msgs[5]).not.toHaveProperty("reasoning_details");
  });

  it("交給 OpenAI：超過 40 字元或含空白的 ID 換掉，工具結果一起換；別家欄位全部拿掉", () => {
    const longId = `call_${"x".repeat(60)}`;
    const msgs = normalizeCompatMessages(
      [user, { ...fromGemini, tool_calls: [{ ...(fromGemini.tool_calls as object[])[0], id: longId }], reasoning_content: "r" }, { role: "tool", tool_call_id: longId, content: "1" }],
      "openai",
    );
    const id = toolCallIdFor("compat", longId);
    expect(id).not.toBe(longId);
    expect(msgs[1]).toEqual({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "get_time", arguments: '{"tz":"Asia/Tokyo"}' } }] });
    expect(msgs[2]).toEqual({ role: "tool", tool_call_id: id, content: "1" });
  });
});

describe("Anthropic 原生介面", () => {
  it("別家的工具呼叫 ID 換成合格格式，tool_use 與 tool_result 對得上", () => {
    const r = prepareNativeRequest(
      {
        model: "claude-fable-5-2",
        max_tokens: 100,
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: [{ type: "tool_use", id: "functions.f:0", name: "f", input: {} }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "functions.f:0", content: "1" }] },
        ],
      },
      fable,
    );
    const id = toolCallIdFor("anthropic", "functions.f:0");
    const msgs = r.body.messages as { content: { id?: string; tool_use_id?: string }[] }[];
    expect(msgs[1]!.content[0]!.id).toBe(id);
    expect(msgs[2]!.content[0]!.tool_use_id).toBe(id);
  });
});

describe("模型能力", () => {
  it("只存與預設值不同的欄位，讀回時合併預設值；不認得的值忽略", () => {
    const c = toCapabilities({ toolChoice: "auto", reasoning: true, responseFormat: "xml", extra: 1 });
    expect(c).toEqual({ ...DEFAULT_CAPABILITIES, toolChoice: "auto", reasoning: true });
    expect(capabilityOverrides(c)).toEqual({ toolChoice: "auto", reasoning: true });
    expect(toCapabilities(null)).toEqual(DEFAULT_CAPABILITIES);
  });

  it("supported_parameters 依能力列出", () => {
    expect(supportedParameters(DEFAULT_CAPABILITIES)).toEqual(expect.arrayContaining(["tools", "tool_choice", "parallel_tool_calls", "response_format", "structured_outputs"]));
    const p = supportedParameters({ ...DEFAULT_CAPABILITIES, tools: false, responseFormat: "json_object", reasoning: true });
    expect(p).not.toContain("tools");
    expect(p).not.toContain("structured_outputs");
    expect(p).toContain("reasoning");
  });

  it("strictObjectSchema 走訪 anyOf、items 與 $defs", () => {
    const s = strictObjectSchema({ type: "object", properties: { a: { type: "array", items: { type: "object", properties: {} } }, b: { anyOf: [{ type: "object", properties: {} }, { type: "null" }] } }, $defs: { D: { type: "object", properties: {} } } }, "s") as any;
    expect(s.properties.a.items.additionalProperties).toBe(false);
    expect(s.properties.b.anyOf[0].additionalProperties).toBe(false);
    expect(s.$defs.D.additionalProperties).toBe(false);
  });
});

describe("正式站實測後的修正（2026-12-13）", () => {
  it("值為 null 的選填欄位（refusal: null）拿掉，content: null 保留", () => {
    const msgs = normalizeCompatMessages([{ role: "user", content: "x" }, { role: "assistant", content: null, refusal: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] }], "google");
    expect(msgs[1]).not.toHaveProperty("refusal");
    expect(msgs[1]!.content).toBeNull();
  });
});

describe("OpenAI 的 strict schema", () => {
  const gpt6 = { ...gpt };
  it("補上 additionalProperties: false，選填屬性改成必填但可為 null", () => {
    const schema = { type: "object", properties: { capital: { type: "string" }, note: { type: "string" }, tags: { type: "array", items: { type: "object", properties: { k: { type: "string", enum: ["a"] } } } } }, required: ["capital"] };
    const r = prepareCompatRequest({ model: "x", messages: [{ role: "user", content: "x" }], response_format: { type: "json_schema", json_schema: { name: "c", strict: true, schema } } }, gpt6, "max_completion_tokens");
    expect((r.body.response_format as any).json_schema.schema).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["capital", "note", "tags"],
      properties: {
        capital: { type: "string" },
        note: { type: ["string", "null"] },
        tags: { type: ["array", "null"], items: { type: "object", additionalProperties: false, required: ["k"], properties: { k: { type: ["string", "null"], enum: ["a", null] } } } },
      },
    });
  });
  it("strict 不是 true 時不改；其他供應商不改", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    const r = prepareCompatRequest({ model: "x", messages: [{ role: "user", content: "x" }], response_format: { type: "json_schema", json_schema: { name: "c", schema } } }, gpt6, "max_completion_tokens");
    expect((r.body.response_format as any).json_schema.schema).toEqual(schema);
    const k = prepareCompatRequest({ model: "x", messages: [{ role: "user", content: "x" }], response_format: { type: "json_schema", json_schema: { name: "c", strict: true, schema } } }, kimi, "max_tokens");
    expect((k.body.response_format as any).json_schema.schema).toEqual(schema);
  });
  it("strict 工具的參數一樣處理", () => {
    const r = prepareCompatRequest(ask({ tools: [{ type: "function", function: { name: "f", strict: true, parameters: { type: "object", properties: { a: { type: "string" } } } } }] }), gpt6, "max_completion_tokens");
    expect((r.body.tools as any)[0].function.parameters).toEqual({ type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: ["string", "null"] } } });
  });
});
