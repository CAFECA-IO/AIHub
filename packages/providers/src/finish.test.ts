import { describe, expect, it } from "vitest";
import { anthropicContentFlags, chatMessageFlags, classifyFinish } from "./finish";
import { newCompatStreamState, relayCompatEvent } from "./compat";
import { newStreamState, sseData } from "./anthropic";
import { trackNativeStream } from "./native";

const T = { text: true, tools: false };
const NONE = { text: false, tools: false };

describe("classifyFinish", () => {
  it("各家的結束原因統一成同一組值", () => {
    expect(classifyFinish("end_turn", T)).toBe("stop");
    expect(classifyFinish("stop", T)).toBe("stop");
    expect(classifyFinish("max_tokens", T)).toBe("length");
    expect(classifyFinish("length", T)).toBe("length");
    expect(classifyFinish("tool_use", { text: false, tools: true })).toBe("tool_calls");
    expect(classifyFinish("refusal", T)).toBe("content_filter");
    expect(classifyFinish("pause_turn", T)).toBe("other");
    expect(classifyFinish(null, T)).toBeNull();
  });
  it("沒有文字也沒有工具呼叫：正常結束為 empty，上限用完為 length_empty", () => {
    expect(classifyFinish("end_turn", NONE)).toBe("empty");
    expect(classifyFinish("max_tokens", NONE)).toBe("length_empty");
    expect(classifyFinish("refusal", NONE)).toBe("content_filter");
  });
  it("內容判斷：只有空白或思考區塊算沒有內容", () => {
    expect(anthropicContentFlags([{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "  \n" }])).toEqual(NONE);
    expect(anthropicContentFlags([{ type: "tool_use", id: "t", name: "f", input: {} }])).toEqual({ text: false, tools: true });
    expect(chatMessageFlags({ content: null, tool_calls: [{}] })).toEqual({ text: false, tools: true });
    expect(chatMessageFlags({ content: "" })).toEqual(NONE);
    expect(chatMessageFlags({ content: [{ type: "text", text: "hi" }] })).toEqual(T);
  });
});

const body = (events: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")));
      c.close();
    },
  });

describe("串流的結束原因", () => {
  it("OpenAI 相容：記下結束原因與有沒有文字", () => {
    const s = newCompatStreamState();
    relayCompatEvent(JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: " " } }] }), s, { model: "m", includeUsage: false });
    relayCompatEvent(JSON.stringify({ id: "x", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }), s, { model: "m", includeUsage: false });
    expect(classifyFinish(s.finishReason, { text: s.sawText, tools: s.sawToolCalls })).toBe("empty");
  });
  it("Anthropic 原生：只有思考區塊、end_turn → empty", async () => {
    const s = newStreamState();
    await trackNativeStream(
      sseData(
        body([
          { type: "message_start", message: { id: "m", usage: { input_tokens: 10 } } },
          { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "S" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } },
          { type: "message_stop" },
        ]),
      ),
      s,
    );
    expect(classifyFinish(s.stopReason, { text: s.sawText, tools: s.sawTools })).toBe("empty");
  });
});
