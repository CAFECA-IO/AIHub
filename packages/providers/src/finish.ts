/**
 * Info: (20261219 - Luphia) 回應的結束原因，記在 requests.finish_reason，後臺的請求紀錄據此標示「空回應」「已截斷」。
 * 各家的原始值（Anthropic 的 stop_reason、OpenAI 的 finish_reason、Responses API 的 status）統一成：
 * stop、length、tool_calls、content_filter，另外兩種異常情況：
 * - empty：正常結束卻沒有任何文字或工具呼叫（Claude 在工具結果之後偶爾會這樣，呼叫端常顯示「沒有回答」）
 * - length_empty：輸出上限被思考用完，沒有任何文字或工具呼叫
 */
export type FinishReasonCode = "stop" | "length" | "tool_calls" | "content_filter" | "empty" | "length_empty" | "other";

export function classifyFinish(raw: string | null | undefined, o: { text: boolean; tools: boolean }): FinishReasonCode | null {
  if (raw === null || raw === undefined || raw === "") return null;
  let r: FinishReasonCode;
  switch (raw) {
    case "end_turn":
    case "stop_sequence":
    case "stop":
    case "completed":
      r = "stop";
      break;
    case "max_tokens":
    case "model_context_window_exceeded":
    case "length":
    case "max_output_tokens":
      r = "length";
      break;
    case "tool_use":
    case "tool_calls":
    case "function_call":
      r = "tool_calls";
      break;
    case "refusal":
    case "content_filter":
      r = "content_filter";
      break;
    default:
      r = "other";
  }
  if (o.text || o.tools) return r;
  if (r === "stop") return "empty";
  if (r === "length") return "length_empty";
  return r;
}

/** Info: (20261219 - Luphia) Anthropic 回應的內容區塊有沒有文字與工具呼叫 */
export function anthropicContentFlags(content: unknown): { text: boolean; tools: boolean } {
  const blocks = Array.isArray(content) ? (content as { type?: string; text?: unknown }[]) : [];
  return {
    text: blocks.some((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim() !== ""),
    tools: blocks.some((b) => b?.type === "tool_use" || b?.type === "server_tool_use"),
  };
}

/** Info: (20261219 - Luphia) OpenAI 格式的 assistant 訊息有沒有文字與工具呼叫 */
export function chatMessageFlags(m: { content?: unknown; tool_calls?: unknown } | null | undefined): { text: boolean; tools: boolean } {
  const c = m?.content;
  const text = typeof c === "string" ? c.trim() !== "" : Array.isArray(c) ? c.some((p: { text?: unknown }) => typeof p?.text === "string" && p.text.trim() !== "") : false;
  return { text, tools: Array.isArray(m?.tool_calls) && m!.tool_calls.length > 0 };
}
