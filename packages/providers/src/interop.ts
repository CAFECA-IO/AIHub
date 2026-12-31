/**
 * Info: (20261219 - Luphia) 跨供應商的互通處理：同一段對話換模型時，把別家留下的工具呼叫 ID、工具名稱、思考簽章與 JSON Schema
 * 轉成目標上游接受的格式。全部是無狀態、可重現的轉換：同一個輸入每次都得到同一個輸出，
 * 所以工具呼叫與工具結果兩邊各自轉換後仍然對得上。
 */
import { createHash } from "node:crypto";
import type { ModelCapabilities } from "./capabilities";
import { BadRequestError, type ChatMessage } from "./openai";

const hash = (s: string, n: number) => createHash("sha256").update(s).digest("hex").slice(0, n);

// Info: (20261219 - Luphia) ───────────────────────── 工具呼叫 ID ─────────────────────────

const ANTHROPIC_ID = /^[a-zA-Z0-9_-]{1,64}$/;
/** Info: (20261219 - Luphia) OpenAI 相容上游：不含空白與控制字元、長度 40 以內（OpenAI 的上限） */
const COMPAT_ID = /^[\x21-\x7e]{1,40}$/;

/** Info: (20261219 - Luphia) 不合格式的 ID 換成 call_ 加雜湊；合格的維持原樣 */
export function toolCallIdFor(target: "anthropic" | "compat", id: unknown): string {
  const s = typeof id === "string" ? id : String(id ?? "");
  if ((target === "anthropic" ? ANTHROPIC_ID : COMPAT_ID).test(s)) return s;
  return `call_${hash(s, 24)}`;
}

// Info: (20261219 - Luphia) ───────────────────────── 工具名稱 ─────────────────────────

const ANTHROPIC_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** Info: (20261219 - Luphia) Anthropic 不接受的名稱（例如 MCP 常見的 server.tool）換成合格名稱，並保留可讀的部分 */
export function anthropicToolName(name: string): string {
  if (ANTHROPIC_NAME.test(name)) return name;
  const base = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 55) || "tool";
  return `${base}_${hash(name, 8)}`;
}

/** Info: (20261219 - Luphia) 請求中的工具名稱對照：safe → 原名，用來把回應裡的名稱換回呼叫端認得的名稱 */
export function toolNameMap(names: Iterable<string>): Map<string, string> {
  const back = new Map<string, string>();
  for (const n of names) back.set(anthropicToolName(n), n);
  return back;
}

// Info: (20261219 - Luphia) ───────────────────────── JSON Schema ─────────────────────────

type Schema = Record<string, unknown>;
const isObj = (v: unknown): v is Schema => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Info: (20261219 - Luphia) Anthropic 的結構化輸出與 strict 工具要求每個 object 都明確設定 additionalProperties: false。
 * 沒設定的補上；設成 true 或子 schema 的無法轉換，回 400 說明。
 */
export function strictObjectSchema(schema: unknown, at: string): Schema {
  const walk = (s: unknown, path: string): unknown => {
    if (Array.isArray(s)) return s.map((v, i) => walk(v, `${path}[${i}]`));
    if (!isObj(s)) return s;
    const out: Schema = {};
    for (const [k, v] of Object.entries(s)) {
      // Info: (20261219 - Luphia) properties、$defs 等的鍵是名稱，值才是 schema；其他鍵的值若是物件也可能是 schema
      out[k] = k === "properties" || k === "$defs" || k === "definitions" || k === "patternProperties"
        ? Object.fromEntries(Object.entries(isObj(v) ? v : {}).map(([n, sv]) => [n, walk(sv, `${path}.${k}.${n}`)]))
        : k === "enum" || k === "const" || k === "default" || k === "examples" || k === "required"
          ? v
          : walk(v, `${path}.${k}`);
    }
    const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object")) || (out.type === undefined && isObj(out.properties));
    if (isObject) {
      if (out.additionalProperties === undefined) out.additionalProperties = false;
      else if (out.additionalProperties !== false) {
        throw new BadRequestError(`${path}: this model requires \`additionalProperties: false\` on every object in a strict schema.`, at);
      }
    }
    return out;
  };
  if (!isObj(schema)) throw new BadRequestError("The JSON schema must be an object.", at);
  return walk(schema, at) as Schema;
}

/**
 * Info: (20261219 - Luphia) OpenAI 的 strict 模式（json_schema.strict 或 function.strict 為 true）除了 additionalProperties: false，
 * 還要求每個 object 的 required 列出全部屬性（2026-12-13 實測）。沒列在 required 的屬性照 OpenAI 文件的做法
 * 改成「必填但可為 null」，語意與選填相近。
 */
export function openaiStrictSchema(schema: unknown, at: string): Schema {
  const base = strictObjectSchema(schema, at);
  const nullable = (s: unknown): unknown => {
    if (!isObj(s)) return s;
    if (Array.isArray(s.type)) return s.type.includes("null") ? s : { ...s, type: [...s.type, "null"] };
    if (typeof s.type === "string") return s.type === "null" ? s : { ...s, type: [s.type, "null"], ...(Array.isArray(s.enum) ? { enum: [...s.enum, null] } : {}) };
    return { anyOf: [s, { type: "null" }] };
  };
  const walk = (s: unknown): unknown => {
    if (Array.isArray(s)) return s.map(walk);
    if (!isObj(s)) return s;
    const out: Schema = {};
    for (const [k, v] of Object.entries(s)) {
      out[k] = k === "properties" || k === "$defs" || k === "definitions"
        ? Object.fromEntries(Object.entries(isObj(v) ? v : {}).map(([n, sv]) => [n, walk(sv)]))
        : k === "enum" || k === "const" || k === "default" || k === "examples" || k === "required"
          ? v
          : walk(v);
    }
    if (isObj(out.properties)) {
      const props = out.properties as Schema;
      const required = new Set(Array.isArray(out.required) ? (out.required as string[]) : []);
      for (const name of Object.keys(props)) if (!required.has(name)) props[name] = nullable(props[name]);
      out.required = Object.keys(props);
    }
    return out;
  };
  return walk(base) as Schema;
}

/**
 * Info: (20261219 - Luphia) Gemini 的 OpenAI 相容介面只接受 OpenAPI schema 的子集：把本地的 $ref 展開、拿掉 $schema 與 $id。
 * 有循環參照的 schema 無法展開，回 400。
 */
export function inlineSchemaRefs(schema: unknown, at: string): Schema {
  if (!isObj(schema)) throw new BadRequestError("The JSON schema must be an object.", at);
  const defs: Schema = { ...(isObj(schema.definitions) ? schema.definitions : {}), ...(isObj(schema.$defs) ? schema.$defs : {}) };
  const resolve = (ref: string): unknown => {
    const m = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref);
    if (!m) throw new BadRequestError(`Unsupported $ref \`${ref}\`: only local #/$defs references can be used with this model.`, at);
    const name = decodeURIComponent(m[1]!.replace(/~1/g, "/").replace(/~0/g, "~"));
    if (!(name in defs)) throw new BadRequestError(`Unknown $ref \`${ref}\`.`, at);
    return defs[name];
  };
  const walk = (s: unknown, seen: string[]): unknown => {
    if (Array.isArray(s)) return s.map((v) => walk(v, seen));
    if (!isObj(s)) return s;
    if (typeof s.$ref === "string") {
      if (seen.includes(s.$ref)) throw new BadRequestError("Recursive schemas ($ref cycles) are not supported by this model.", at);
      const { $ref, ...rest } = s;
      const target = walk(resolve($ref as string), [...seen, $ref as string]);
      return Object.keys(rest).length ? { ...(isObj(target) ? target : {}), ...(walk(rest, seen) as Schema) } : target;
    }
    const out: Schema = {};
    for (const [k, v] of Object.entries(s)) {
      if (k === "$schema" || k === "$id" || k === "$defs" || k === "definitions") continue;
      out[k] = k === "enum" || k === "const" || k === "default" || k === "examples" || k === "required" ? v : walk(v, seen);
    }
    return out;
  };
  return walk(schema, []) as Schema;
}

// Info: (20261219 - Luphia) ───────────────────────── 結構化輸出的降級 ─────────────────────────

export interface ResponseFormatPlan {
  /** Info: (20261219 - Luphia) 要送給上游的 response_format；undefined 表示不送 */
  send?: Record<string, unknown>;
  /** Info: (20261219 - Luphia) 要附加在 system 訊息的說明（上游不支援時改用說明，盡力而為） */
  instruction?: string;
  /** Info: (20261219 - Luphia) 要傳給 Anthropic output_config.format 的 schema */
  schema?: Schema;
}

/** Info: (20261219 - Luphia) 依模型能力決定 response_format 怎麼送 */
export function planResponseFormat(raw: unknown, caps: ModelCapabilities, nativeJsonObject: boolean): ResponseFormatPlan {
  if (raw === undefined || raw === null) return {};
  if (!isObj(raw) || typeof raw.type !== "string") throw new BadRequestError("`response_format` must be an object with a `type`.", "response_format");
  if (raw.type === "text") return {};
  if (raw.type === "json_object") {
    if (caps.responseFormat !== "none" && nativeJsonObject) return { send: { type: "json_object" } };
    return { instruction: "Respond with a single valid JSON object and nothing else: no prose, no code fences." };
  }
  if (raw.type !== "json_schema") throw new BadRequestError(`Unsupported response_format type: ${raw.type}`, "response_format.type");
  const js = raw.json_schema;
  if (!isObj(js) || !isObj(js.schema)) throw new BadRequestError("`response_format.json_schema.schema` must be an object.", "response_format.json_schema");
  if (caps.responseFormat === "json_schema") return { send: raw, schema: js.schema };
  const instruction = `Respond with a single valid JSON value that conforms to this JSON Schema, and nothing else (no prose, no code fences):\n${JSON.stringify(js.schema)}`;
  if (caps.responseFormat === "json_object" && nativeJsonObject) return { send: { type: "json_object" }, instruction };
  return { instruction };
}

// Info: (20261219 - Luphia) ───────────────────────── 工具選擇的降級 ─────────────────────────

export type ToolChoice = "auto" | "none" | "required" | { type: "function"; function: { name: string } };

/** Info: (20270101 - Luphia) 先統一 OpenAI、舊版 function_call 與 any 的表示法，保留原本要求的強制程度。 */
export function normalizeToolChoice(raw: unknown, at = "tool_choice"): ToolChoice | undefined {
  if (raw === undefined || raw === null) return undefined;
  let choice: ToolChoice;
  if (raw === "auto" || raw === "none" || raw === "required") choice = raw;
  else if (raw === "any") choice = "required";
  else if (isObj(raw) && isObj(raw.function) && typeof raw.function.name === "string") choice = { type: "function", function: { name: raw.function.name } };
  else if (isObj(raw) && typeof raw.name === "string") choice = { type: "function", function: { name: raw.name } }; // Info: (20261219 - Luphia) 舊版 function_call: {name}
  else throw new BadRequestError("`tool_choice` must be \"auto\", \"none\", \"required\" or {type: \"function\", function: {name}}.", at);
  return choice;
}

/** Info: (20261219 - Luphia) 一般上游沿用相容轉換，Locutus 另依即時回報檢查。 */
export function planToolChoice(raw: unknown, caps: ModelCapabilities, at = "tool_choice"): ToolChoice | undefined {
  const choice = normalizeToolChoice(raw, at);
  if (typeof choice === "object" && caps.toolChoice === "required") return "required";
  if ((choice === "required" || typeof choice === "object") && caps.toolChoice === "auto") return "auto";
  return choice;
}

// Info: (20261219 - Luphia) ───────────────────────── 思考內容（reasoning_details） ─────────────────────────

/** Info: (20261219 - Luphia) OpenRouter 慣例的思考內容區塊，讓呼叫端原樣帶回下一輪 */
export type ReasoningDetail =
  | { type: "reasoning.text"; text?: string; signature?: string; format: string; index?: number; id?: string }
  | { type: "reasoning.encrypted"; data: string; format: string; index?: number; id?: string }
  | { type: "reasoning.summary"; summary: string; format: string; index?: number; id?: string };

export const ANTHROPIC_REASONING_FORMAT = "anthropic-claude-v1";
export const GEMINI_REASONING_FORMAT = "google-gemini-v1";
/** Info: (20261219 - Luphia) Gemini 文件允許的略過值：別家模型產生的工具呼叫沒有思考簽章時使用 */
export const GEMINI_SKIP_SIGNATURE = "skip_thought_signature_validator";

export function readReasoningDetails(m: ChatMessage): ReasoningDetail[] {
  const raw = m.reasoning_details;
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is ReasoningDetail => isObj(d) && typeof d.type === "string" && typeof d.format === "string");
}

/** Info: (20261219 - Luphia) 訊息中可讀的思考文字（reasoning_content、reasoning 或 reasoning_details 的文字） */
export function reasoningText(m: ChatMessage): string | undefined {
  if (typeof m.reasoning_content === "string") return m.reasoning_content;
  if (typeof m.reasoning === "string") return m.reasoning;
  const texts = readReasoningDetails(m).flatMap((d) => (d.type === "reasoning.text" && typeof d.text === "string" ? [d.text] : d.type === "reasoning.summary" ? [d.summary] : []));
  return texts.length ? texts.join("") : undefined;
}

// Info: (20261219 - Luphia) ───────────────────────── OpenAI 相容上游的歷史正規化 ─────────────────────────

/** Info: (20261219 - Luphia) 需要在工具呼叫那一輪帶回 reasoning_content 的上游（Kimi、DeepSeek、Qwen 的思考模式） */
const REASONING_CONTENT_DIALECT = new Set(["moonshot", "deepseek", "dashscope"]);
/** Info: (20261219 - Luphia) 這些欄位是 AIHub／OpenRouter 的擴充，標準的 OpenAI 相容上游不認得 */
const FOREIGN_MESSAGE_FIELDS = ["reasoning", "reasoning_details"];

/**
 * Info: (20261219 - Luphia) 把對話歷史整理成目標上游接受的格式：
 * - 工具呼叫 ID 不合格式的換掉（工具結果的 tool_call_id 一起換）
 * - Gemini：工具呼叫沒有思考簽章時補上略過值；其他上游拿掉 Gemini 專屬的 extra_content
 * - Kimi／DeepSeek／Qwen：有工具呼叫的 assistant 訊息缺 reasoning_content 時，用其他格式的思考文字補上（沒有就給空字串）
 * - 其他上游拿掉 reasoning_content
 * - 一律拿掉 reasoning、reasoning_details
 */
export function normalizeCompatMessages(messages: ChatMessage[], provider: string): ChatMessage[] {
  const google = provider === "google";
  const reasoningDialect = REASONING_CONTENT_DIALECT.has(provider);
  return messages.map((orig) => {
    if (!isObj(orig)) return orig;
    const m: ChatMessage = { ...orig };
    // Info: (20261219 - Luphia) 值為 null 的選填欄位（例如 OpenAI 回應裡的 refusal: null）有的上游不接受：Gemini 回「Value is not a string: null」
    for (const [k, v] of Object.entries(m)) if (v === null && k !== "content") delete m[k];
    if (m.role === "tool" && typeof m.tool_call_id === "string") m.tool_call_id = toolCallIdFor("compat", m.tool_call_id);
    if (m.role !== "assistant") {
      for (const f of FOREIGN_MESSAGE_FIELDS) delete m[f];
      return m;
    }
    const details = readReasoningDetails(orig);
    const text = reasoningText(orig);
    for (const f of FOREIGN_MESSAGE_FIELDS) delete m[f];
    if (!google) delete m.extra_content;

    const calls = Array.isArray(orig.tool_calls) ? (orig.tool_calls as Record<string, unknown>[]) : null;
    if (calls && calls.length) {
      m.tool_calls = calls.map((c) => {
        if (!isObj(c)) return c;
        const call: Record<string, unknown> = { ...c, id: toolCallIdFor("compat", c.id) };
        if (!google) delete call.extra_content;
        return call;
      });
      if (google) {
        const list = m.tool_calls as Record<string, unknown>[];
        const sigOf = (c: Record<string, unknown>) => (isObj(c.extra_content) && isObj(c.extra_content.google) ? c.extra_content.google.thought_signature : undefined);
        // Info: (20261219 - Luphia) reasoning_details 裡的 Gemini 簽章（OpenRouter 格式）以工具呼叫 ID 對應
        for (const c of list) {
          if (!isObj(c) || sigOf(c)) continue;
          const d = details.find((x) => x.type === "reasoning.encrypted" && x.format === GEMINI_REASONING_FORMAT && x.id === c.id);
          if (d && d.type === "reasoning.encrypted") c.extra_content = { ...(isObj(c.extra_content) ? c.extra_content : {}), google: { thought_signature: d.data } };
        }
        // Info: (20261219 - Luphia) 平行呼叫只有第一個帶簽章；整則訊息都沒有簽章時，在第一個補上略過值
        if (list.length && isObj(list[0]) && !list.some((c) => isObj(c) && sigOf(c))) {
          list[0] = { ...list[0], extra_content: { google: { thought_signature: GEMINI_SKIP_SIGNATURE } } };
        }
      }
      if (reasoningDialect && typeof m.reasoning_content !== "string") m.reasoning_content = text ?? "";
    }
    if (!reasoningDialect) delete m.reasoning_content;
    return m;
  });
}

// Info: (20261219 - Luphia) ───────────────────────── 舊版 functions ─────────────────────────

/**
 * Info: (20261219 - Luphia) 舊版 function calling（functions、function_call、role: "function"）→ tools 格式。
 * 舊版沒有呼叫 ID：依序產生 call_fn_N，role: "function" 的結果配對最近一個同名、還沒有結果的呼叫。
 */
export function legacyFunctionsToTools(req: Record<string, unknown>): void {
  if (Array.isArray(req.functions) && req.tools === undefined) {
    req.tools = req.functions.map((f) => ({ type: "function", function: f }));
    if (req.function_call !== undefined && req.tool_choice === undefined) {
      const fc = req.function_call;
      req.tool_choice = isObj(fc) && typeof fc.name === "string" ? { type: "function", function: { name: fc.name } } : fc;
    }
  }
  delete req.functions;
  delete req.function_call;
  if (!Array.isArray(req.messages)) return;
  const pending: { id: string; name: string }[] = [];
  let n = 0;
  req.messages = (req.messages as ChatMessage[]).map((m, i) => {
    if (!isObj(m)) return m;
    if (m.role === "assistant" && isObj(m.function_call)) {
      const { function_call: fc, ...rest } = m;
      const id = `call_fn_${n++}`;
      const name = String((fc as Schema).name ?? "");
      pending.push({ id, name });
      const call = { id, type: "function", function: { name, arguments: typeof (fc as Schema).arguments === "string" ? (fc as Schema).arguments : JSON.stringify((fc as Schema).arguments ?? {}) } };
      return { ...rest, tool_calls: [...(Array.isArray(rest.tool_calls) ? rest.tool_calls : []), call] } as ChatMessage;
    }
    if (m.role === "function") {
      const k = pending.findLastIndex((p) => p.name === m.name);
      if (k === -1) throw new BadRequestError("A `function` message must follow an assistant `function_call` with the same name.", `messages[${i}]`);
      const { name: _n, ...rest } = m;
      return { ...rest, role: "tool", tool_call_id: pending.splice(k, 1)[0]!.id } as ChatMessage;
    }
    return m;
  });
}

/** Info: (20261219 - Luphia) OpenRouter 專屬的請求欄位；標準的 OpenAI 相容上游不認得，有的會回 400 */
const OPENROUTER_ONLY = ["reasoning", "include_reasoning", "provider", "transforms", "models", "route", "usage", "plugins"];

/** Info: (20261219 - Luphia) 拿掉 OpenRouter 專屬欄位；reasoning.effort 改成標準的 reasoning_effort */
export function dropOpenRouterFields(body: Record<string, unknown>): void {
  const r = body.reasoning;
  if (isObj(r) && typeof r.effort === "string" && body.reasoning_effort === undefined) body.reasoning_effort = r.effort;
  for (const k of OPENROUTER_ONLY) delete body[k];
}
