import { ZERO_USAGE } from "@aihub/billing";
import { describe, expect, it } from "vitest";
import { estimateOutputTokens, fromAnthropicMessage, mergeUsage, newStreamState, sseData, toAnthropicRequest, toChatChunks } from "./anthropic";
import { MODELS, findModel } from "./catalog";
import { BadRequestError, type ChatCompletionChunk, type ChatCompletionRequest } from "./openai";

const sonnet = findModel("anthropic/claude-sonnet-5-5")!;
const req = (over: Partial<ChatCompletionRequest> = {}): ChatCompletionRequest => ({
  model: sonnet.id,
  messages: [{ role: "user", content: "你好" }],
  ...over,
});
const bad = (r: ChatCompletionRequest) => {
  try {
    toAnthropicRequest(r, sonnet);
    return null;
  } catch (e) {
    return e instanceof BadRequestError ? e.param : `unexpected ${e}`;
  }
};

describe("catalog", () => {
  it("每個模型都有門檻為 0 的基本價格級距", () => {
    for (const m of MODELS) expect(m.prices.some((t) => t.minPromptTokens === 0)).toBe(true);
    expect(findModel("anthropic/nope")).toBeUndefined();
  });
});

describe("toAnthropicRequest", () => {
  it("轉成上游模型代號，沒指定 max_tokens 時用預設值", () => {
    const t = toAnthropicRequest(req(), sonnet);
    expect(t.body).toEqual({ model: "claude-sonnet-5-5", max_tokens: 16_000, messages: [{ role: "user", content: [{ type: "text", text: "你好" }] }] });
    expect(t.maxTokensExplicit).toBe(false);
  });

  it("system／developer 訊息合併到 system，連續同角色訊息合併", () => {
    const t = toAnthropicRequest(
      req({
        messages: [
          { role: "system", content: "規則一" },
          { role: "developer", content: [{ type: "text", text: "規則二" }] },
          { role: "user", content: "A" },
          { role: "user", content: "B" },
          { role: "assistant", content: "C" },
          { role: "assistant", content: "" },
          { role: "user", content: "D" },
        ],
      }),
      sonnet,
    );
    expect(t.body.system).toBe("規則一\n\n規則二");
    expect(t.body.messages.map((m) => [m.role, m.content.length])).toEqual([
      ["user", 2],
      ["assistant", 1],
      ["user", 1],
    ]);
  });

  it("max_completion_tokens 優先，並以模型上限為限", () => {
    expect(toAnthropicRequest(req({ max_tokens: 10, max_completion_tokens: 20 }), sonnet).body.max_tokens).toBe(20);
    const t = toAnthropicRequest(req({ max_tokens: 9_999_999 }), sonnet);
    expect(t.body.max_tokens).toBe(128_000);
    expect(t.maxTokensExplicit).toBe(true);
  });

  it("stop 與 stream 對應到上游欄位；取樣參數不轉發", () => {
    const t = toAnthropicRequest(req({ stop: "END", stream: true, temperature: 0.2, top_p: 0.9, seed: 1 }), sonnet);
    expect(t.body.stop_sequences).toEqual(["END"]);
    expect(t.body.stream).toBe(true);
    expect(Object.keys(t.body).sort()).toEqual(["max_tokens", "messages", "model", "stop_sequences", "stream"]);
  });

  it("圖片：base64 data URL 與 https URL", () => {
    const t = toAnthropicRequest(
      req({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "這是什麼" },
              { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
              { type: "image_url", image_url: { url: "https://example.com/a.jpg" } },
            ],
          },
        ],
      }),
      sonnet,
    );
    expect(t.body.messages[0]!.content.slice(1)).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      { type: "image", source: { type: "url", url: "https://example.com/a.jpg" } },
    ]);
    expect(t.estimatedInputTokens).toBeGreaterThan(10_000);
  });

  it("輸入 token 的估計不低於「每 2 位元組 1 個 token」", () => {
    const text = "字".repeat(1000); // Info: (20261219 - Luphia) 3,000 位元組
    expect(toAnthropicRequest(req({ messages: [{ role: "user", content: text }] }), sonnet).estimatedInputTokens).toBeGreaterThanOrEqual(1500);
  });

  it("尚未支援的功能明確拒絕", () => {
    expect(bad(req({ tools: [{ type: "web_search" }] }))).toBe("tools[0].type");
    expect(bad(req({ response_format: { type: "xml" } }))).toBe("response_format.type");
    expect(bad(req({ n: 2 }))).toBe("n");
    expect(bad(req({ messages: [{ role: "user", content: "x" }, { role: "tool", content: "y" }] }))).toBe("messages[1].tool_call_id");
    expect(bad(req({ messages: [{ role: "user", content: [{ type: "input_audio" }] }] }))).toBe("messages[0].content");
    expect(bad(req({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://insecure/a.png" } }] }] }))).toBe("messages[0].content");
  });

  it("空的 tools 陣列與 response_format: text 視為沒有指定", () => {
    expect(bad(req({ tools: [], response_format: { type: "text" }, n: 1 }))).toBeNull();
  });

  it("訊息必須以使用者開頭，且不能全空", () => {
    expect(bad(req({ messages: [{ role: "system", content: "只有規則" }] }))).toBe("messages");
    expect(bad(req({ messages: [{ role: "assistant", content: "先說話" }] }))).toBe("messages");
    expect(bad(req({ max_tokens: 0 }))).toBe("max_tokens");
  });
});

describe("usage", () => {
  it("快取寫入有細分時依 5 分鐘與 1 小時分開", () => {
    const u = mergeUsage(ZERO_USAGE, {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 30,
      cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 10 },
    });
    expect(u).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWrite5mTokens: 20, cacheWrite1hTokens: 10 });
  });

  it("後到的事件只更新它帶的欄位", () => {
    const start = mergeUsage(ZERO_USAGE, { input_tokens: 25, output_tokens: 1 });
    expect(mergeUsage(start, { output_tokens: 15 })).toEqual({ ...ZERO_USAGE, inputTokens: 25, outputTokens: 15 });
  });
});

describe("fromAnthropicMessage", () => {
  it("只取文字區塊，略過思考區塊", () => {
    const r = fromAnthropicMessage(
      {
        id: "msg_1",
        content: [
          { type: "thinking", thinking: "", signature: "abc" } as never,
          { type: "text", text: "哈" },
          { type: "text", text: "囉" },
        ],
        stop_reason: "max_tokens",
        usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 4 },
      },
      sonnet.id,
      "chatcmpl-1",
      1700000000,
    );
    expect(r.completion.choices[0].message.content).toBe("哈囉");
    expect(r.completion.choices[0].finish_reason).toBe("length");
    expect(r.completion.usage).toEqual({ prompt_tokens: 16, completion_tokens: 34, total_tokens: 50, prompt_tokens_details: { cached_tokens: 4 } });
    expect(r.completion.model).toBe("anthropic/claude-sonnet-5-5");
    expect(r.upstreamId).toBe("msg_1");
  });
});

// Info: (20261219 - Luphia) ── 串流 ──
const ev = (o: unknown) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;
const STREAM = [
  ev({ type: "message_start", message: { id: "msg_s", usage: { input_tokens: 25, output_tokens: 1 } } }),
  ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
  ev({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "zzz" } }),
  ev({ type: "content_block_stop", index: 0 }),
  ev({ type: "ping" }),
  ev({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
  ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "哈" } }),
  ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "囉" } }),
  ev({ type: "content_block_stop", index: 1 }),
  ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 42 } }),
  ev({ type: "message_stop" }),
].join("");

/** Info: (20261219 - Luphia) 把字串切成任意大小的位元組區塊，模擬網路分段（包含切在多位元組字元中間） */
function byteStream(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, (i += size)));
    },
  });
}

async function collect(text: string, size: number, includeUsage = true) {
  const state = newStreamState();
  const chunks: ChatCompletionChunk[] = [];
  for await (const c of toChatChunks(sseData(byteStream(text, size)), state, { id: "chatcmpl-1", created: 1, model: sonnet.id, includeUsage })) chunks.push(c);
  return { state, chunks };
}

describe("串流轉換", () => {
  it("不論網路怎麼分段，輸出都相同", async () => {
    const a = await collect(STREAM, 7);
    const b = await collect(STREAM, 100_000);
    expect(a.chunks).toEqual(b.chunks);
  });

  it("依序輸出角色、思考簽章、文字、結束原因與用量", async () => {
    const { state, chunks } = await collect(STREAM, 13);
    expect(chunks.map((c) => c.choices[0]?.delta)).toEqual([
      { role: "assistant", content: "" },
      { reasoning_details: [{ type: "reasoning.text", signature: "zzz", format: "anthropic-claude-v1", index: 0 }] },
      { content: "哈" },
      { content: "囉" },
      {},
      undefined,
    ]);
    expect(chunks[4]!.choices[0]!.finish_reason).toBe("stop");
    expect(chunks[5]!.usage).toEqual({ prompt_tokens: 25, completion_tokens: 42, total_tokens: 67, prompt_tokens_details: { cached_tokens: 0 } });
    expect(state).toMatchObject({ complete: true, error: null, upstreamId: "msg_s", emittedBytes: 6 });
    expect(state.usage.outputTokens).toBe(42);
  });

  it("沒有要求用量時不送用量 chunk，其他 chunk 也沒有 usage 欄位", async () => {
    const { chunks } = await collect(STREAM, 50, false);
    expect(chunks).toHaveLength(5);
    expect(chunks.every((c) => !("usage" in c))).toBe(true);
  });

  it("上游中途回報錯誤時停止，並保留已知的用量", async () => {
    const cut = STREAM.split("event: x\n").slice(0, 8).join("event: x\n") + ev({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    const { state, chunks } = await collect(cut, 64);
    expect(state.complete).toBe(false);
    expect(state.error).toEqual({ type: "overloaded_error", message: "Overloaded" });
    expect(chunks.at(-1)!.choices[0]!.delta).toEqual({ content: "哈" });
    expect(state.usage.inputTokens).toBe(25);
    expect(estimateOutputTokens(state)).toBe(2); // Info: (20261219 - Luphia) 3 位元組 → 2 個 token
  });

  it("連線被切斷（沒有 message_stop）時標示為未完成", async () => {
    const { state } = await collect(STREAM.slice(0, STREAM.indexOf('"message_delta"') - 30), 64);
    expect(state.complete).toBe(false);
    expect(state.error).toBeNull();
  });
});
