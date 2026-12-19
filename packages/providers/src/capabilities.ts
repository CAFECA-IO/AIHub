/**
 * Info: (20261219 - Luphia) 模型能力：決定 AIHub 怎麼轉換工具呼叫與結構化輸出，以及 /v1/models 對外公布哪些參數。
 * 資料庫只存與預設值不同的欄位（models.capabilities），讀出時與預設值合併。
 */

export interface ModelCapabilities {
  /** Info: (20261219 - Luphia) 是否支援工具呼叫（function calling）；不支援時帶 tools 會回 400 */
  tools: boolean;
  /**
   * Info: (20261219 - Luphia) 能強制呼叫工具的程度：
   * - any：`required` 與指定工具都可以
   * - required：只能 `required`，指定工具改成 `required`（例如 Kimi K3 的思考模式）
   * - auto：不能強制，`required` 與指定工具改成 `auto`（例如 Claude Opus／Sonnet／Fable 5.x）
   */
  toolChoice: "any" | "required" | "auto";
  /** Info: (20261219 - Luphia) 一次回應能否呼叫多個工具；不支援時忽略 parallel_tool_calls */
  parallelToolCalls: boolean;
  /**
   * Info: (20261219 - Luphia) 結構化輸出：
   * - json_schema：支援 json_schema 與 json_object
   * - json_object：只支援 json_object；json_schema 降級為 json_object，並把 schema 寫進 system 訊息
   * - none：都不支援；只把要求寫進 system 訊息（盡力而為）
   */
  responseFormat: "json_schema" | "json_object" | "none";
  /** Info: (20261219 - Luphia) 是否會輸出思考內容（reasoning） */
  reasoning: boolean;
}

export const DEFAULT_CAPABILITIES: ModelCapabilities = Object.freeze({
  tools: true,
  toolChoice: "any",
  parallelToolCalls: true,
  responseFormat: "json_schema",
  reasoning: false,
});

const TOOL_CHOICE = new Set(["any", "required", "auto"]);
const RESPONSE_FORMAT = new Set(["json_schema", "json_object", "none"]);

/** Info: (20261219 - Luphia) 資料庫的部分設定 → 完整能力；不認得的欄位與值一律忽略 */
export function toCapabilities(raw: unknown): ModelCapabilities {
  const c = { ...DEFAULT_CAPABILITIES };
  if (!raw || typeof raw !== "object") return c;
  const r = raw as Record<string, unknown>;
  if (typeof r.tools === "boolean") c.tools = r.tools;
  if (typeof r.toolChoice === "string" && TOOL_CHOICE.has(r.toolChoice)) c.toolChoice = r.toolChoice as ModelCapabilities["toolChoice"];
  if (typeof r.parallelToolCalls === "boolean") c.parallelToolCalls = r.parallelToolCalls;
  if (typeof r.responseFormat === "string" && RESPONSE_FORMAT.has(r.responseFormat)) c.responseFormat = r.responseFormat as ModelCapabilities["responseFormat"];
  if (typeof r.reasoning === "boolean") c.reasoning = r.reasoning;
  return c;
}

/** Info: (20261219 - Luphia) 完整能力 → 只存與預設值不同的欄位 */
export function capabilityOverrides(c: ModelCapabilities): Partial<ModelCapabilities> {
  const out: Partial<ModelCapabilities> = {};
  for (const k of Object.keys(DEFAULT_CAPABILITIES) as (keyof ModelCapabilities)[]) {
    if (c[k] !== DEFAULT_CAPABILITIES[k]) (out as Record<string, unknown>)[k] = c[k];
  }
  return out;
}

/** Info: (20261219 - Luphia) OpenRouter 慣例的 supported_parameters，給 /v1/models 用 */
export function supportedParameters(c: ModelCapabilities): string[] {
  const p = ["max_tokens", "max_completion_tokens", "stop", "stream", "stream_options"];
  if (c.tools) {
    p.push("tools", "tool_choice");
    if (c.parallelToolCalls) p.push("parallel_tool_calls");
  }
  p.push("response_format");
  if (c.responseFormat === "json_schema") p.push("structured_outputs");
  if (c.reasoning) p.push("reasoning", "include_reasoning");
  return p;
}
