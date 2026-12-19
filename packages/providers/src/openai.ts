/** Info: (20261219 - Luphia) OpenAI Chat Completions 的請求與回應型別（只列出 AIHub 會讀寫的欄位） */

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } } | { type: string; [k: string]: unknown };

export interface ChatMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool" | "function";
  content?: string | ContentPart[] | null;
  [k: string]: unknown;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number | null;
  max_completion_tokens?: number | null;
  stream?: boolean | null;
  stream_options?: { include_usage?: boolean } | null;
  stop?: string | string[] | null;
  [k: string]: unknown;
}

export type FinishReason = "stop" | "length" | "content_filter" | "tool_calls";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** Info: (20261219 - Luphia) 串流中的工具呼叫片段：同一個 index 的片段依序接起來 */
export interface ToolCallDelta {
  index: number;
  id?: string;
  type?: "function";
  function?: { name?: string; arguments?: string };
}

/** Info: (20261219 - Luphia) 思考內容（OpenRouter 慣例），呼叫端在下一輪原樣帶回 */
export type ReasoningDetailOut = { type: string; format: string; index?: number; [k: string]: unknown };

export interface AssistantMessage {
  role: "assistant";
  content: string | null;
  refusal: null;
  tool_calls?: ToolCall[];
  reasoning?: string;
  reasoning_details?: ReasoningDetailOut[];
}

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: { cached_tokens: number };
}

export interface ChatCompletion {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: [{ index: 0; message: AssistantMessage; finish_reason: FinishReason; logprobs: null }];
  usage: ChatUsage;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: { index: 0; delta: { role?: "assistant"; content?: string; tool_calls?: ToolCallDelta[]; reasoning?: string; reasoning_details?: ReasoningDetailOut[] }; finish_reason: FinishReason | null; logprobs: null }[];
  usage?: ChatUsage | null;
}

/** Info: (20261219 - Luphia) 請求內容有問題（回 400）。message 會原樣回給呼叫端。 */
export class BadRequestError extends Error {
  constructor(
    message: string,
    readonly param?: string,
  ) {
    super(message);
    this.name = "BadRequestError";
  }
}
