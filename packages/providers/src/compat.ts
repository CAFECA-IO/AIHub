/**
 * Info: (20261219 - Luphia) OpenAI 相容上游（OpenAI、Gemini、Grok、DeepSeek、Qwen、Kimi）：
 * /v1/chat/completions 的請求大致原樣轉給上游，另外做這些調整：
 * - 換模型代號、補上輸出上限與用量回報
 * - 對話歷史整理成這家上游接受的格式（別家的工具呼叫 ID、思考簽章、思考內容，見 interop.ts）
 * - 依模型能力調整 tool_choice、parallel_tool_calls、response_format
 * - 舊版 functions 轉成 tools；OpenRouter 專屬欄位拿掉
 */
import { ZERO_USAGE, type Usage } from "@aihub/billing";
import { DEFAULT_MAX_TOKENS } from "./anthropic";
import { capsOf, type ModelInfo } from "./catalog";
import { dropOpenRouterFields, inlineSchemaRefs, legacyFunctionsToTools, normalizeCompatMessages, normalizeToolChoice, openaiStrictSchema, planResponseFormat, planToolChoice } from "./interop";
import { BadRequestError, type ChatCompletionRequest } from "./openai";

/** Info: (20261219 - Luphia) 一張圖片的保守估計；實際依解析度而定 */
const IMAGE_TOKEN_ESTIMATE = 5_000;

const present = (v: unknown) => v !== undefined && v !== null && v !== false;

/**
 * Info: (20261219 - Luphia) 會讓上游另外收費、或改用另一張價目表的選項，目前的計費無法涵蓋，一律拒絕：
 * 加速／優先層級、上游代為執行的搜尋、語音輸出。
 */
const BLOCKED: Record<string, string> = {
  service_tier: "Service tiers are not supported: they are billed at different rates.",
  web_search_options: "Provider-side web search is not supported.",
  search_parameters: "Provider-side search is not supported.",
  enable_search: "Provider-side search is not supported.",
  audio: "Audio output is not supported.",
  prediction: "Predicted outputs are not supported.",
  prompt_cache_retention: "Extended prompt cache retention is not supported.",
};

export interface CompatRequest {
  body: Record<string, unknown>;
  stream: boolean;
  /** Info: (20261219 - Luphia) 呼叫端是否要求在串流結尾附上用量 */
  includeUsage: boolean;
  /** Info: (20261219 - Luphia) 送給上游的輸出上限欄位名稱 */
  maxTokensParam: string;
  maxTokens: number;
  maxTokensExplicit: boolean;
  estimatedInputTokens: number;
}

// Info: (20270101 - Luphia) Strata 對未宣告的工具會退回自動選擇。派送前拒絕無法保證的要求，避免浪費槽位。
function locutusToolChoice(body: Record<string, unknown>, caps: ReturnType<typeof capsOf>) {
  const raw = body.tool_choice;
  if (raw && typeof raw === "object" && "type" in raw && raw.type !== "function") {
    throw new BadRequestError("Only function tool_choice is supported on Locutus.", "tool_choice.type");
  }
  if (body.parallel_tool_calls != null && typeof body.parallel_tool_calls !== "boolean") {
    throw new BadRequestError("parallel_tool_calls must be a boolean.", "parallel_tool_calls");
  }
  const choice = normalizeToolChoice(body.tool_choice);
  const tools: unknown[] = Array.isArray(body.tools) ? body.tools : [];
  const names = tools.map((tool, i) => {
    const name = (tool as { function?: { name?: unknown } } | null)?.function?.name;
    if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
      throw new BadRequestError("A function name must contain 1–64 letters, digits, underscores or hyphens.", `tools[${i}].function.name`);
    }
    return name;
  });
  if (new Set(names).size !== names.length) throw new BadRequestError("Function names in tools must be unique.", "tools");
  if (typeof choice === "object" && !names.includes(choice.function.name)) throw new BadRequestError("The selected function must be declared in tools.", "tool_choice");
  if (choice === "required" && !names.length) throw new BadRequestError("Required tool_choice needs at least one function in tools.", "tool_choice");
  if ((choice === "required" && caps.toolChoice === "auto") || (typeof choice === "object" && caps.toolChoice !== "any")) {
    throw new BadRequestError("This Locutus model cannot enforce the requested tool_choice. Use auto or a model with verified tool selection.", "tool_choice");
  }
  if (body.parallel_tool_calls === true && names.length && !caps.parallelToolCalls) {
    throw new BadRequestError("This Locutus model has not reported support for parallel tool calls.", "parallel_tool_calls");
  }
  return choice;
}

export function prepareCompatRequest(req: ChatCompletionRequest, model: ModelInfo, maxTokensParam: string): CompatRequest {
  if (!req || typeof req !== "object" || !Array.isArray(req.messages)) throw new BadRequestError("`messages` must be an array.", "messages");
  if (req.messages.length === 0) throw new BadRequestError("At least one message is required.", "messages");
  for (const [param, message] of Object.entries(BLOCKED)) {
    if (present(req[param]) && !(param === "service_tier" && req[param] === "default")) throw new BadRequestError(message, param);
  }
  if (typeof req.n === "number" && req.n !== 1) throw new BadRequestError("Only n = 1 is supported.", "n");
  if (Array.isArray(req.modalities) && req.modalities.some((m) => m !== "text")) throw new BadRequestError("Only text output is supported.", "modalities");
  // Info: (20261219 - Luphia) 上游代為執行的內建工具（搜尋、程式執行等）按次另計；只接受由呼叫端自己執行的 function 工具
  if (present(req.tools)) {
    if (!Array.isArray(req.tools)) throw new BadRequestError("`tools` must be an array.", "tools");
    req.tools.forEach((t, i) => {
      if ((t as { type?: unknown } | null)?.type !== "function") throw new BadRequestError("Only tools of type `function` are supported.", `tools[${i}].type`);
    });
  }

  const explicitParam = present(req.max_completion_tokens) ? "max_completion_tokens" : present(req.max_tokens) ? "max_tokens" : null;
  const requested = explicitParam ? req[explicitParam] : null;
  if (explicitParam && (!Number.isInteger(requested) || (requested as number) < 1)) throw new BadRequestError("`max_tokens` must be a positive integer.", explicitParam);
  const maxTokens = Math.min(explicitParam ? (requested as number) : DEFAULT_MAX_TOKENS, model.maxOutputTokens ?? Infinity);

  const caps = capsOf(model);
  const google = model.provider === "google";
  const openai = model.provider === "openai";
  const locutus = model.provider === "locutus";
  const body: Record<string, unknown> = { ...req, model: model.upstreamId };
  legacyFunctionsToTools(body);
  dropOpenRouterFields(body);
  if (locutus && caps.reasoning && body.reasoning_effort == null) {
    const enabled = (req.reasoning as { enabled?: unknown } | undefined)?.enabled ?? req.include_reasoning;
    if (typeof enabled === "boolean") body.reasoning_effort = enabled ? "low" : "none";
  }
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (hasTools && !caps.tools) throw new BadRequestError(`The model \`${model.id}\` does not support tool calling.`, "tools");
  const choice = locutus ? locutusToolChoice(body, caps) : hasTools ? planToolChoice(body.tool_choice, caps) : undefined;
  if (hasTools) {
    if (choice === undefined) delete body.tool_choice;
    else body.tool_choice = choice;
    if (!caps.parallelToolCalls) delete body.parallel_tool_calls;
    if (google) {
      body.tools = (body.tools as { function?: { parameters?: unknown } }[]).map((t, i) =>
        t?.function?.parameters ? { ...t, function: { ...t.function, parameters: inlineSchemaRefs(t.function.parameters, `tools[${i}].function.parameters`) } } : t,
      );
    }
    if (openai) {
      body.tools = (body.tools as { function?: { parameters?: unknown; strict?: unknown } }[]).map((t, i) =>
        t?.function?.strict === true && t.function.parameters ? { ...t, function: { ...t.function, parameters: openaiStrictSchema(t.function.parameters, `tools[${i}].function.parameters`) } } : t,
      );
    }
  } else {
    delete body.tools;
    delete body.tool_choice;
    delete body.parallel_tool_calls;
  }
  const messages = normalizeCompatMessages(body.messages as ChatCompletionRequest["messages"], model.provider);
  // Info: (20270101 - Luphia) strict 是硬性要求。驗證器不可用時不允許降級為提示或 json_object。
  const requestedFormat = body.response_format as { type?: string; json_schema?: { strict?: unknown; name?: unknown } } | undefined;
  if (locutus && requestedFormat?.type === "json_schema") {
    const js = requestedFormat.json_schema;
    if (js?.strict !== undefined && typeof js.strict !== "boolean") throw new BadRequestError("strict must be a boolean.", "response_format.json_schema.strict");
    if (js?.strict && caps.responseFormat !== "json_schema") {
      throw new BadRequestError("Strict JSON Schema validation is unavailable on this Locutus model. Choose a model with structured_outputs.", "response_format.json_schema.strict");
    }
    if (caps.responseFormat === "json_schema" && (typeof js?.name !== "string" || !js.name.trim())) {
      throw new BadRequestError("A non-empty JSON Schema name is required.", "response_format.json_schema.name");
    }
  }
  const format = planResponseFormat(body.response_format, caps, true);
  if (format.send) {
    const send = format.send as { type: string; json_schema?: Record<string, unknown> };
    const js = send.type === "json_schema" ? (send.json_schema as { schema?: unknown; strict?: unknown } | undefined) : undefined;
    body.response_format =
      js && google
        ? { ...send, json_schema: { ...js, schema: inlineSchemaRefs(js.schema, "response_format.json_schema.schema") } }
        : js && openai && js.strict === true
          ? { ...send, json_schema: { ...js, schema: openaiStrictSchema(js.schema, "response_format.json_schema.schema") } }
          : send;
  } else delete body.response_format;
  if (format.instruction) {
    // Info: (20261219 - Luphia) 說明放在開頭的 system 訊息之後，不打斷對話歷史
    const at = messages.findIndex((m) => m?.role !== "system" && m?.role !== "developer");
    messages.splice(at === -1 ? messages.length : at, 0, { role: "system", content: format.instruction });
  }
  body.messages = messages;
  delete body.max_tokens;
  delete body.max_completion_tokens;
  delete body.service_tier;
  // Info: (20261219 - Luphia) 一律改用這家供應商設定的欄位，不沿用呼叫端寫的名稱：OpenAI 的新模型不接受 max_tokens（2026-12-13 實測），
  // Info: (20261219 - Luphia) 而 DeepSeek、Qwen、Kimi 用 max_tokens。一定要送，計費的預扣額以它為上限。
  const param = maxTokensParam;
  body[param] = maxTokens;
  const stream = req.stream === true;
  const includeUsage = Boolean(req.stream_options?.include_usage);
  if (stream) body.stream_options = { ...(req.stream_options ?? {}), include_usage: true };
  else delete body.stream_options;

  return { body, stream, includeUsage, maxTokensParam: param, maxTokens, maxTokensExplicit: explicitParam !== null, estimatedInputTokens: estimateInput(req) };
}

/** Info: (20261219 - Luphia) 保守估計輸入 token：文字每 2 個 UTF-8 位元組算 1 個；圖片以固定值計，不看 base64 長度 */
export function estimateInput(req: ChatCompletionRequest): number {
  let bytes = 0;
  let images = 0;
  let other = 0;
  for (const m of req.messages) {
    const content = (m as { content?: unknown } | null)?.content;
    if (typeof content === "string") bytes += Buffer.byteLength(content);
    else if (Array.isArray(content)) {
      for (const part of content as { type?: string; text?: unknown }[]) {
        if (part?.type === "text" && typeof part.text === "string") bytes += Buffer.byteLength(part.text);
        else if (part?.type === "image_url") images += 1;
        else other += Buffer.byteLength(JSON.stringify(part ?? null));
      }
    }
    const { content: _c, ...rest } = (m ?? {}) as Record<string, unknown>;
    bytes += Buffer.byteLength(JSON.stringify(rest)); // Info: (20261219 - Luphia) 角色、工具呼叫等
  }
  if (present(req.tools)) bytes += Buffer.byteLength(JSON.stringify(req.tools));
  if (present(req.response_format)) bytes += Buffer.byteLength(JSON.stringify(req.response_format));
  return Math.ceil(bytes / 2) + images * IMAGE_TOKEN_ESTIMATE + Math.ceil(other / 3) + req.messages.length * 8 + 32;
}

const int = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/**
 * Info: (20261219 - Luphia) 上游回報的用量 → 計費用量；沒有可用的用量時回傳 null。
 * - 快取命中：prompt_tokens_details.cached_tokens（OpenAI、Gemini、Grok、Qwen、Kimi）或 prompt_cache_hit_tokens（DeepSeek）
 * - 快取寫入：prompt_tokens_details.cache_write_tokens／cache_creation_tokens（有回報才計）
 * - 輸出：有些上游的 completion_tokens 不含思考 token，但 total_tokens 有算進去；取兩種算法中較大的
 */
export function parseCompatUsage(raw: unknown): Usage | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  if (typeof u.prompt_tokens !== "number" || typeof u.completion_tokens !== "number") return null;
  const prompt = int(u.prompt_tokens);
  const details = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const cacheRead = Math.min(prompt, Math.max(int(details.cached_tokens), int(u.prompt_cache_hit_tokens), int(u.cached_tokens)));
  const cacheWrite = Math.min(prompt - cacheRead, Math.max(int(details.cache_write_tokens), int(details.cache_creation_tokens)));
  const output = Math.max(int(u.completion_tokens), int(u.total_tokens) - prompt);
  return { ...ZERO_USAGE, inputTokens: prompt - cacheRead - cacheWrite, outputTokens: output, cacheReadTokens: cacheRead, cacheWrite5mTokens: cacheWrite };
}

export interface CompatStreamState {
  usage: Usage | null;
  upstreamId: string | null;
  /** Info: (20261219 - Luphia) 已送出的文字、思考與工具參數位元組數；拿不到用量時用來估算輸出 token */
  emittedBytes: number;
  /** Info: (20261219 - Luphia) 是否收到結束原因或 [DONE] */
  finished: boolean;
  /** Info: (20261219 - Luphia) 是否送出過工具呼叫（用來修正結束原因） */
  sawToolCalls: boolean;
  /** Info: (20261219 - Luphia) 是否送出過非空白文字 */
  sawText: boolean;
  /** Info: (20261219 - Luphia) 上游的結束原因（修正後） */
  finishReason: string | null;
  error: { type: string; message: string } | null;
}

export const newCompatStreamState = (): CompatStreamState => ({ usage: null, upstreamId: null, emittedBytes: 0, finished: false, sawToolCalls: false, sawText: false, finishReason: null, error: null });

/**
 * Info: (20261219 - Luphia) 處理上游串流的一筆 data：更新 state，回傳要轉給呼叫端的 data（null 表示不轉發）。
 * 模型代號換回對外名稱；呼叫端沒要求用量時，拿掉為了計費而多要的用量。
 */
export function relayCompatEvent(data: string, state: CompatStreamState, o: { model: string; includeUsage: boolean; onEvent?: (event: Record<string, unknown>) => void }): string | null {
  if (data === "[DONE]") {
    state.finished = true;
    return null; // Info: (20261219 - Luphia) 結算後由閘道送出 [DONE]
  }
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(data);
  } catch {
    return null;
  }
  if (!ev || typeof ev !== "object") return null;
  o.onEvent?.(ev);
  if (ev.error) {
    const e = ev.error as { type?: unknown; code?: unknown; message?: unknown };
    const type = e.code === "structured_output_failed" ? e.code : String(e.type ?? e.code ?? "upstream_error");
    state.error = { type, message: typeof e.message === "string" ? e.message : "Upstream provider error." };
    return null;
  }
  if (typeof ev.id === "string" && !state.upstreamId) state.upstreamId = ev.id;
  const usage = parseCompatUsage(ev.usage);
  if (usage) state.usage = usage;

  const choices = Array.isArray(ev.choices) ? (ev.choices as { delta?: Record<string, unknown>; finish_reason?: unknown }[]) : [];
  for (const ch of choices) {
    const d = ch?.delta ?? {};
    for (const k of ["content", "reasoning_content", "reasoning", "refusal"]) {
      if (typeof d[k] === "string") state.emittedBytes += Buffer.byteLength(d[k] as string);
    }
    if (Array.isArray(d.tool_calls) && d.tool_calls.length) {
      state.emittedBytes += Buffer.byteLength(JSON.stringify(d.tool_calls));
      state.sawToolCalls = true;
    }
    // Info: (20261219 - Luphia) Gemini 的串流有工具呼叫時結束原因仍是 stop；統一成 tool_calls，呼叫端才會去執行工具
    if (typeof d.content === "string" && d.content.trim() !== "") state.sawText = true;
    if (ch?.finish_reason === "stop" && state.sawToolCalls) ch.finish_reason = "tool_calls";
    if (ch?.finish_reason) {
      state.finished = true;
      state.finishReason = String(ch.finish_reason);
    }
  }

  if ("model" in ev) ev.model = o.model;
  if (!o.includeUsage) {
    if (choices.length === 0) return null; // Info: (20261219 - Luphia) 只帶用量的結尾事件
    delete ev.usage;
  }
  return JSON.stringify(ev);
}

/** Info: (20261219 - Luphia) 非串流回應：有工具呼叫但結束原因是 stop 時改成 tool_calls（與串流一致） */
export function fixCompatFinishReason(body: Record<string, unknown>): void {
  if (!Array.isArray(body.choices)) return;
  for (const ch of body.choices as { message?: { tool_calls?: unknown[] }; finish_reason?: unknown }[]) {
    if (ch?.finish_reason === "stop" && Array.isArray(ch.message?.tool_calls) && ch.message.tool_calls.length) ch.finish_reason = "tool_calls";
  }
}

/** Info: (20261219 - Luphia) 拿不到上游用量時的估算：輸入用請求的估計值，輸出每 2 個位元組算 1 個 token */
export function estimateCompatUsage(state: CompatStreamState, estimatedInputTokens: number): Usage {
  return { ...ZERO_USAGE, inputTokens: estimatedInputTokens, outputTokens: Math.ceil(state.emittedBytes / 2) };
}
