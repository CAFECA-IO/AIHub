import { describe, expect, it } from "vitest";
import { newStreamState } from "./anthropic";
import { findModel } from "./catalog";
import { prepareNativeRequest, resolveModel, trackNativeStream, webSearchRequests } from "./native";
import { BadRequestError } from "./openai";

const sonnet = findModel("anthropic/claude-sonnet-5-5")!;
const base = { model: "claude-sonnet-5-5", max_tokens: 1024, messages: [{ role: "user", content: "hi" }] };
const rejected = (body: unknown, o?: { requireMaxTokens?: boolean }) => {
  try {
    prepareNativeRequest(body, sonnet, o);
    return null;
  } catch (e) {
    return e instanceof BadRequestError ? (e.param ?? "(body)") : `unexpected ${e}`;
  }
};

describe("resolveModel", () => {
  it("接受 AIHub 名稱與上游代號", () => {
    expect(resolveModel("anthropic/claude-sonnet-5-5")?.upstreamId).toBe("claude-sonnet-5-5");
    expect(resolveModel("claude-sonnet-5-5")?.id).toBe("anthropic/claude-sonnet-5-5");
    expect(resolveModel("claude-3-opus")).toBeUndefined();
    expect(resolveModel(42)).toBeUndefined();
  });
});

describe("prepareNativeRequest", () => {
  it("原樣保留請求，只把模型換成上游代號", () => {
    const req = {
      ...base,
      model: "anthropic/claude-sonnet-5-5",
      system: [{ type: "text", text: "規則", cache_control: { type: "ephemeral" } }],
      tools: [{ name: "get_weather", description: "d", input_schema: { type: "object" } }, { type: "bash_20250124", name: "bash" }],
      tool_choice: { type: "auto" },
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      stream: true,
    };
    const p = prepareNativeRequest(req, sonnet);
    expect(p.body).toEqual({ ...req, model: "claude-sonnet-5-5" });
    expect(p).toMatchObject({ stream: true, maxTokens: 1024, usesCache: true });
  });

  it("擋下會改變計價的選項與未知欄位", () => {
    for (const k of ["speed", "inference_geo", "service_tier", "container", "mcp_servers", "context_management", "something_new"]) {
      expect(rejected({ ...base, [k]: "x" })).toBe(k);
    }
  });

  it("擋下伺服器端工具，放行自訂與呼叫端執行的內建工具", () => {
    expect(rejected({ ...base, tools: [{ type: "web_search_20260209", name: "web_search" }] })).toBe("tools[0].type");
    expect(rejected({ ...base, tools: [{ name: "ok" }, { type: "code_execution_20250825", name: "code_execution" }] })).toBe("tools[1].type");
    expect(rejected({ ...base, tools: [{ type: "custom", name: "a" }, { type: "text_editor_20250728", name: "e" }, { type: "computer_toolset_20260801" }] })).toBeNull();
  });

  it("max_tokens 必填且不超過模型上限；count_tokens 可不帶", () => {
    expect(rejected({ ...base, max_tokens: undefined })).toBe("max_tokens");
    expect(rejected({ ...base, max_tokens: undefined }, { requireMaxTokens: false })).toBeNull();
    expect(prepareNativeRequest({ ...base, max_tokens: 9_999_999 }, sonnet).body.max_tokens).toBe(128_000);
    expect(rejected({ ...base, messages: [] })).toBe("messages");
    expect(rejected([base])).toBe("(body)");
  });

  it("估算輸入時，圖片與 base64 文件不當成文字計算", () => {
    const b64 = "A".repeat(300_000);
    const img = prepareNativeRequest({ ...base, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: b64 } }] }] }, sonnet);
    expect(img.estimatedInputTokens).toBeLessThan(6_000);
    expect(img.estimatedInputTokens).toBeGreaterThan(5_000);
    const pdf = prepareNativeRequest({ ...base, messages: [{ role: "user", content: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } }] }] }, sonnet);
    expect(pdf.estimatedInputTokens).toBeGreaterThan(100_000);
    const text = prepareNativeRequest({ ...base, messages: [{ role: "user", content: "字".repeat(1000) }], tools: [{ name: "t", description: "x".repeat(2000) }] }, sonnet);
    expect(text.estimatedInputTokens).toBeGreaterThanOrEqual(1500 + 1000);
  });
});

describe("trackNativeStream", () => {
  async function* events(list: unknown[]) {
    for (const e of list) yield JSON.stringify(e);
  }

  it("累計用量與各種輸出的位元組數（文字、工具參數、思考）", async () => {
    const state = newStreamState();
    await trackNativeStream(
      events([
        { type: "message_start", message: { id: "msg_n", usage: { input_tokens: 50, cache_read_input_tokens: 900, output_tokens: 1 } } },
        { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "abcd" } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "好" } },
        { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '{"a":1}' } },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 77 } },
        { type: "message_stop" },
      ]),
      state,
    );
    expect(state).toMatchObject({ complete: true, upstreamId: "msg_n", emittedBytes: 4 + 3 + 7 });
    expect(state.usage).toMatchObject({ inputTokens: 50, cacheReadTokens: 900, outputTokens: 77 });
  });

  it("記下串流中的錯誤；沒有 message_stop 就不算完成", async () => {
    const state = newStreamState();
    await trackNativeStream(events([{ type: "message_start", message: { usage: { input_tokens: 5 } } }, { type: "error", error: { type: "overloaded_error", message: "x" } }]), state);
    expect(state.complete).toBe(false);
    expect(state.error?.type).toBe("overloaded_error");
  });
});

describe("webSearchRequests", () => {
  it("讀出伺服器端搜尋次數，沒有時為 0", () => {
    expect(webSearchRequests({ server_tool_use: { web_search_requests: 3 } })).toBe(3);
    expect(webSearchRequests({ input_tokens: 1 })).toBe(0);
    expect(webSearchRequests(null)).toBe(0);
  });
});
