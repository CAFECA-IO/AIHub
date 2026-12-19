/**
 * Info: (20261219 - Luphia) OpenAI Chat Completions ↔ Anthropic Messages API 的轉換。
 *
 * 支援：文字與圖片輸入、system 訊息、stop、max_tokens、串流、工具呼叫（含平行呼叫、舊版 functions）、
 * response_format（json_schema 走 output_config.format；json_object 以 system 說明盡力而為）、
 * 思考內容（以 reasoning／reasoning_details 對外提供，呼叫端帶回後還原成 thinking 區塊）。
 * 明確回 400 而不是默默忽略：n > 1、logprobs、音訊、預測輸出、內建搜尋。
 * 取樣參數（temperature、top_p 等）會被略過：Claude 5.5 系列收到這些參數會回錯誤。
 */
import { ZERO_USAGE, promptTokens, type Usage } from "@aihub/billing";
import { capsOf, type ModelInfo } from "./catalog";
import {
  ANTHROPIC_REASONING_FORMAT,
  anthropicToolName,
  planResponseFormat,
  planToolChoice,
  readReasoningDetails,
  strictObjectSchema,
  toolCallIdFor,
  toolNameMap,
} from "./interop";
import {
  BadRequestError,
  type AssistantMessage,
  type ChatCompletion,
  type ChatCompletionChunk,
  type ChatCompletionRequest,
  type ChatMessage,
  type ChatUsage,
  type ContentPart,
  type FinishReason,
  type ReasoningDetailOut,
  type ToolCall,
} from "./openai";

export const ANTHROPIC_VERSION = "2023-06-01";
/** Info: (20261219 - Luphia) 呼叫端沒有指定 max_tokens 時的預設值。Claude 5.5 系列的思考 token 也算在 max_tokens 內，設太小容易被截斷。 */
export const DEFAULT_MAX_TOKENS = 16_000;
/** Info: (20261219 - Luphia) 預估輸入 token 時每張圖片的估計值（實際依解析度而定，這裡取保守值） */
const IMAGE_TOKEN_ESTIMATE = 5_000;

type MediaBlock = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } };

type AnthropicBlock =
  | MediaBlock
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string | MediaBlock[] }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
  strict?: boolean;
}

export type AnthropicToolChoice = { type: "auto" | "any" | "none"; disable_parallel_tool_use?: boolean } | { type: "tool"; name: string; disable_parallel_tool_use?: boolean };

export interface AnthropicRequest {
  model: string;
  max_tokens: number;
  messages: { role: "user" | "assistant"; content: AnthropicBlock[] }[];
  system?: string;
  stop_sequences?: string[];
  stream?: boolean;
  tools?: AnthropicTool[];
  tool_choice?: AnthropicToolChoice;
  output_config?: { format: { type: "json_schema"; schema: Record<string, unknown> } };
}

export interface Translated {
  body: AnthropicRequest;
  /** Info: (20261219 - Luphia) 呼叫端是否自己指定了 max_tokens */
  maxTokensExplicit: boolean;
  /** Info: (20261219 - Luphia) 輸入 token 的保守估計，用來預扣額度 */
  estimatedInputTokens: number;
  /** Info: (20261219 - Luphia) 送給上游的工具名稱 → 呼叫端的原名（名稱不合 Anthropic 格式時會被換掉） */
  toolNames: Map<string, string>;
}

const UNSUPPORTED: Record<string, string> = {
  logprobs: "logprobs is not supported.",
  top_logprobs: "logprobs is not supported.",
  audio: "Audio output is not supported.",
  prediction: "Predicted outputs are not supported.",
  web_search_options: "Web search is not supported.",
};

const present = (v: unknown): boolean => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && v.length === 0);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Info: (20261219 - Luphia) OpenAI 的 tools（或舊版 functions）→ Anthropic 的 tools */
function toAnthropicTools(req: ChatCompletionRequest): { tools: AnthropicTool[]; names: string[] } | null {
  const raw = present(req.tools) ? req.tools : present(req.functions) ? (req.functions as unknown[]).map((f) => ({ type: "function", function: f })) : null;
  if (!raw) return null;
  const param = present(req.tools) ? "tools" : "functions";
  if (!Array.isArray(raw)) throw new BadRequestError(`\`${param}\` must be an array.`, param);
  const names: string[] = [];
  const tools = raw.map((t, i) => {
    const at = `${param}[${i}]`;
    if (!isObj(t) || t.type !== "function") throw new BadRequestError("Only tools of type `function` are supported.", `${at}.type`);
    const f = t.function;
    if (!isObj(f) || typeof f.name !== "string" || f.name === "") throw new BadRequestError("Each tool needs `function.name`.", `${at}.function.name`);
    let schema: Record<string, unknown> = isObj(f.parameters) ? { ...f.parameters } : { type: "object", properties: {} };
    if (schema.type === undefined) schema.type = "object";
    if (schema.type !== "object") throw new BadRequestError("`function.parameters` must be an object schema.", `${at}.function.parameters`);
    const strict = f.strict === true;
    if (strict) schema = strictObjectSchema(schema, `${at}.function.parameters`);
    names.push(f.name);
    const tool: AnthropicTool = { name: anthropicToolName(f.name), input_schema: schema };
    if (typeof f.description === "string" && f.description !== "") tool.description = f.description;
    if (strict) tool.strict = true;
    return tool;
  });
  if (new Set(tools.map((t) => t.name)).size !== tools.length) throw new BadRequestError("Tool names must be unique.", param);
  return { tools, names };
}

/** Info: (20261219 - Luphia) OpenAI 工具呼叫的 arguments（JSON 字串）→ Anthropic 的 input 物件 */
function parseArguments(args: unknown, at: string): unknown {
  if (args === undefined || args === null || args === "") return {};
  if (isObj(args)) return args;
  if (typeof args !== "string") throw new BadRequestError("`function.arguments` must be a JSON string.", at);
  try {
    const v = JSON.parse(args);
    return isObj(v) ? v : { value: v };
  } catch {
    throw new BadRequestError("`function.arguments` is not valid JSON.", at);
  }
}

/** Info: (20261219 - Luphia) 呼叫端帶回的 reasoning_details → Anthropic 的 thinking 區塊（只還原 Anthropic 產生、帶簽章的部分） */
function thinkingBlocks(m: ChatMessage): AnthropicBlock[] {
  const out: AnthropicBlock[] = [];
  for (const d of readReasoningDetails(m)) {
    if (d.format !== ANTHROPIC_REASONING_FORMAT) continue;
    if (d.type === "reasoning.text" && typeof d.signature === "string" && d.signature !== "") out.push({ type: "thinking", thinking: typeof d.text === "string" ? d.text : "", signature: d.signature });
    else if (d.type === "reasoning.encrypted" && typeof d.data === "string") out.push({ type: "redacted_thinking", data: d.data });
  }
  return out;
}

export function toAnthropicRequest(req: ChatCompletionRequest, model: ModelInfo): Translated {
  if (!req || typeof req !== "object" || !Array.isArray(req.messages)) throw new BadRequestError("`messages` must be an array.", "messages");
  for (const [param, message] of Object.entries(UNSUPPORTED)) {
    if (present(req[param])) throw new BadRequestError(message, param);
  }
  if (typeof req.n === "number" && req.n !== 1) throw new BadRequestError("Only n = 1 is supported.", "n");
  const modalities = req.modalities;
  if (Array.isArray(modalities) && modalities.some((m) => m !== "text")) throw new BadRequestError("Only text output is supported.", "modalities");
  const caps = capsOf(model);

  // Info: (20261219 - Luphia) ── 工具 ──
  const translatedTools = toAnthropicTools(req);
  if (translatedTools && !caps.tools) throw new BadRequestError(`The model \`${model.id}\` does not support tool calling.`, "tools");
  const toolNames = toolNameMap(translatedTools?.names ?? []);

  // Info: (20261219 - Luphia) ── 結構化輸出 ──
  const format = planResponseFormat(req.response_format, caps, false);

  const system: string[] = [];
  const messages: AnthropicRequest["messages"] = [];
  // Info: (20261219 - Luphia) 舊版 function_call 沒有 ID：依序配對 role: "function" 的結果
  const pendingFunctions: { id: string; name: string }[] = [];
  let legacyCount = 0;

  const push = (role: "user" | "assistant", blocks: AnthropicBlock[]) => {
    if (blocks.length === 0) return; // Info: (20261219 - Luphia) 空訊息直接略過，Anthropic 不接受空內容
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };

  req.messages.forEach((m, i) => {
    const at = `messages[${i}]`;
    if (!m || typeof m !== "object") throw new BadRequestError(`${at} must be an object.`, at);

    if (m.role === "system" || m.role === "developer") {
      for (const b of toBlocks(m.content, at)) {
        if (b.type !== "text") throw new BadRequestError("System messages must be text.", at);
        system.push(b.text);
      }
      return;
    }

    if (m.role === "tool" || m.role === "function") {
      let id: string;
      if (m.role === "tool") {
        if (typeof m.tool_call_id !== "string" || m.tool_call_id === "") throw new BadRequestError("Tool messages need `tool_call_id`.", `${at}.tool_call_id`);
        id = toolCallIdFor("anthropic", m.tool_call_id);
      } else {
        const k = pendingFunctions.findLastIndex((p) => p.name === m.name);
        if (k === -1) throw new BadRequestError("A `function` message must follow an assistant `function_call` with the same name.", at);
        id = pendingFunctions.splice(k, 1)[0]!.id;
      }
      const blocks = toBlocks(m.content, at);
      const content = blocks.length === 0 ? "" : blocks.every((b) => b.type === "text") ? blocks.map((b) => (b as { text: string }).text).join("") : blocks;
      push("user", [{ type: "tool_result", tool_use_id: id, content }]);
      return;
    }

    if (m.role === "user") {
      push("user", toBlocks(m.content, at));
      return;
    }

    if (m.role !== "assistant") throw new BadRequestError(`Unknown role: ${String(m.role)}`, `${at}.role`);
    const text = toBlocks(m.content, at);
    if (text.some((b) => b.type !== "text")) throw new BadRequestError("Assistant messages must be text.", at);
    const blocks: AnthropicBlock[] = [...thinkingBlocks(m), ...text];
    const calls = m.tool_calls;
    if (present(calls)) {
      if (!Array.isArray(calls)) throw new BadRequestError("`tool_calls` must be an array.", `${at}.tool_calls`);
      calls.forEach((c, j) => {
        const cat = `${at}.tool_calls[${j}]`;
        const f = isObj(c) ? c.function : undefined;
        if (!isObj(c) || !isObj(f) || typeof f.name !== "string") throw new BadRequestError("Each tool call needs `id` and `function.name`.", cat);
        blocks.push({ type: "tool_use", id: toolCallIdFor("anthropic", c.id), name: anthropicToolName(f.name), input: parseArguments(f.arguments, `${cat}.function.arguments`) });
      });
    }
    if (isObj(m.function_call) && typeof m.function_call.name === "string") {
      const id = `call_fn_${legacyCount++}`;
      pendingFunctions.push({ id, name: m.function_call.name });
      blocks.push({ type: "tool_use", id, name: anthropicToolName(m.function_call.name), input: parseArguments(m.function_call.arguments, `${at}.function_call.arguments`) });
    }
    // Info: (20261219 - Luphia) 只有思考區塊、沒有其他內容的訊息不送（Anthropic 不接受以思考區塊結尾的 assistant 訊息）
    if (blocks.every((b) => b.type === "thinking" || b.type === "redacted_thinking")) return;
    push("assistant", blocks);
  });

  if (messages.length === 0) throw new BadRequestError("At least one user message is required.", "messages");
  if (messages[0]!.role !== "user") throw new BadRequestError("The first non-system message must be from the user.", "messages");
  // Info: (20261219 - Luphia) Anthropic 要求工具結果排在 user 訊息的最前面
  for (const m of messages) {
    if (m.role === "user") m.content.sort((a, b) => Number(b.type === "tool_result") - Number(a.type === "tool_result"));
  }

  if (format.instruction) system.push(format.instruction);
  const systemText = system.join("\n\n");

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
  if (format.schema) body.output_config = { format: { type: "json_schema", schema: strictObjectSchema(format.schema, "response_format.json_schema.schema") } };

  if (translatedTools) {
    body.tools = translatedTools.tools;
    const choice = planToolChoice(req.tool_choice ?? (present(req.tools) ? undefined : req.function_call), caps);
    const noParallel = req.parallel_tool_calls === false && caps.parallelToolCalls;
    let tc: AnthropicToolChoice | undefined;
    if (choice === "none") tc = { type: "none" };
    else if (choice === "required") tc = { type: "any" };
    else if (typeof choice === "object") {
      const name = anthropicToolName(choice.function.name);
      if (!toolNames.has(name)) throw new BadRequestError(`\`tool_choice\` names an unknown tool: ${choice.function.name}`, "tool_choice");
      tc = { type: "tool", name };
    } else if (choice === "auto" || noParallel) tc = { type: "auto" };
    if (tc && noParallel && tc.type !== "none") tc.disable_parallel_tool_use = true;
    if (tc) body.tool_choice = tc;
  }

  // Info: (20261219 - Luphia) 保守估計：文字每 2 個 UTF-8 位元組算 1 個 token；工具定義、工具呼叫與結果以 JSON 長度計；另加每則訊息的固定開銷
  let bytes = Buffer.byteLength(systemText);
  let images = 0;
  for (const m of messages) {
    for (const b of m.content) {
      if (b.type === "text") bytes += Buffer.byteLength(b.text);
      else if (b.type === "image") images += 1;
      else bytes += Buffer.byteLength(JSON.stringify(b));
    }
  }
  if (body.tools) bytes += Buffer.byteLength(JSON.stringify(body.tools));
  if (body.output_config) bytes += Buffer.byteLength(JSON.stringify(body.output_config));
  const estimatedInputTokens = Math.ceil(bytes / 2) + images * IMAGE_TOKEN_ESTIMATE + messages.length * 8 + 32 + (body.tools ? 512 : 0);
  return { body, maxTokensExplicit, estimatedInputTokens, toolNames };
}

function toBlocks(content: unknown, at: string): MediaBlock[] {
  if (content === undefined || content === null) return [];
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
  if (!Array.isArray(content)) throw new BadRequestError(`${at}.content must be a string or an array.`, `${at}.content`);
  const out: MediaBlock[] = [];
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

// Info: (20261219 - Luphia) ───────────────────────── 回應 ─────────────────────────

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
}

/** Info: (20261219 - Luphia) 把上游的 usage 併入目前的用量；串流時後到的事件只會帶部分欄位 */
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
    // Info: (20261219 - Luphia) 沒有細分時全部視為 5 分鐘快取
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
    case "tool_use":
      return "tool_calls";
    default:
      return "stop";
  }
}

interface AnthropicMessage {
  id?: string;
  content?: { type: string; text?: string; thinking?: string; signature?: string; data?: string; id?: string; name?: string; input?: unknown }[];
  stop_reason?: string | null;
  usage?: AnthropicUsage;
}

export interface Completed {
  completion: ChatCompletion;
  usage: Usage;
  upstreamId: string | null;
}

/**
 * Info: (20261219 - Luphia) 非串流回應 → OpenAI 格式。
 * 工具呼叫放在 tool_calls（名稱換回呼叫端的原名）；思考內容放在 reasoning 與 reasoning_details，
 * 呼叫端在下一輪把整則 assistant 訊息原樣帶回，就能還原成帶簽章的 thinking 區塊。
 */
export function fromAnthropicMessage(msg: AnthropicMessage, publicModel: string, id: string, created: number, toolNames: Map<string, string> = new Map()): Completed {
  let text = "";
  let reasoning = "";
  const toolCalls: ToolCall[] = [];
  const details: ReasoningDetailOut[] = [];
  (msg.content ?? []).forEach((b, index) => {
    if (b.type === "text" && typeof b.text === "string") text += b.text;
    else if (b.type === "tool_use" && typeof b.name === "string") {
      toolCalls.push({ id: String(b.id ?? `call_${index}`), type: "function", function: { name: toolNames.get(b.name) ?? b.name, arguments: JSON.stringify(b.input ?? {}) } });
    } else if (b.type === "thinking") {
      const t = typeof b.thinking === "string" ? b.thinking : "";
      reasoning += t;
      details.push({ type: "reasoning.text", text: t, ...(typeof b.signature === "string" ? { signature: b.signature } : {}), format: ANTHROPIC_REASONING_FORMAT, index });
    } else if (b.type === "redacted_thinking" && typeof b.data === "string") {
      details.push({ type: "reasoning.encrypted", data: b.data, format: ANTHROPIC_REASONING_FORMAT, index });
    }
  });
  const usage = mergeUsage(ZERO_USAGE, msg.usage);
  const message: AssistantMessage = { role: "assistant", content: text === "" && toolCalls.length ? null : text, refusal: null };
  if (toolCalls.length) message.tool_calls = toolCalls;
  if (reasoning) message.reasoning = reasoning;
  if (details.length) message.reasoning_details = details;
  return {
    usage,
    upstreamId: msg.id ?? null,
    completion: {
      id,
      object: "chat.completion",
      created,
      model: publicModel,
      choices: [{ index: 0, message, finish_reason: toFinishReason(msg.stop_reason), logprobs: null }],
      usage: toChatUsage(usage),
    },
  };
}

// Info: (20261219 - Luphia) ───────────────────────── 串流 ─────────────────────────

/** Info: (20261219 - Luphia) 把位元組串流切成 SSE 事件的 data 內容（一個事件一個字串） */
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
  /** Info: (20261219 - Luphia) 已送出的文字位元組數；上游中途失敗、拿不到最終用量時用來估算輸出 token */
  emittedBytes: number;
  /** Info: (20261219 - Luphia) 上游是否正常送完（收到 message_stop） */
  complete: boolean;
  /** Info: (20261219 - Luphia) 上游在串流中回報的錯誤 */
  error: { type: string; message: string } | null;
  /** Info: (20261219 - Luphia) 上游的結束原因（stop_reason） */
  stopReason: string | null;
  /** Info: (20261219 - Luphia) 是否送出過非空白文字、工具呼叫（用來判斷空回應） */
  sawText: boolean;
  sawTools: boolean;
}

export const newStreamState = (): StreamState => ({ usage: ZERO_USAGE, upstreamId: null, emittedBytes: 0, complete: false, error: null, stopReason: null, sawText: false, sawTools: false });

/**
 * Info: (20261219 - Luphia) Anthropic 串流事件 → OpenAI chunk。state 會隨事件更新，呼叫端在串流結束後讀取用量。
 * 工具呼叫以 tool_calls 片段送出（依 index 接起來）；思考內容以 reasoning 與 reasoning_details 片段送出，
 * reasoning_details 的 index 是上游內容區塊的位置，呼叫端依 index 把文字與簽章接起來。
 */
export async function* toChatChunks(
  events: AsyncIterable<string>,
  state: StreamState,
  o: { id: string; created: number; model: string; includeUsage: boolean; toolNames?: Map<string, string> },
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
  /** Info: (20261219 - Luphia) 上游內容區塊 index → 工具呼叫的序號，以及是否已送出參數 */
  const tools = new Map<number, { n: number; args: boolean }>();
  const fmt = ANTHROPIC_REASONING_FORMAT;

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
      case "content_block_start": {
        const b = ev.content_block;
        const index = Number(ev.index);
        if (b?.type === "tool_use") {
          state.sawTools = true;
          const n = tools.size;
          tools.set(index, { n, args: false });
          const name = String(b.name ?? "");
          state.emittedBytes += Buffer.byteLength(name);
          yield chunk({ tool_calls: [{ index: n, id: String(b.id ?? `call_${index}`), type: "function", function: { name: o.toolNames?.get(name) ?? name, arguments: "" } }] }, null);
        } else if (b?.type === "redacted_thinking" && typeof b.data === "string") {
          yield chunk({ reasoning_details: [{ type: "reasoning.encrypted", data: b.data, format: fmt, index }] }, null);
        }
        break;
      }
      case "content_block_delta": {
        const d = ev.delta;
        const index = Number(ev.index);
        if (d?.type === "text_delta" && typeof d.text === "string" && d.text !== "") {
          state.emittedBytes += Buffer.byteLength(d.text);
          if (d.text.trim() !== "") state.sawText = true;
          yield chunk({ content: d.text }, null);
        } else if (d?.type === "input_json_delta" && typeof d.partial_json === "string" && d.partial_json !== "") {
          const t = tools.get(index);
          if (!t) break;
          t.args = true;
          state.emittedBytes += Buffer.byteLength(d.partial_json);
          yield chunk({ tool_calls: [{ index: t.n, function: { arguments: d.partial_json } }] }, null);
        } else if (d?.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking !== "") {
          state.emittedBytes += Buffer.byteLength(d.thinking);
          yield chunk({ reasoning: d.thinking, reasoning_details: [{ type: "reasoning.text", text: d.thinking, format: fmt, index }] }, null);
        } else if (d?.type === "signature_delta" && typeof d.signature === "string") {
          yield chunk({ reasoning_details: [{ type: "reasoning.text", signature: d.signature, format: fmt, index }] }, null);
        }
        break;
      }
      case "content_block_stop": {
        // Info: (20261219 - Luphia) 沒有參數的工具呼叫上游不會送參數片段；補上 "{}"，呼叫端才能直接 JSON.parse
        const t = tools.get(Number(ev.index));
        if (t && !t.args) {
          t.args = true;
          yield chunk({ tool_calls: [{ index: t.n, function: { arguments: "{}" } }] }, null);
        }
        break;
      }
      case "message_delta":
        state.usage = mergeUsage(state.usage, ev.usage);
        if (ev.delta?.stop_reason) stopReason = state.stopReason = ev.delta.stop_reason;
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
        break; // Info: (20261219 - Luphia) ping 等
    }
  }
}

/** Info: (20261219 - Luphia) 上游中途失敗時估算輸出 token：每 2 個位元組算 1 個（保守，偏向不低估） */
export function estimateOutputTokens(state: StreamState): number {
  return Math.max(state.usage.outputTokens, Math.ceil(state.emittedBytes / 2));
}
