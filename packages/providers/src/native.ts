/**
 * Info: (20261219 - Luphia) Anthropic 原生端點（POST /v1/messages）的直通處理。
 *
 * 請求大致原樣轉給上游，回應原樣轉回，所以工具呼叫、思考區塊、提示快取都能照 Anthropic 的方式運作。
 * AIHub 只做三件事：把模型名稱換成上游代號、擋下「會額外計費而目前沒有計價」的選項、估算輸入以便預扣。
 */
import type { Usage } from "@aihub/billing";
import { mergeUsage, type StreamState } from "./anthropic";
import { capsOf, MODELS, type ModelInfo } from "./catalog";
import { toolCallIdFor } from "./interop";
import { BadRequestError } from "./openai";

/** Info: (20261219 - Luphia) 可接受 `anthropic/claude-…` 或上游代號 `claude-…` */
export function resolveModel(id: unknown, models: readonly ModelInfo[] = MODELS): ModelInfo | undefined {
  if (typeof id !== "string") return undefined;
  return models.find((m) => m.id === id || m.upstreamId === id);
}

/**
 * Info: (20261219 - Luphia) 允許直通的頂層欄位。其餘一律拒絕，尤其是會改變計價的選項：
 * speed（fast mode，價格加倍）、inference_geo（1.1 倍）、service_tier、container、mcp_servers，
 * 以及 context_management（伺服器端壓縮會多做一次推論，其用量的回報方式尚未確認）。
 * temperature 等取樣參數照樣轉發，由上游依模型與 API 版本決定是否接受。
 */
const ALLOWED_FIELDS = new Set([
  "model",
  "messages",
  "system",
  "max_tokens",
  "stream",
  "stop_sequences",
  "tools",
  "tool_choice",
  "thinking",
  "output_config",
  "metadata",
  "cache_control",
  "temperature",
  "top_p",
  "top_k",
]);

/**
 * Info: (20261219 - Luphia) 允許的工具類型：自訂工具，以及由呼叫端自己執行的 Anthropic 內建工具（不另外收費）。
 * 伺服器端工具（web_search、code_execution 等）另有按次或按時計費，目前不開放。
 */
const CLIENT_TOOL_PREFIXES = ["bash_", "text_editor_", "computer_", "memory_"];

const IMAGE_TOKEN_ESTIMATE = 5_000;

export interface NativeRequest {
  /** Info: (20261219 - Luphia) 轉給上游的請求（模型已換成上游代號） */
  body: Record<string, unknown>;
  stream: boolean;
  maxTokens: number;
  /** Info: (20261219 - Luphia) 輸入 token 的保守估計，用來預扣額度 */
  estimatedInputTokens: number;
  /** Info: (20261219 - Luphia) 請求是否使用提示快取（快取寫入的單價高於一般輸入） */
  usesCache: boolean;
  /** Info: (20261219 - Luphia) AIHub 為了讓上游接受而調整過的欄位（回應標頭 x-aihub-adjusted 會列出） */
  adjusted: string[];
}

export function prepareNativeRequest(raw: unknown, model: ModelInfo, o: { requireMaxTokens?: boolean } = {}): NativeRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestError("Request body must be a JSON object.");
  const req = raw as Record<string, unknown>;

  for (const k of Object.keys(req)) {
    if (!ALLOWED_FIELDS.has(k)) throw new BadRequestError(`\`${k}\` is not supported through AIHub.`, k);
  }
  if (!Array.isArray(req.messages) || req.messages.length === 0) throw new BadRequestError("`messages` must be a non-empty array.", "messages");

  const requireMax = o.requireMaxTokens ?? true;
  const max = req.max_tokens;
  if (requireMax && (!Number.isInteger(max) || (max as number) < 1)) throw new BadRequestError("`max_tokens` must be a positive integer.", "max_tokens");
  const maxTokens = Number.isInteger(max) ? Math.min(max as number, model.maxOutputTokens ?? Infinity) : 0;

  if (req.tools !== undefined) {
    if (!Array.isArray(req.tools)) throw new BadRequestError("`tools` must be an array.", "tools");
    req.tools.forEach((t, i) => {
      const type = (t as { type?: unknown } | null)?.type;
      const ok = type === undefined || type === null || type === "custom" || (typeof type === "string" && CLIENT_TOOL_PREFIXES.some((p) => type.startsWith(p)));
      if (!ok) throw new BadRequestError(`Tool type \`${String(type)}\` is not supported through AIHub. Server-side tools are billed separately and are not available yet.`, `tools[${i}].type`);
    });
  }

  const est = { textBytes: 0, images: 0, otherBase64: 0, cache: false };
  walk(req.system, est);
  walk(req.messages, est);
  walk(req.tools, est);
  if (req.cache_control) est.cache = true;
  // Info: (20261219 - Luphia) 每 2 個 UTF-8 位元組算 1 個 token；圖片取固定值；其他 base64 內容（如 PDF）每 3 個字元算 1 個 token
  const estimatedInputTokens = Math.ceil(est.textBytes / 2) + est.images * IMAGE_TOKEN_ESTIMATE + Math.ceil(est.otherBase64 / 3) + (req.messages as unknown[]).length * 8 + 512;

  const body: Record<string, unknown> = { ...req, model: model.upstreamId, messages: fixToolIds(req.messages as unknown[]) };
  if (maxTokens) body.max_tokens = maxTokens;
  const adjusted: string[] = [];
  // Info: (20261219 - Luphia) Claude 5.x 的 Opus／Sonnet／Fable 不接受強制呼叫工具（tool_choice 為 any 或 tool 時上游回 400）：改成 auto，
  // Info: (20261219 - Luphia) 保留 disable_parallel_tool_use。模型仍可能不呼叫工具，呼叫端要檢查 stop_reason。
  const tc = req.tool_choice as { type?: unknown; disable_parallel_tool_use?: unknown } | undefined;
  if (tc && (tc.type === "any" || tc.type === "tool") && capsOf(model).toolChoice === "auto") {
    body.tool_choice = { type: "auto", ...(tc.disable_parallel_tool_use === true ? { disable_parallel_tool_use: true } : {}) };
    adjusted.push("tool_choice");
  }
  return { body, stream: req.stream === true, maxTokens, estimatedInputTokens, usesCache: est.cache, adjusted };
}

/**
 * Info: (20261219 - Luphia) 別家模型產生的工具呼叫 ID（例如 Kimi 的 functions.get_weather:0）不合 Anthropic 的格式：
 * tool_use.id 與 tool_result.tool_use_id 以同樣的規則換掉，兩邊仍然對得上。
 */
function fixToolIds(messages: unknown[]): unknown[] {
  return messages.map((m) => {
    const content = (m as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return m;
    let changed = false;
    const next = content.map((b) => {
      const blk = b as Record<string, unknown> | null;
      if (blk?.type === "tool_use" && typeof blk.id === "string") {
        const id = toolCallIdFor("anthropic", blk.id);
        if (id !== blk.id) return (changed = true), { ...blk, id };
      } else if (blk?.type === "tool_result" && typeof blk.tool_use_id === "string") {
        const id = toolCallIdFor("anthropic", blk.tool_use_id);
        if (id !== blk.tool_use_id) return (changed = true), { ...blk, tool_use_id: id };
      }
      return b;
    });
    return changed ? { ...(m as object), content: next } : m;
  });
}

/** Info: (20261219 - Luphia) 走訪內容，累計文字位元組數；base64 資料不當成文字計算 */
function walk(v: unknown, est: { textBytes: number; images: number; otherBase64: number; cache: boolean }, key = "", parent?: Record<string, unknown>): void {
  if (typeof v === "string") {
    if (key === "data" && parent?.type === "base64") {
      if (typeof parent.media_type === "string" && parent.media_type.startsWith("image/")) est.images += 1;
      else est.otherBase64 += v.length;
    } else if (key !== "signature") {
      est.textBytes += Buffer.byteLength(v);
    } else {
      // Info: (20261219 - Luphia) 思考區塊的 signature 是加密後的思考內容，傳回上游時只有實際保留的部分會計入輸入
      est.textBytes += Math.ceil(v.length / 2);
    }
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) walk(x, est);
    return;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.cache_control) est.cache = true;
    if (o.type === "image" && (o.source as { type?: string } | undefined)?.type === "url") est.images += 1;
    for (const [k, x] of Object.entries(o)) walk(x, est, k, o);
  }
}

/** Info: (20261219 - Luphia) 伺服器端工具的使用次數（理論上不會出現，因為請求端已擋下；出現時仍要計費） */
export function webSearchRequests(usage: unknown): number {
  const n = (usage as { server_tool_use?: { web_search_requests?: unknown } } | null)?.server_tool_use?.web_search_requests;
  return typeof n === "number" && n > 0 ? n : 0;
}

/**
 * Info: (20261219 - Luphia) 追蹤原生串流的用量。事件本身原樣轉給呼叫端，這裡只讀不改。
 * emittedBytes 累計所有輸出（文字、工具參數、思考），上游中途失敗時用來估算輸出 token。
 */
export async function trackNativeStream(events: AsyncIterable<string>, state: StreamState & { webSearches?: number }, onEvent?: (ev: unknown) => void): Promise<void> {
  for await (const data of events) {
    let ev: { type?: string; [k: string]: any };
    try {
      ev = JSON.parse(data);
    } catch {
      continue;
    }
    onEvent?.(ev);
    switch (ev.type) {
      case "message_start":
        state.upstreamId = ev.message?.id ?? null;
        state.usage = mergeUsage(state.usage, ev.message?.usage);
        state.webSearches = webSearchRequests(ev.message?.usage);
        break;
      case "content_block_start":
        if (ev.content_block?.type === "tool_use" || ev.content_block?.type === "server_tool_use") state.sawTools = true;
        if (ev.content_block?.type === "text" && typeof ev.content_block.text === "string" && ev.content_block.text.trim() !== "") state.sawText = true;
        break;
      case "content_block_delta": {
        const d = ev.delta ?? {};
        const piece = d.text ?? d.partial_json ?? d.thinking ?? d.signature;
        if (typeof piece === "string") state.emittedBytes += Buffer.byteLength(piece);
        if (typeof d.text === "string" && d.text.trim() !== "") state.sawText = true;
        break;
      }
      case "message_delta":
        if (ev.delta?.stop_reason) state.stopReason = ev.delta.stop_reason;
        state.usage = mergeUsage(state.usage, ev.usage);
        state.webSearches = Math.max(state.webSearches ?? 0, webSearchRequests(ev.usage));
        break;
      case "message_stop":
        state.complete = true;
        break;
      case "error":
        state.error = { type: String(ev.error?.type ?? "api_error"), message: String(ev.error?.message ?? "Upstream error") };
        break;
      default:
        break;
    }
  }
}

export type { Usage };
