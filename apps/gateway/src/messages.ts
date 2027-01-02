/**
 * Info: (20261219 - Luphia) Anthropic 原生端點：POST /v1/messages 與 /v1/messages/count_tokens。
 * 請求與回應原樣直通，計費流程（預扣 → 依上游用量結算）與 /v1/chat/completions 相同。
 */
import { reportCompletion, reportStreamError } from "./health";
import { computeCostMicro, promptTokens, selectTier, type Usage } from "@aihub/billing";
import type { FinishRequest } from "@aihub/db";
import { anthropicContentFlags, ANTHROPIC_VERSION, BadRequestError, classifyFinish, estimateOutputTokens, mergeUsage, messagesRecord, NativeCollector, newStreamState, prepareNativeRequest, previewOf, sseData, trackNativeStream, webSearchRequests, type ModelInfo } from "@aihub/providers";
import { DEPOSIT_HINT } from "./accounts";
import { captureKnowledge } from "./knowledge";
import { ZERO_USAGE } from "@aihub/billing";
import type { Context } from "hono";
import { stream } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiKeyInfo } from "./app";
import { visibleTo } from "./catalog";
import { forwardRetryAfter, isUpstreamQuota, limitMessage, retirementHeaders, UPSTREAM_TIMEOUT_MS, type ChatDeps } from "./chat";

type Ctx = Context<{ Variables: { apiKey: ApiKeyInfo } }>;

/** Info: (20261219 - Luphia) Anthropic 的錯誤格式 */
export const anthropicError = (type: string, message: string, extra?: Record<string, unknown>) => ({ type: "error", error: { type, message, ...extra } });

/** Info: (20261219 - Luphia) 每次網頁搜尋的費用（10 USD／1,000 次）。請求端已擋下伺服器端工具，這是萬一出現時的保險。 */
const WEB_SEARCH_MICRO = 10_000n;

const usd = (micro: bigint) => `$${(Number(micro) / 1_000_000).toFixed(6).replace(/0{1,4}$/, "")}`;
const usageFields = (u: Usage) => ({
  promptTokens: promptTokens(u),
  completionTokens: u.outputTokens,
  cacheReadTokens: u.cacheReadTokens,
  cacheWriteTokens: u.cacheWrite5mTokens + u.cacheWrite1hTokens,
});
const NO_USAGE = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

function upstreamHeaders(c: Ctx, apiKey: string): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": c.req.header("anthropic-version") || ANTHROPIC_VERSION };
  // Info: (20261219 - Luphia) beta 旗標原樣轉發；會改變計價的功能另需請求欄位，已在 prepareNativeRequest 擋下
  const beta = c.req.header("anthropic-beta");
  if (beta) h["anthropic-beta"] = beta;
  return h;
}

/** Info: (20261219 - Luphia) 上游錯誤 → 回給呼叫端。4xx 的請求錯誤原樣轉述；上游的認證錯誤是 AIHub 的設定問題，不外洩細節。 */
function mapUpstreamError(status: number, body: unknown): { status: ContentfulStatusCode; type: string; message: string } {
  const e = (body as { error?: { type?: string; message?: string } } | null)?.error;
  const type = typeof e?.type === "string" ? e.type : "api_error";
  const message = typeof e?.message === "string" ? e.message : "Upstream provider error.";
  // Info: (20261219 - Luphia) AIHub 在上游的帳戶額度用完不是呼叫端的錯，不轉述上游原文（與 Chat Completions 一致）
  if (isUpstreamQuota(status, [e?.type], message)) {
    return { status: 503, type: "api_error", message: "The upstream provider account for this model has run out of quota. Please try another model; the AIHub operators have been notified." };
  }
  if (status === 400 || status === 404 || status === 413 || status === 422) return { status, type, message };
  if (status === 429) return { status: 429, type: "rate_limit_error", message: "The upstream provider is rate limiting requests. Please retry shortly." };
  if (status === 529 || status === 503) return { status: 529 as ContentfulStatusCode, type: "overloaded_error", message: "The upstream provider is overloaded. Please retry shortly." };
  return { status: 502, type: "api_error", message: "The upstream provider returned an error." };
}

type Parsed = { checkAvailability?: (status: number, body: unknown, latencyMs?: number) => Promise<void>; model: ModelInfo; apiKey: string; baseUrl: string; prepared: ReturnType<typeof prepareNativeRequest> };

/** Info: (20261219 - Luphia) 這個端點只服務 Anthropic 的模型；其他供應商的模型請用 /v1/chat/completions */
async function parse(c: Ctx, deps: Pick<ChatDeps, "catalog">, raw: unknown, o?: { requireMaxTokens?: boolean }): Promise<Parsed | Response> {
  const id = (raw as { model?: unknown } | null)?.model;
  const r = await deps.catalog.resolve(id, { anthropicAlias: true });
  if (!r || !visibleTo(r, c.get("apiKey"))) {
    const notice = r ? null : await deps.catalog.notice?.(id);
    return c.json(anthropicError("not_found_error", notice ? `model: ${String(id)} ${notice}. See GET /v1/models for the models you can use.` : `model: ${String(id)} is not available. See GET /v1/models.`), 404);
  }
  retirementHeaders(c, r.model);
  if (r.kind !== "anthropic") return c.json(anthropicError("invalid_request_error", `model: ${String(id)} is not an Anthropic model. Use POST /v1/chat/completions for it.`), 400);
  if (!r.apiKey) return c.json(anthropicError("api_error", "This provider is not configured."), 503);
  const { model } = r;
  try {
    return { model, checkAvailability: r.checkAvailability, apiKey: r.apiKey, baseUrl: r.baseUrl, prepared: prepareNativeRequest(raw, model, o) };
  } catch (e) {
    if (e instanceof BadRequestError) return c.json(anthropicError("invalid_request_error", e.message), 400);
    throw e;
  }
}

export function createMessagesHandler(deps: ChatDeps) {
  const log = deps.log ?? (() => {});

  return async (c: Ctx) => {
    const key = c.get("apiKey");
    const started = Date.now();

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(anthropicError("invalid_request_error", "Request body must be valid JSON."), 400);
    }
    const parsed = await parse(c, deps, raw);
    if (parsed instanceof Response) return parsed;
    const { model, prepared, apiKey, baseUrl } = parsed;

    // Info: (20261219 - Luphia) ── 預扣：估計輸入 + max_tokens 全部用完。使用提示快取時，輸入以最貴的快取寫入單價估算 ──
    const tier = selectTier(model.prices, prepared.estimatedInputTokens);
    const inputPrice = prepared.usesCache ? tier.cacheWrite1h : tier.input;
    const reserve = (BigInt(prepared.estimatedInputTokens) * inputPrice + BigInt(prepared.maxTokens) * tier.output + 999_999n) / 1_000_000n;

    const begun = await deps.begin({ account: key.account, apiKeyId: key.id, keyLimitMicro: key.limitMicro, modelId: model.id, provider: model.provider, stream: prepared.stream, reserveMicro: reserve, internal: key.internal });
    if (!begun.ok) {
      if (begun.reason !== "insufficient_balance") return c.json(anthropicError("permission_error", limitMessage(begun.reason, begun.availableMicro, reserve)), 403);
      return c.json(anthropicError("billing_error", `Insufficient credits: this request may cost up to ${usd(reserve)} but the balance is ${usd(begun.availableMicro)}. Add credits or lower max_tokens.`, { deposit: DEPOSIT_HINT }), 402);
    }
    const requestId = begun.requestId;
    c.header("x-request-id", requestId);
    if (prepared.adjusted.length) c.header("x-aihub-adjusted", prepared.adjusted.join(","));

    const settle = async (f: Omit<FinishRequest, "requestId" | "latencyMs">) => {
      const latencyMs = Date.now() - started;
      await reportCompletion(parsed.checkAvailability, f, latencyMs);
      try {
        await deps.finish({ ...f, requestId, latencyMs });
      } catch (e) {
        console.error("settle failed", requestId, e);
      }
      log({ requestId, endpoint: "messages", account: key.account, model: model.id, stream: prepared.stream, status: f.status, costMicro: f.costMicro.toString(), promptTokens: f.promptTokens, completionTokens: f.completionTokens, latencyMs, errorCode: f.errorCode ?? null });
    };
    const fail = (errorCode: string) => settle({ status: "error", costMicro: 0n, ...NO_USAGE, errorCode });
    const costOf = (u: Usage, searches: number) => computeCostMicro(model.prices, u) + BigInt(searches) * WEB_SEARCH_MICRO;

    const upstreamAbort = new AbortController();
    const timeout = setTimeout(() => upstreamAbort.abort(), UPSTREAM_TIMEOUT_MS);
    let res: Response;
    try {
      res = await deps.fetch(new URL("/v1/messages", baseUrl), { method: "POST", headers: upstreamHeaders(c, apiKey), body: JSON.stringify(prepared.body), signal: upstreamAbort.signal });
    } catch {
      clearTimeout(timeout);
      await fail("upstream_unreachable");
      return c.json(anthropicError("api_error", "Could not reach the upstream provider."), 502);
    }

    if (!res.ok) {
      clearTimeout(timeout);
      const body = await res.json().catch(() => null);
      const m = mapUpstreamError(res.status, body);
      await parsed.checkAvailability?.(res.status, body, Date.now() - started);
      if (res.status === 401 || res.status === 403) console.error("upstream rejected AIHub credentials", res.status);
      const quota = m.status === 503 && res.status !== 503;
      if (quota) console.error("upstream upstream_quota_exhausted", model.id, res.status);
      await fail(quota ? "upstream_quota_exhausted" : ((body as { error?: { type?: string } } | null)?.error?.type ?? `http_${res.status}`));
      forwardRetryAfter(c, res, m.status);
      return c.json(anthropicError(m.type, m.message), m.status);
    }

    // Info: (20261219 - Luphia) ── 非串流：回應原樣轉回 ──
    if (!prepared.stream) {
      try {
        const text = await res.text();
        const msg = JSON.parse(text) as { id?: string; usage?: Parameters<typeof mergeUsage>[1]; content?: unknown[]; stop_reason?: string | null };
        if (!msg.usage) throw new Error("no usage");
        const usage = mergeUsage(ZERO_USAGE, msg.usage);
        await settle({ status: "ok", costMicro: costOf(usage, webSearchRequests(msg.usage)), ...usageFields(usage), upstreamId: msg.id ?? null, finishReason: classifyFinish(msg.stop_reason, anthropicContentFlags(msg.content)) });
        captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "messages", ...usageFields(usage), preview: previewOf(prepared.body.messages), record: messagesRecord(prepared.body, model.id, Array.isArray(msg.content) ? msg.content : []) });
        return c.body(text, 200, { "content-type": "application/json" });
      } catch {
        await fail("upstream_invalid_response");
        return c.json(anthropicError("api_error", "The upstream provider returned an invalid response."), 502);
      } finally {
        clearTimeout(timeout);
      }
    }

    // Info: (20261219 - Luphia) ── 串流：位元組原樣轉給呼叫端，同時另讀一份追蹤用量 ──
    if (!res.body) {
      clearTimeout(timeout);
      await fail("upstream_invalid_response");
      return c.json(anthropicError("api_error", "The upstream provider returned an invalid response."), 502);
    }
    const [toClient, toTracker] = res.body.tee();
    const state: ReturnType<typeof newStreamState> & { webSearches?: number } = newStreamState();
    // Info: (20261219 - Luphia) 追蹤用的分支會一路讀到上游結束；呼叫端中途斷線也不影響，結算仍以確切用量為準
    const collector = key.captureKnowledge ? new NativeCollector() : null;
    const tracking = trackNativeStream(sseData(toTracker), state, collector ? (ev) => collector.feed(ev) : undefined).catch(() => {});

    c.header("Content-Type", "text/event-stream; charset=utf-8");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");
    return stream(c, async (out) => {
      const reader = toClient.getReader();
      let clientGone = false;
      const drop = () => {
        clientGone = true;
        void reader.cancel().catch(() => {});
      };
      out.onAbort(drop);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || clientGone) break;
          try {
            await out.write(value);
          } catch {
            drop();
          }
        }
      } catch {
        // Info: (20261219 - Luphia) 上游連線中斷，下面依已知用量結算
      }
      await tracking;
      clearTimeout(timeout);

      if (state.complete) {
        await settle({ status: clientGone ? "aborted" : "ok", costMicro: costOf(state.usage, state.webSearches ?? 0), ...usageFields(state.usage), upstreamId: state.upstreamId, finishReason: classifyFinish(state.stopReason, { text: state.sawText, tools: state.sawTools }) });
        if (collector && !clientGone) captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "messages", ...usageFields(state.usage), preview: previewOf(prepared.body.messages), record: messagesRecord(prepared.body, model.id, collector.content()) });
        return;
      }
      // Info: (20261219 - Luphia) 上游沒有正常送完（錯誤事件已原樣轉給呼叫端）：輸出 token 以已送出的內容估算
      const usage = { ...state.usage, outputTokens: estimateOutputTokens(state) };
      await reportStreamError(parsed.checkAvailability, state.error?.type ?? "upstream_stream_interrupted", Date.now() - started, clientGone);
      await settle({ status: "error", costMicro: costOf(usage, state.webSearches ?? 0), ...usageFields(usage), upstreamId: state.upstreamId, errorCode: state.error?.type ?? "upstream_stream_interrupted" });
    });
  };
}

/** Info: (20261219 - Luphia) POST /v1/messages/count_tokens：上游不收費，這裡也不計費，只做相同的欄位檢查 */
export function createCountTokensHandler(deps: Pick<ChatDeps, "catalog" | "fetch">) {
  return async (c: Ctx) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(anthropicError("invalid_request_error", "Request body must be valid JSON."), 400);
    }
    const parsed = await parse(c, deps, raw, { requireMaxTokens: false });
    if (parsed instanceof Response) return parsed;
    const { apiKey, baseUrl } = parsed;

    const started = Date.now();
    // Info: (20261219 - Luphia) count_tokens 只接受與提示內容有關的欄位
    const { model, messages, system, tools, tool_choice, thinking } = parsed.prepared.body;
    const body = Object.fromEntries(Object.entries({ model, messages, system, tools, tool_choice, thinking }).filter(([, v]) => v !== undefined));
    let res: Response;
    try {
      res = await deps.fetch(new URL("/v1/messages/count_tokens", baseUrl), { method: "POST", headers: upstreamHeaders(c, apiKey), body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    } catch {
      await parsed.checkAvailability?.(0, null, Date.now() - started);
      return c.json(anthropicError("api_error", "Could not reach the upstream provider."), 502);
    }
    if (!res.ok) {
      const error = await res.json().catch(() => null);
      await parsed.checkAvailability?.(res.status, error, Date.now() - started);
      const m = mapUpstreamError(res.status, error);
      return c.json(anthropicError(m.type, m.message), m.status);
    }
    return c.body(await res.text(), 200, { "content-type": "application/json" });
  };
}
