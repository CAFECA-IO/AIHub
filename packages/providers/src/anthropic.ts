/**
 * OpenAI Chat Completions ↔ Anthropic Messages API 的轉換。
 *
 * 目前支援：文字與圖片輸入、system 訊息、stop、max_tokens、串流。
 * 尚未支援（明確回 400，而不是默默忽略）：工具呼叫、結構化輸出、n > 1、logprobs、音訊。
 * 取樣參數（temperature、top_p 等）會被略過：Claude 5.5 系列收到這些參數會回錯誤。
 */
import { ZERO_USAGE, promptTokens, type Usage } from "@aihub/billing";
import type { ModelInfo } from "./catalog";
import { BadRequestError, type ChatCompletion, type ChatCompletionChunk, type ChatCompletionRequest, type ChatUsage, type ContentPart, type FinishReason } from "./openai";

export const ANTHROPIC_VERSION = "2023-06-01";
/** 呼叫端沒有指定 max_tokens 時的預設值。Claude 5.5 系列的思考 token 也算在 max_tokens 內，設太小容易被截斷。 */
export const DEFAULT_MAX_TOKENS = 16_000;
/** 預估輸入 token 時每張圖片的估計值（實際依解析度而定，這裡取保守值） */
const IMAGE_TOKEN_ESTIMATE = 5_000;

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } };

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  messages: { role: "user" | "assistant"; content: AnthropicBlock[] }[];
  system?: string;
  stop_sequences?: string[];
  stream?: boolean;
}

export interface Translated {
  body: AnthropicRequest;
  /** 呼叫端是否自己指定了 max_tokens */
  maxTokensExplicit: boolean;
  /** 輸入 token 的保守估計，用來預扣額度 */
  estimatedInputTokens: number;
}

const UNSUPPORTED: Record<string, string> = {
  tools: "Tool calling is not supported yet.",
  tool_choice: "Tool calling is not supported yet.",
  functions: "Function calling is not supported yet.",
  function_call: "Function calling is not supported yet.",
  logprobs: "logprobs is not supported.",
  top_logprobs: "logprobs is not supported.",
  audio: "Audio output is not supported.",
  prediction: "Predicted outputs are not supported.",
  web_search_options: "Web search is not supported.",
};

const present = (v: unknown): boolean => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && v.length === 0);

export function toAnthropicRequest(req: ChatCompletionRequest, model: ModelInfo): Translated {
  if (!req || typeof req !== "object" || !Array.isArray(req.messages)) throw new BadRequestError("`messages` must be an array.", "messages");
  for (const [param, message] of Object.entries(UNSUPPORTED)) {
    if (present(req[param])) throw new BadRequestError(message, param);
  }
  if (typeof req.n === "number" && req.n !== 1) throw new BadRequestError("Only n = 1 is supported.", "n");
  const format = (req.response_format as { type?: string } | undefined)?.type;
  if (format && format !== "text") throw new BadRequestError("Structured output (response_format) is not supported yet.", "response_format");
  const modalities = req.modalities;
  if (Array.isArray(modalities) && modalities.some((m) => m !== "text")) throw new BadRequestError("Only text output is supported.", "modalities");

  const system: string[] = [];
  const messages: AnthropicRequest["messages"] = [];
  let textBytes = 0;
  let images = 0;

  req.messages.forEach((m, i) => {
    const at = `messages[${i}]`;
    if (!m || typeof m !== "object") throw new BadRequestError(`${at} must be an object.`, at);
    if (m.role === "tool" || m.role === "function" || present(m.tool_calls) || present(m.function_call)) {
      throw new BadRequestError("Tool calling is not supported yet.", at);
    }
    const blocks = toBlocks(m.content, at);
    if (m.role === "system" || m.role === "developer") {
      for (const b of blocks) {
        if (b.type !== "text") throw new BadRequestError("System messages must be text.", at);
        system.push(b.text);
      }
      return;
    }
    if (m.role !== "user" && m.role !== "assistant") throw new BadRequestError(`Unknown role: ${String(m.role)}`, `${at}.role`);
    if (m.role === "assistant" && blocks.some((b) => b.type !== "text")) throw new BadRequestError("Assistant messages must be text.", at);
    if (blocks.length === 0) return; // 空訊息直接略過，Anthropic 不接受空內容
    const last = messages[messages.length - 1];
    if (last && last.role === m.role) last.content.push(...blocks);
    else messages.push({ role: m.role, content: blocks });
  });

  if (messages.length === 0) throw new BadRequestError("At least one user message is required.", "messages");
  if (messages[0]!.role !== "user") throw new BadRequestError("The first non-system message must be from the user.", "messages");

  for (const m of messages) {
    for (const b of m.content) {
      if (b.type === "text") textBytes += Buffer.byteLength(b.text);
      else images += 1;
    }
  }
  const systemText = system.join("\n\n");
  textBytes += Buffer.byteLength(systemText);

  const requested = req.max_completion_tokens ?? req.max_tokens;
  const maxTokensExplicit = requested !== undefined && requested !== null;
  if (maxTokensExplicit && (!Number.isInteger(requested) || requested! < 1)) throw new BadRequestError("`max_tokens` must be a positive integer.", "max_tokens");
  const maxTokens = Math.min(maxTokensExplicit ? requested! : DEFAULT_MAX_TOKENS, model.maxOutputTokens ?? Infinity);

  const stop = req.stop === undefined || req.stop === null ? [] : Array.isArray(req.stop) ? req.stop : [req.stop];
  if (stop.some((s) => typeof s !== "string")) throw new BadRequestError("`stop` must be a string or an array of strings.", "stop");

  const body: AnthropicRequest = { model: model.upstreamId, max_tokens: maxTokens, messages };
  if (systemText) body.system = systemText;
  if (stop.length) body.stop_sequences = stop.filter((s) => s.trim() !== "");
  if (req.stream) body.stream = true;

  // 保守估計：每 2 個 UTF-8 位元組算 1 個 token，另加每則訊息的固定開銷
  const estimatedInputTokens = Math.ceil(textBytes / 2) + images * IMAGE_TOKEN_ESTIMATE + messages.length * 8 + 32;
  return { body, maxTokensExplicit, estimatedInputTokens };
}

function toBlocks(content: unknown, at: string): AnthropicBlock[] {
  if (content === undefined || content === null) return [];
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
  if (!Array.isArray(content)) throw new BadRequestError(`${at}.content must be a string or an array.`, `${at}.content`);
  const out: AnthropicBlock[] = [];
  for (const part of content as ContentPart[]) {
    if (part?.type === "text" && typeof part.text === "string") {
      if (part.text !== "") out.push({ type: "text", text: part.text });
    } else if (part?.type === "image_url") {
      const url = (part.image_url as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") throw new BadRequestError("image_url.url must be a string.", `${at}.content`);
      const data = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
      if (data) out.push({ type: "image", source: { type: "base64", media_type: data[1]!, data: data[2]!.replace(/\s+/g, "") } });
      else if (/^https:\/\//i.test(url)) out.push({ type: "image", source: { type: "url", url } });
      else throw new BadRequestError("Images must be https URLs or base64 data URLs (jpeg, png, gif, webp).", `${at}.content`);
    } else {
      throw new BadRequestError(`Unsupported content part type: ${String(part?.type)}`, `${at}.content`);
    }
  }
  return out;
}

// ───────────────────────── 回應 ─────────────────────────

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
}

/** 把上游的 usage 併入目前的用量；串流時後到的事件只會帶部分欄位 */
export function mergeUsage(prev: Usage, u: AnthropicUsage | null | undefined): Usage {
  if (!u) return prev;
  const next = { ...prev };
  if (typeof u.input_tokens === "number") next.inputTokens = u.input_tokens;
  if (typeof u.output_tokens === "number") next.outputTokens = u.output_tokens;
  if (typeof u.cache_read_input_tokens === "number") next.cacheReadTokens = u.cache_read_input_tokens;
  const h1 = u.cache_creation?.ephemeral_1h_input_tokens;
  const m5 = u.cache_creation?.ephemeral_5m_input_tokens;
  if (typeof h1 === "number" || typeof m5 === "number") {
    next.cacheWrite1hTokens = h1 ?? 0;
    next.cacheWrite5mTokens = m5 ?? 0;
  } else if (typeof u.cache_creation_input_tokens === "number") {
    // 沒有細分時全部視為 5 分鐘快取
    next.cacheWrite5mTokens = u.cache_creation_input_tokens;
    next.cacheWrite1hTokens = 0;
  }
  return next;
}

export function toChatUsage(u: Usage): ChatUsage {
  const prompt = promptTokens(u);
  return { prompt_tokens: prompt, completion_tokens: u.outputTokens, total_tokens: prompt + u.outputTokens, prompt_tokens_details: { cached_tokens: u.cacheReadTokens } };
}

export function toFinishReason(stop: string | null | undefined): FinishReason {
  switch (stop) {
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "refusal":
      return "content_filter";
    default:
      return "stop";
  }
}

interface AnthropicMessage {
  id?: string;
  content?: { type: string; text?: string }[];
  stop_reason?: string | null;
  usage?: AnthropicUsage;
}

export interface Completed {
  completion: ChatCompletion;
  usage: Usage;
  upstreamId: string | null;
}

/** 非串流回應 → OpenAI 格式。思考區塊不對外提供，只取文字區塊。 */
export function fromAnthropicMessage(msg: AnthropicMessage, publicModel: string, id: string, created: number): Completed {
  const text = (msg.content ?? [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
  const usage = mergeUsage(ZERO_USAGE, msg.usage);
  return {
    usage,
    upstreamId: msg.id ?? null,
    completion: {
      id,
      object: "chat.completion",
      created,
      model: publicModel,
      choices: [{ index: 0, message: { role: "assistant", content: text, refusal: null }, finish_reason: toFinishReason(msg.stop_reason), logprobs: null }],
      usage: toChatUsage(usage),
    },
  };
}

// ───────────────────────── 串流 ─────────────────────────

/** 把位元組串流切成 SSE 事件的 data 內容（一個事件一個字串） */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = "";
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buf.search(/\r?\n\r?\n/)) !== -1) {
        const raw = buf.slice(0, sep);
        buf = buf.slice(sep).replace(/^\r?\n\r?\n/, "");
        const data = raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) yield data;
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

export interface StreamState {
  usage: Usage;
  upstreamId: string | null;
  /** 已送出的文字位元組數；上游中途失敗、拿不到最終用量時用來估算輸出 token */
  emittedBytes: number;
  /** 上游是否正常送完（收到 message_stop） */
  complete: boolean;
  /** 上游在串流中回報的錯誤 */
  error: { type: string; message: string } | null;
}

export const newStreamState = (): StreamState => ({ usage: ZERO_USAGE, upstreamId: null, emittedBytes: 0, complete: false, error: null });

/**
 * Anthropic 串流事件 → OpenAI chunk。state 會隨事件更新，呼叫端在串流結束後讀取用量。
 * 思考區塊（thinking_delta、signature_delta）不對外輸出。
 */
export async function* toChatChunks(
  events: AsyncIterable<string>,
  state: StreamState,
  o: { id: string; created: number; model: string; includeUsage: boolean },
): AsyncGenerator<ChatCompletionChunk> {
  const chunk = (delta: ChatCompletionChunk["choices"][0]["delta"], finish: FinishReason | null): ChatCompletionChunk => ({
    id: o.id,
    object: "chat.completion.chunk",
    created: o.created,
    model: o.model,
    choices: [{ index: 0, delta, finish_reason: finish, logprobs: null }],
    ...(o.includeUsage ? { usage: null } : {}),
  });
  let stopReason: string | null = null;

  for await (const data of events) {
    let ev: { type?: string; [k: string]: any };
    try {
      ev = JSON.parse(data);
    } catch {
      continue;
    }
    switch (ev.type) {
      case "message_start":
        state.upstreamId = ev.message?.id ?? null;
        state.usage = mergeUsage(state.usage, ev.message?.usage);
        yield chunk({ role: "assistant", content: "" }, null);
        break;
      case "content_block_delta":
        if (ev.delta?.type === "text_delta" && typeof ev.delta.text === "string" && ev.delta.text !== "") {
          state.emittedBytes += Buffer.byteLength(ev.delta.text);
          yield chunk({ content: ev.delta.text }, null);
        }
        break;
      case "message_delta":
        state.usage = mergeUsage(state.usage, ev.usage);
        if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
        break;
      case "message_stop":
        state.complete = true;
        yield chunk({}, toFinishReason(stopReason));
        if (o.includeUsage) yield { id: o.id, object: "chat.completion.chunk", created: o.created, model: o.model, choices: [], usage: toChatUsage(state.usage) };
        return;
      case "error":
        state.error = { type: String(ev.error?.type ?? "api_error"), message: String(ev.error?.message ?? "Upstream error") };
        return;
      default:
        break; // ping、content_block_start／stop 等
    }
  }
}

/** 上游中途失敗時估算輸出 token：每 2 個位元組算 1 個（保守，偏向不低估） */
export function estimateOutputTokens(state: StreamState): number {
  return Math.max(state.usage.outputTokens, Math.ceil(state.emittedBytes / 2));
}
