/** OpenAI Chat Completions 的請求與回應型別（只列出 AIHub 會讀寫的欄位） */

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

export type FinishReason = "stop" | "length" | "content_filter";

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
  choices: [{ index: 0; message: { role: "assistant"; content: string; refusal: null }; finish_reason: FinishReason; logprobs: null }];
  usage: ChatUsage;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: { index: 0; delta: { role?: "assistant"; content?: string }; finish_reason: FinishReason | null; logprobs: null }[];
  usage?: ChatUsage | null;
}

/** 請求內容有問題（回 400）。message 會原樣回給呼叫端。 */
export class BadRequestError extends Error {
  constructor(
    message: string,
    readonly param?: string,
  ) {
    super(message);
    this.name = "BadRequestError";
  }
}
