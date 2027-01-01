import type { LocutusTiming } from "@aihub/db";
import {
  BadRequestError,
  LOCUTUS_BATCH_WAIT_MS,
  LOCUTUS_INTERACTIVE_LIMIT,
  LOCUTUS_INTERACTIVE_WAIT_MS,
  locutusLane,
  type CompatRequest,
} from "@aihub/providers";
import type { ResolvedModel } from "../catalog";
import type { LocutusTokenize, TokenCount } from "./tokenizer";
import { normalizeLocutus, streamingBody } from "./upstream";

// Info: (20270102 - Luphia) Strata 0.2.47 的 CTX_SLACK，與模型回報的最大輸出分別套用，不能重複扣除。
export const STRATA_SLACK = 8;

export interface LocutusPlan {
  counted: TokenCount | null;
  timing: LocutusTiming;
  maxWaitMs: number;
  adjusted: string[];
  context: number;
  availableOutput: number;
}

export async function planLocutus(
  t: CompatRequest, upstream: ResolvedModel, headers: Headers, signal: AbortSignal, tokenize?: LocutusTokenize,
): Promise<LocutusPlan> {
  const { model, revision } = upstream;
  const mode = headers.get("x-aihub-locutus-queue") ?? "auto";
  const wait = headers.get("x-aihub-locutus-max-wait-ms");
  if (!["auto", "batch", "interactive"].includes(mode)) {
    throw new BadRequestError("Choose auto, interactive or batch.", "x-aihub-locutus-queue");
  }
  if (wait !== null && (!/^\d{1,6}$/.test(wait) || Number(wait) > LOCUTUS_BATCH_WAIT_MS)) {
    throw new BadRequestError("Queue wait must be an integer between 0 and 600000 ms.", "x-aihub-locutus-max-wait-ms");
  }
  // Info: (20270102 - Luphia) Strata 的純分詞端點接受此旗標，正式對話固定含生成提示，兩條路徑必須一致。
  if (t.body.add_generation_prompt !== undefined && t.body.add_generation_prompt !== true) {
    throw new BadRequestError("Locutus chat requires a generation prompt.", "add_generation_prompt");
  }
  const adjusted = normalizeLocutus(t, model);
  const start = Date.now();
  const counted = tokenize ? await tokenize({
    model: model.upstreamId, path: "chat/completions", revision, signal,
    body: streamingBody(JSON.stringify(t.body)),
  }) : null;
  const inputTokens = counted?.tokens ?? t.estimatedInputTokens;
  t.estimatedInputTokens = inputTokens;
  const lane = locutusLane(inputTokens, mode === "batch");
  const timing: LocutusTiming = {
    lane, inputTokens, source: counted ? "strata" : "estimate",
    ...(counted ? { tokenizeMs: Math.max(0, Date.now() - start) } : {}),
  };
  const maxWaitMs = wait !== null ? Number(wait) : lane === "interactive" ? LOCUTUS_INTERACTIVE_WAIT_MS : LOCUTUS_BATCH_WAIT_MS;
  const context = Math.min(model.contextWindow ?? Infinity, counted?.context ?? Infinity);
  const room = context - inputTokens - (counted ? STRATA_SLACK : 0);
  if (mode === "interactive" && lane === "batch") {
    throw new BadRequestError("Interactive input is limited to " + LOCUTUS_INTERACTIVE_LIMIT +
      " tokens. Use auto or batch for this request (" + inputTokens + " tokens).", "x-aihub-locutus-queue");
  }
  const availableOutput = Math.max(0, Math.min(room, model.maxOutputTokens ?? Infinity));
  if (t.maxTokens > availableOutput) {
    t.maxTokens = availableOutput;
    t.body[t.maxTokensParam] = availableOutput;
    if (counted || t.maxTokensExplicit) adjusted.push("max_tokens");
  }
  return { counted, timing, maxWaitMs, adjusted, context, availableOutput };
}

function duration(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 86_400_000 ? Math.round(v * 10) / 10 : undefined;
}

// Info: (20270102 - Luphia) 只採用這一筆 SSE 的實際計時。推理文字計入首段，內容、拒答與工具才算首次可見輸出。
export function observeLocutus(t: LocutusTiming, event: Record<string, unknown>, elapsed: number) {
  if (Array.isArray(event.choices)) {
    for (const choice of event.choices) {
      const d = choice?.delta;
      if (!d) continue;
      const visible = [d.content, d.refusal].some((v) => typeof v === "string" && v.trim().length > 0) ||
        (Array.isArray(d.tool_calls) && d.tool_calls.length > 0);
      if (visible) t.firstVisibleMs ??= elapsed;
      if (visible || [d.reasoning_content, d.reasoning].some((v) => typeof v === "string" && v.length > 0)) t.firstOutputMs ??= elapsed;
    }
  }
  // Info: (20270102 - Luphia) include_usage 開啟時，Strata 會把 timings 留在 finish_reason 事件，下一筆才送 usage。
  const usage = event.usage as { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } } | undefined;
  const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens;
  if (typeof reasoningTokens === "number" && Number.isSafeInteger(reasoningTokens) && reasoningTokens >= 0 &&
      typeof usage?.completion_tokens === "number" && reasoningTokens <= usage.completion_tokens) {
    t.reasoningTokens = reasoningTokens;
  }
  if (event.timings && typeof event.timings === "object") {
    const engine = event.timings as Record<string, unknown>;
    t.prefillMs ??= duration(engine.prompt_ms);
    t.decodeMs ??= duration(engine.predicted_ms);
    t.wrapupMs ??= duration(engine.wrapup_ms);
    // Info: (20270102 - Luphia) 引擎生成量可能不同於對外計量的輸出量，採用引擎本身的速度。
    const speed = engine.predicted_per_second;
    if (typeof speed === "number" && Number.isFinite(speed) && speed >= 0) t.decodeTokensPerSecond = speed;
    if (typeof engine.cache_n === "number" && Number.isSafeInteger(engine.cache_n) && engine.cache_n >= 0 && engine.cache_n <= t.inputTokens) {
      t.cachedTokens = engine.cache_n;
    }
  }
}
