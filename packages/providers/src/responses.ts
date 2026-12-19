/**
 * Info: (20261219 - Luphia) OpenAI Responses API（/v1/responses）的轉接。
 *
 * OpenAI 的 GPT-6 系列在 Chat Completions 介面不接受工具呼叫（「Function tools with reasoning_effort are not supported
 * … use /v1/responses」，且不能把 reasoning_effort 設成 none；2026-12-13 實測），所以帶 tools 的請求改走 Responses API，
 * 對呼叫端仍是 Chat Completions 的格式。
 *
 * - 無狀態：store: false，不用 previous_response_id；思考內容以 include: ["reasoning.encrypted_content"] 取回加密內容，
 *   放在 reasoning_details（format: openai-responses-v1），呼叫端原樣帶回下一輪即可還原成 reasoning 輸入項目。
 * - 工具結果、圖片、結構化輸出（text.format）、tool_choice、parallel_tool_calls、reasoning_effort 都會轉換。
 * - Responses API 沒有 stop 參數：帶了也不轉發。
 */
import { ZERO_USAGE, type Usage } from "@aihub/billing";
import { capsOf, type ModelInfo } from "./catalog";
import { DEFAULT_MAX_TOKENS } from "./anthropic";
import type { CompatRequest } from "./compat";
import { dropOpenRouterFields, legacyFunctionsToTools, openaiStrictSchema, planResponseFormat, planToolChoice, readReasoningDetails, toolCallIdFor } from "./interop";
import { BadRequestError, type AssistantMessage, type ChatCompletion, type ChatCompletionChunk, type ChatCompletionRequest, type ChatMessage, type FinishReason, type ReasoningDetailOut, type ToolCall } from "./openai";

export const OPENAI_REASONING_FORMAT = "openai-responses-v1";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const present = (v: unknown) => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && v.length === 0);

/** Info: (20261219 - Luphia) 這個請求是否要改走 Responses API：OpenAI 的模型且帶了工具 */
export function wantsResponsesApi(req: ChatCompletionRequest, model: ModelInfo): boolean {
  return model.provider === "openai" && (present(req.tools) || present(req.functions));
}

type Part = { type: "input_text"; text: string } | { type: "input_image"; image_url: string } | { type: "output_text"; text: string };

function toParts(content: unknown, role: string, at: string): string | Part[] {
  if (content === undefined || content === null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) throw new BadRequestError(`${at}.content must be a string or an array.`, `${at}.content`);
  const textType = role === "assistant" ? "output_text" : "input_text";
  return content.map((p: unknown) => {
    const part = p as { type?: string; text?: unknown; image_url?: { url?: unknown } | string };
    if (part?.type === "text" && typeof part.text === "string") return { type: textType, text: part.text } as Part;
    if (part?.type === "image_url" && role !== "assistant") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      if (typeof url !== "string") throw new BadRequestError("image_url.url must be a string.", `${at}.content`);
      return { type: "input_image", image_url: url } as Part;
    }
    throw new BadRequestError(`Unsupported content part type: ${String(part?.type)}`, `${at}.content`);
  });
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((p: { type?: string; text?: unknown }) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("") : "";

/** Info: (20261219 - Luphia) 呼叫端帶回的 reasoning_details → Responses API 的 reasoning 輸入項目（只還原 OpenAI 產生、帶加密內容的部分） */
function reasoningItems(m: ChatMessage): Record<string, unknown>[] {
  const details = readReasoningDetails(m).filter((d) => d.format === OPENAI_REASONING_FORMAT);
  return details.flatMap((d) => {
    if (d.type !== "reasoning.encrypted" || typeof d.data !== "string" || typeof d.id !== "string") return [];
    const summary = details.flatMap((s) => (s.type === "reasoning.summary" && s.id === d.id ? [{ type: "summary_text", text: s.summary }] : []));
    return [{ type: "reasoning", id: d.id, encrypted_content: d.data, summary }];
  });
}

/** Info: (20261219 - Luphia) Chat Completions 的請求 → Responses API 的請求（欄位與 prepareCompatRequest 的回傳相同，閘道可共用計費流程） */
export function prepareResponsesRequest(raw: ChatCompletionRequest, model: ModelInfo, estimatedInputTokens: number): CompatRequest {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.messages) || raw.messages.length === 0) throw new BadRequestError("`messages` must be a non-empty array.", "messages");
  if (typeof raw.n === "number" && raw.n !== 1) throw new BadRequestError("Only n = 1 is supported.", "n");
  const caps = capsOf(model);
  const req: Record<string, unknown> = { ...raw };
  legacyFunctionsToTools(req);
  dropOpenRouterFields(req);
  // Info: (20261219 - Luphia) dropOpenRouterFields 會把 reasoning.effort 搬到 reasoning_effort
  const effort = typeof req.reasoning_effort === "string" ? req.reasoning_effort : undefined;

  const input: Record<string, unknown>[] = [];
  (req.messages as ChatMessage[]).forEach((m, i) => {
    const at = `messages[${i}]`;
    if (!isObj(m)) throw new BadRequestError(`${at} must be an object.`, at);
    if (m.role === "tool") {
      if (typeof m.tool_call_id !== "string" || m.tool_call_id === "") throw new BadRequestError("Tool messages need `tool_call_id`.", `${at}.tool_call_id`);
      input.push({ type: "function_call_output", call_id: toolCallIdFor("compat", m.tool_call_id), output: textOf(m.content) });
      return;
    }
    if (m.role === "system" || m.role === "developer" || m.role === "user") {
      input.push({ role: m.role, content: toParts(m.content, m.role, at) });
      return;
    }
    if (m.role !== "assistant") throw new BadRequestError(`Unknown role: ${String(m.role)}`, `${at}.role`);
    input.push(...reasoningItems(m));
    const text = toParts(m.content, "assistant", at);
    if (text !== "" && !(Array.isArray(text) && text.length === 0)) input.push({ role: "assistant", content: text });
    if (Array.isArray(m.tool_calls)) {
      m.tool_calls.forEach((c: unknown, j: number) => {
        const call = c as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        if (!isObj(call) || !isObj(call.function) || typeof call.function.name !== "string") throw new BadRequestError("Each tool call needs `id` and `function.name`.", `${at}.tool_calls[${j}]`);
        const args = call.function.arguments;
        input.push({ type: "function_call", call_id: toolCallIdFor("compat", call.id), name: call.function.name, arguments: typeof args === "string" ? args || "{}" : JSON.stringify(args ?? {}) });
      });
    }
  });

  const body: Record<string, unknown> = { model: model.upstreamId, input, store: false, include: ["reasoning.encrypted_content"] };

  // Info: (20261219 - Luphia) 工具：Responses API 的 function 工具是扁平的；strict 預設為 true，這裡一律明確設定，避免非 strict 的 schema 被拒絕
  const tools = Array.isArray(req.tools) ? (req.tools as unknown[]) : [];
  if (tools.length && !caps.tools) throw new BadRequestError(`The model \`${model.id}\` does not support tool calling.`, "tools");
  if (tools.length) {
    body.tools = tools.map((t, i) => {
      const at = `tools[${i}]`;
      if (!isObj(t) || t.type !== "function") throw new BadRequestError("Only tools of type `function` are supported.", `${at}.type`);
      const f = t.function;
      if (!isObj(f) || typeof f.name !== "string" || f.name === "") throw new BadRequestError("Each tool needs `function.name`.", `${at}.function.name`);
      const strict = f.strict === true;
      const parameters = isObj(f.parameters) ? f.parameters : { type: "object", properties: {} };
      return {
        type: "function",
        name: f.name,
        ...(typeof f.description === "string" ? { description: f.description } : {}),
        parameters: strict ? openaiStrictSchema(parameters, `${at}.function.parameters`) : parameters,
        strict,
      };
    });
    const choice = planToolChoice(req.tool_choice, caps);
    if (choice !== undefined) body.tool_choice = typeof choice === "object" ? { type: "function", name: choice.function.name } : choice;
    if (typeof req.parallel_tool_calls === "boolean" && caps.parallelToolCalls) body.parallel_tool_calls = req.parallel_tool_calls;
  }

  // Info: (20261219 - Luphia) 結構化輸出
  const format = planResponseFormat(req.response_format, caps, true);
  if (format.send) {
    const send = format.send as { type: string; json_schema?: { name?: unknown; schema?: unknown; strict?: unknown; description?: unknown } };
    if (send.type === "json_schema" && send.json_schema) {
      const js = send.json_schema;
      const strict = js.strict === true;
      body.text = {
        format: {
          type: "json_schema",
          name: typeof js.name === "string" ? js.name : "response",
          ...(typeof js.description === "string" ? { description: js.description } : {}),
          schema: strict ? openaiStrictSchema(js.schema, "response_format.json_schema.schema") : js.schema,
          strict,
        },
      };
    } else body.text = { format: { type: "json_object" } };
  }
  if (format.instruction) input.unshift({ role: "developer", content: format.instruction });

  if (effort) body.reasoning = { effort };
  for (const k of ["temperature", "top_p", "metadata", "safety_identifier", "prompt_cache_key", "user"]) if (req[k] !== undefined && req[k] !== null) body[k] = req[k];

  const explicitParam = present(req.max_completion_tokens) ? "max_completion_tokens" : present(req.max_tokens) ? "max_tokens" : null;
  const requested = explicitParam ? req[explicitParam] : null;
  if (explicitParam && (!Number.isInteger(requested) || (requested as number) < 1)) throw new BadRequestError("`max_tokens` must be a positive integer.", explicitParam);
  const maxTokens = Math.min(explicitParam ? (requested as number) : DEFAULT_MAX_TOKENS, model.maxOutputTokens ?? Infinity);
  body.max_output_tokens = maxTokens;

  const stream = req.stream === true;
  if (stream) body.stream = true;
  const includeUsage = Boolean((req.stream_options as { include_usage?: boolean } | undefined)?.include_usage);
  return { body, stream, includeUsage, maxTokensParam: "max_output_tokens", maxTokens, maxTokensExplicit: explicitParam !== null, estimatedInputTokens };
}

// Info: (20261219 - Luphia) ───────────────────────── 回應 ─────────────────────────

interface ResponsesUsage {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: { cached_tokens?: number } | null;
}

const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Info: (20261219 - Luphia) Responses API 的用量 → 計費用量（output_tokens 已包含思考 token） */
export function parseResponsesUsage(u: ResponsesUsage | null | undefined): Usage | null {
  if (!u || typeof u.input_tokens !== "number" || typeof u.output_tokens !== "number") return null;
  const input = int(u.input_tokens);
  const cached = Math.min(input, int(u.input_tokens_details?.cached_tokens));
  return { ...ZERO_USAGE, inputTokens: input - cached, outputTokens: int(u.output_tokens), cacheReadTokens: cached };
}

const chatUsage = (u: Usage) => {
  const prompt = u.inputTokens + u.cacheReadTokens;
  return { prompt_tokens: prompt, completion_tokens: u.outputTokens, total_tokens: prompt + u.outputTokens, prompt_tokens_details: { cached_tokens: u.cacheReadTokens } };
};

interface ResponsesItem {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  encrypted_content?: string | null;
  summary?: { type?: string; text?: string }[];
  content?: { type?: string; text?: string; refusal?: string }[];
}

interface ResponsesResult {
  id?: string;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: ResponsesItem[];
  usage?: ResponsesUsage;
}

function finishOf(r: ResponsesResult, hasTools: boolean): FinishReason {
  if (r.status === "incomplete") return r.incomplete_details?.reason === "content_filter" ? "content_filter" : "length";
  return hasTools ? "tool_calls" : "stop";
}

/** Info: (20261219 - Luphia) reasoning 輸出項目 → reasoning_details（加密內容與摘要） */
function detailsOf(item: ResponsesItem, index: number): ReasoningDetailOut[] {
  const out: ReasoningDetailOut[] = [];
  const summary = (item.summary ?? []).map((s) => s.text ?? "").join("");
  if (summary) out.push({ type: "reasoning.summary", summary, id: item.id, format: OPENAI_REASONING_FORMAT, index });
  if (typeof item.encrypted_content === "string" && item.id) out.push({ type: "reasoning.encrypted", data: item.encrypted_content, id: item.id, format: OPENAI_REASONING_FORMAT, index });
  return out;
}

/** Info: (20261219 - Luphia) 非串流的 Responses API 回應 → Chat Completions 格式 */
export function fromResponsesResult(r: ResponsesResult, publicModel: string, id: string, created: number): { completion: ChatCompletion; usage: Usage; upstreamId: string | null } | null {
  const usage = parseResponsesUsage(r.usage);
  if (!usage || !Array.isArray(r.output)) return null;
  let text = "";
  let reasoning = "";
  const toolCalls: ToolCall[] = [];
  const details: ReasoningDetailOut[] = [];
  r.output.forEach((item, index) => {
    if (item.type === "message") for (const c of item.content ?? []) if (c.type === "output_text" && typeof c.text === "string") text += c.text;
    if (item.type === "function_call" && typeof item.name === "string") toolCalls.push({ id: String(item.call_id ?? item.id), type: "function", function: { name: item.name, arguments: item.arguments || "{}" } });
    if (item.type === "reasoning") {
      reasoning += (item.summary ?? []).map((s) => s.text ?? "").join("");
      details.push(...detailsOf(item, index));
    }
  });
  const message: AssistantMessage = { role: "assistant", content: text === "" && toolCalls.length ? null : text, refusal: null };
  if (toolCalls.length) message.tool_calls = toolCalls;
  if (reasoning) message.reasoning = reasoning;
  if (details.length) message.reasoning_details = details;
  return {
    usage,
    upstreamId: r.id ?? null,
    completion: { id, object: "chat.completion", created, model: publicModel, choices: [{ index: 0, message, finish_reason: finishOf(r, toolCalls.length > 0), logprobs: null }], usage: chatUsage(usage) },
  };
}

// Info: (20261219 - Luphia) ───────────────────────── 串流 ─────────────────────────

export interface ResponsesStreamState {
  usage: Usage | null;
  upstreamId: string | null;
  emittedBytes: number;
  /** Info: (20261219 - Luphia) 收到 response.completed 或 response.incomplete */
  finished: boolean;
  error: { type: string; message: string } | null;
  /** Info: (20261219 - Luphia) 轉成 Chat Completions 後的結束原因 */
  finishReason: string | null;
  sawText: boolean;
  sawTools: boolean;
}

export const newResponsesStreamState = (): ResponsesStreamState => ({ usage: null, upstreamId: null, emittedBytes: 0, finished: false, error: null, finishReason: null, sawText: false, sawTools: false });

/** Info: (20261219 - Luphia) Responses API 的串流事件 → Chat Completions 的 chunk */
export async function* responsesToChatChunks(
  events: AsyncIterable<string>,
  state: ResponsesStreamState,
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
  /** Info: (20261219 - Luphia) 輸出項目的位置 → 工具呼叫的序號 */
  const tools = new Map<number, number>();
  let started = false;

  for await (const data of events) {
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(data);
    } catch {
      continue;
    }
    switch (ev.type) {
      case "response.created":
        state.upstreamId = ev.response?.id ?? null;
        if (!started) {
          started = true;
          yield chunk({ role: "assistant", content: "" }, null);
        }
        break;
      case "response.output_item.added": {
        const item = ev.item as ResponsesItem | undefined;
        if (item?.type === "function_call") {
          state.sawTools = true;
          const n = tools.size;
          tools.set(Number(ev.output_index), n);
          state.emittedBytes += Buffer.byteLength(item.name ?? "");
          yield chunk({ tool_calls: [{ index: n, id: String(item.call_id ?? item.id), type: "function", function: { name: String(item.name ?? ""), arguments: "" } }] }, null);
        }
        break;
      }
      case "response.function_call_arguments.delta": {
        const n = tools.get(Number(ev.output_index));
        if (n === undefined || typeof ev.delta !== "string" || ev.delta === "") break;
        state.emittedBytes += Buffer.byteLength(ev.delta);
        yield chunk({ tool_calls: [{ index: n, function: { arguments: ev.delta } }] }, null);
        break;
      }
      case "response.output_text.delta":
        if (typeof ev.delta === "string" && ev.delta !== "") {
          state.emittedBytes += Buffer.byteLength(ev.delta);
          if (ev.delta.trim() !== "") state.sawText = true;
          yield chunk({ content: ev.delta }, null);
        }
        break;
      case "response.reasoning_summary_text.delta":
        if (typeof ev.delta === "string" && ev.delta !== "") {
          state.emittedBytes += Buffer.byteLength(ev.delta);
          yield chunk({ reasoning: ev.delta }, null);
        }
        break;
      case "response.output_item.done": {
        // Info: (20261219 - Luphia) 思考項目的加密內容在 done 事件才完整
        const item = ev.item as ResponsesItem | undefined;
        if (item?.type === "reasoning") {
          const details = detailsOf(item, Number(ev.output_index));
          if (details.length) yield chunk({ reasoning_details: details }, null);
        }
        break;
      }
      case "response.completed":
      case "response.incomplete": {
        const r = (ev.response ?? {}) as ResponsesResult;
        state.usage = parseResponsesUsage(r.usage);
        state.finished = true;
        state.finishReason = finishOf(r, tools.size > 0);
        yield chunk({}, state.finishReason as FinishReason);
        if (o.includeUsage && state.usage) yield { id: o.id, object: "chat.completion.chunk", created: o.created, model: o.model, choices: [], usage: chatUsage(state.usage) };
        return;
      }
      case "response.failed": {
        const e = ev.response?.error;
        state.error = { type: String(e?.code ?? "upstream_error"), message: String(e?.message ?? "Upstream error") };
        return;
      }
      case "error":
        state.error = { type: String(ev.code ?? ev.error?.code ?? "upstream_error"), message: String(ev.message ?? ev.error?.message ?? "Upstream error") };
        return;
      default:
        break;
    }
  }
}
