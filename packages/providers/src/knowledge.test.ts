import { describe, expect, it } from "vitest";
import { chatRecord, CompatCollector, messagesRecord, NativeCollector, previewOf, scrubBinary } from "./knowledge";

describe("knowledge", () => {
  it("移除內嵌的二進位資料，保留網址", () => {
    const big = "data:image/png;base64," + "A".repeat(1000);
    const out = scrubBinary({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: big } }, { type: "image_url", image_url: { url: "https://x/y.png" } }, { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } }] }] });
    expect(JSON.stringify(out)).not.toContain("AAAA");
    expect(JSON.stringify(out)).toContain("https://x/y.png");
    expect(JSON.stringify(out)).not.toContain("QUJD");
  });
  it("摘要取最後一則使用者訊息", () => {
    expect(previewOf([{ role: "user", content: "第一" }, { role: "assistant", content: "x" }, { role: "user", content: [{ type: "text", text: "  把這句話\n翻成英文 " }] }])).toBe("把這句話 翻成英文");
    expect(previewOf([{ role: "user", content: "a".repeat(200) }], 10)).toBe("aaaaaaaaaa…");
    expect(previewOf(null)).toBe("");
  });
  it("chat 與 messages 紀錄", () => {
    const r = chatRecord({ messages: [{ role: "user", content: "hi" }], tools: [{ type: "function" }], temperature: 1 }, "openai/x", { role: "assistant", content: "yo" });
    expect(r).toMatchObject({ format: "chat", model: "openai/x", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }], tools: [{ type: "function" }] });
    expect(r).not.toHaveProperty("temperature");
    const m = messagesRecord({ system: "s", messages: [{ role: "user", content: "hi" }] }, "anthropic/y", [{ type: "text", text: "yo" }]);
    expect(m).toMatchObject({ format: "messages", system: "s", messages: [{ role: "user" }, { role: "assistant", content: [{ type: "text", text: "yo" }] }] });
  });
  it("組回 OpenAI 相容串流的回覆", () => {
    const c = new CompatCollector();
    c.feed({ choices: [{ delta: { role: "assistant", content: "Hel" } }] });
    c.feed({ choices: [{ delta: { content: "lo", reasoning_content: "think" } }] });
    c.feed({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "f", arguments: '{"a"' } }] } }] });
    c.feed({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] } }] });
    c.feed({ choices: [], usage: {} });
    expect(c.message()).toEqual({ role: "assistant", content: "Hello", reasoning_content: "think", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: '{"a":1}' } }] });
  });
  it("組回 Anthropic 串流的內容區塊", () => {
    const n = new NativeCollector();
    n.feed({ type: "message_start", message: {} });
    n.feed({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    n.feed({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } });
    n.feed({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } });
    n.feed({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    n.feed({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hi" } });
    n.feed({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t", name: "f", input: {} } });
    n.feed({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"q":' } });
    n.feed({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"x"}' } });
    n.feed({ type: "content_block_stop", index: 2 });
    expect(n.content()).toEqual([{ type: "thinking", thinking: "hm", signature: "sig" }, { type: "text", text: "Hi" }, { type: "tool_use", id: "t", name: "f", input: { q: "x" } }]);
  });
});
