import { reportCompletion, reportStreamError } from "./health";
import { computeCostMicro, promptTokens, selectTier, type Usage } from "@aihub/billing";
import { DEPOSIT_HINT } from "./accounts";
import type { BeginRequest, BeginResult, FinishRequest } from "@aihub/db";
import {
  ANTHROPIC_VERSION,
  BadRequestError,
  estimateOutputTokens,
  fromAnthropicMessage,
  newStreamState,
  sseData,
  toAnthropicRequest,
  chatMessageFlags,
  chatRecord,
  classifyFinish,
  CompatCollector,
  previewOf,
  supportedParameters,
  capsOf,
  toChatChunks,
  type ChatCompletionRequest,
  type ModelInfo,
} from "@aihub/providers";
import type { Context } from "hono";
import { stream } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiKeyInfo } from "./app";
import type { Catalog } from "./catalog";
import { captureKnowledge, type SaveKnowledge } from "./knowledge";
import { handleCompat } from "./compat";
import { visibleTo } from "./catalog";
import type { LocutusTokenize } from "./locutus/tokenizer";
import type { LocutusDispatch } from "./locutus/upstream";

export interface ChatDeps {
  /** Info: (20261219 - Luphia) 模型目錄與上游設定；供應商沒有金鑰時端點回 503 */
  catalog: Catalog;
  fetch: typeof fetch;
  /** Info: (20261219 - Luphia) 可用額度：使用者為帳號餘額，內部金鑰為本月剩餘預算；null 表示不限 */
  getBalanceMicro: (key: ApiKeyInfo) => Promise<bigint | null>;
  begin: (r: BeginRequest) => Promise<BeginResult>;
  finish: (f: FinishRequest) => Promise<boolean>;
  log?: (entry: Record<string, unknown>) => void;
  /** Info: (20261219 - Luphia) 保存知識經驗；未提供時不保存 */
  saveKnowledge?: SaveKnowledge;
  /** Info: (20261219 - Luphia) Locutus 集線器的派單；未提供時 Locutus 的模型回 503 */
  locutus?: LocutusDispatch;
  locutusTokenize?: LocutusTokenize;
}

/** Info: (20261219 - Luphia) 單次上游呼叫的時限。孤兒請求的回收時限必須比它長。 */
export const UPSTREAM_TIMEOUT_MS = 20 * 60_000;
/** Info: (20261219 - Luphia) 沒指定 max_tokens 而額度不夠預設值時，自動調降的下限；再低就直接回 402 */
const MIN_AUTO_MAX_TOKENS = 1024;
const KEEPALIVE_MS = 15_000;

/** Info: (20261219 - Luphia) 知識經驗只留內容、工具呼叫與思考文字；思考簽章只對上游有意義，不保存 */
export const knowledgeMessage = (m: { content: string | null; tool_calls?: unknown[]; reasoning?: string }) => ({
  role: "assistant",
  content: m.content,
  ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
  ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
});

export const err = (message: string, type: string, code: string, param?: string, extra?: Record<string, unknown>) => ({ error: { message, type, code, param: param ?? null, ...extra } });
export const usd = (micro: bigint) => `$${(Number(micro) / 1_000_000).toFixed(6).replace(/0{1,4}$/, "")}`;

const reserveFor = (model: ModelInfo, inputTokens: number, maxTokens: number): bigint =>
  computeCostMicro(model.prices, { inputTokens, outputTokens: maxTokens, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 });

export const usageFields = (u: Usage) => ({
  promptTokens: promptTokens(u),
  completionTokens: u.outputTokens,
  cacheReadTokens: u.cacheReadTokens,
  cacheWriteTokens: u.cacheWrite5mTokens + u.cacheWrite1hTokens,
});
export const NO_USAGE = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** Info: (20261219 - Luphia) 金鑰的花費上限或內部金鑰的每月預算不足時的訊息 */
export function limitMessage(reason: "key_limit_exceeded" | "budget_exceeded", available: bigint, reserve: bigint): string {
  return reason === "budget_exceeded"
    ? `This internal key has reached its monthly budget (remaining ${usd(available)}, this request may cost up to ${usd(reserve)}). It resets at the start of next month.`
    : `This API key has reached its spending limit (remaining ${usd(available)}, this request may cost up to ${usd(reserve)}).`;
}

/**
 * Info: (20261219 - Luphia) 上游帳戶（AIHub 自己在上游的帳戶）額度用完。OpenAI 以 429 insufficient_quota、Gemini 以 RESOURCE_EXHAUSTED_BILLING 回報；
 * Anthropic 以 400 invalid_request_error 加「credit balance is too low」的訊息回報，不認出來的話會被當成呼叫端的請求錯誤原樣轉述。
 */
export function isUpstreamQuota(status: number, kinds: readonly unknown[], message: string): boolean {
  if (status === 402) return true;
  if (kinds.some((v) => v === "insufficient_quota" || v === "billing_hard_limit_reached" || v === "RESOURCE_EXHAUSTED_BILLING" || v === "billing_error")) return true;
  return /credit balance is too low/i.test(message);
}

/** Info: (20261219 - Luphia) 上游回限流或過載時，把它的 Retry-After 轉給呼叫端 */
export function forwardRetryAfter(c: { header: (name: string, value: string) => void }, res: Response, status: number) {
  const v = res.headers.get("retry-after");
  if (v && (status === 429 || status === 503 || status === 529)) c.header("Retry-After", v);
}

/**
 * Info: (20261219 - Luphia) 上游錯誤 → 回給呼叫端的狀態碼與訊息。上游的認證錯誤是 AIHub 的設定問題，不把細節外洩。
 * - 上游帳戶額度用完（OpenAI 的 insufficient_quota 以 429 回報）是 AIHub 的問題，不是呼叫端該重試的限流：回 503，
 *   且錯誤碼不用 insufficient_quota（那是 AIHub 自己「帳號餘額不足」的類型）
 * - 上游回 404 多半是模型代號不對或這個介面不提供該模型：附上上游的原文，方便管理者排查
 */
export function mapUpstreamError(status: number, body: unknown): { status: ContentfulStatusCode; type: string; code: string; message: string } {
  const e = (body as { error?: { type?: string; code?: string; message?: string } } | null)?.error;
  const message = typeof e?.message === "string" ? e.message : "Upstream provider error.";
  const upstreamType = typeof e?.type === "string" ? e.type : `http_${status}`;
  if (isUpstreamQuota(status, [e?.type, e?.code], message)) {
    return { status: 503, type: "upstream_error", code: "upstream_quota_exhausted", message: "The upstream provider account for this model has run out of quota. Please try another model; the AIHub operators have been notified." };
  }
  if (status === 400 || status === 413 || status === 422) return { status: status === 413 ? 413 : 400, type: "invalid_request_error", code: upstreamType, message };
  if (status === 404) return { status: 502, type: "upstream_error", code: "upstream_model_not_found", message: `The upstream provider could not find this model: ${message.slice(0, 300)}` };
  if (status === 429) return { status: 429, type: "rate_limit_error", code: upstreamType, message: "The upstream provider is rate limiting requests. Please retry shortly." };
  if (status === 529 || status === 503) return { status: 503, type: "overloaded_error", code: upstreamType, message: "The upstream provider is overloaded. Please retry shortly." };
  // Info: (20261227 - Luphia) 僅回傳固定指引，避免洩漏上游回傳的生成內容。
  if (status >= 500 && (upstreamType === "structured_output_failed" || e?.code === "structured_output_failed")) {
    return { status: 502, type: "upstream_error", code: "structured_output_failed", message: "The generated output failed JSON Schema validation. Check response_format.json_schema for conflicting constraints, required properties and allowed values." };
  }
  return { status: 502, type: "upstream_error", code: upstreamType, message: "The upstream provider returned an error." };
}

export function createChatHandler(deps: ChatDeps, mode: "completion" | "tokenize" = "completion") {
  const log = deps.log ?? (() => {});

  return async (c: Context<{ Variables: { apiKey: ApiKeyInfo } }>) => {
    const key = c.get("apiKey");
    const started = Date.now();

    let req: ChatCompletionRequest;
    try {
      req = await c.req.json();
    } catch {
      return c.json(err("Request body must be valid JSON.", "invalid_request_error", "invalid_json"), 400);
    }
    // Info: (20270102 - Luphia) 內部請求仍可在滿載時分詞，派單則回報忙碌。模型清單只列能接單的節點。
    const resolved = await deps.catalog.resolve(req?.model, { includeBusyLocutus: Boolean(key.internal) });
    // Info: (20261219 - Luphia) 僅限內部的模型對一般金鑰等同不存在
    const countOnly = mode === "tokenize";
    if (!resolved || !visibleTo(resolved, key) || (countOnly && (!key.internal || resolved.kind !== "locutus"))) {
      // Info: (20270102 - Luphia) 上游已退役或下架的模型：說明原因，讓呼叫端知道要換模型
      const notice = resolved ? null : await deps.catalog.notice?.(req?.model);
      const message = notice ? `The model \`${String(req?.model)}\` ${notice}. See GET /v1/models for the models you can use.` : `The model \`${String(req?.model)}\` does not exist. See GET /v1/models.`;
      return c.json(err(message, "invalid_request_error", "model_not_found", "model"), 404);
    }
    const { model, apiKey, baseUrl } = resolved;
    retirementHeaders(c, model);
    if (!apiKey) return c.json(err("This provider is not configured.", "upstream_error", "provider_unavailable"), 503);
    // Info: (20261219 - Luphia) OpenAI 相容的上游：請求原樣轉發
    if (resolved.kind !== "anthropic") return handleCompat(c, deps, req, { ...resolved, apiKey }, started, countOnly);

    let t;
    try {
      t = toAnthropicRequest(req, model);
    } catch (e) {
      if (e instanceof BadRequestError) return c.json(err(e.message, "invalid_request_error", "invalid_request", e.param), 400);
      throw e;
    }

    // Info: (20261219 - Luphia) ── 預扣：以「估計輸入 + max_tokens 全部用完」為成本上限 ──
    let reserve = reserveFor(model, t.estimatedInputTokens, t.body.max_tokens);
    if (!t.maxTokensExplicit) {
      // Info: (20261219 - Luphia) 呼叫端沒指定 max_tokens：額度不夠預設值時，調降到額度負擔得起的上限
      const balance = await deps.getBalanceMicro(key);
      if (balance !== null && reserve > balance) {
        const tier = selectTier(model.prices, t.estimatedInputTokens);
        const affordable = (balance * 1_000_000n - BigInt(t.estimatedInputTokens) * tier.input) / tier.output;
        if (affordable >= BigInt(MIN_AUTO_MAX_TOKENS)) {
          t.body.max_tokens = Number(affordable);
          reserve = reserveFor(model, t.estimatedInputTokens, t.body.max_tokens);
          c.header("x-aihub-adjusted", "max_tokens");
        }
      }
    }

    const begun = await deps.begin({
      account: key.account,
      apiKeyId: key.id,
      keyLimitMicro: key.limitMicro,
      modelId: model.id,
      provider: model.provider,
      stream: Boolean(req.stream),
      reserveMicro: reserve,
      internal: key.internal,
    });
    if (!begun.ok) {
      if (begun.reason !== "insufficient_balance") return c.json(err(limitMessage(begun.reason, begun.availableMicro, reserve), "insufficient_quota", begun.reason), 403);
      return c.json(
        err(`Insufficient credits: this request may cost up to ${usd(reserve)} but the balance is ${usd(begun.availableMicro)}. Add credits or lower max_tokens.`, "insufficient_quota", "insufficient_credits", undefined, { deposit: DEPOSIT_HINT }),
        402,
      );
    }
    const requestId = begun.requestId;
    c.header("x-request-id", requestId);

    const settle = async (f: Omit<FinishRequest, "requestId" | "latencyMs">) => {
      const latencyMs = Date.now() - started;
      await reportCompletion(resolved.checkAvailability, f, latencyMs);
      try {
        await deps.finish({ ...f, requestId, latencyMs });
      } catch (e) {
        // Info: (20261219 - Luphia) 結算失敗時請求停在 pending，之後由孤兒回收退回預扣額
        console.error("settle failed", requestId, e);
      }
      log({ requestId, account: key.account, model: model.id, stream: Boolean(req.stream), status: f.status, costMicro: f.costMicro.toString(), promptTokens: f.promptTokens, completionTokens: f.completionTokens, latencyMs, errorCode: f.errorCode ?? null });
    };
    const fail = (errorCode: string) => settle({ status: "error", costMicro: 0n, ...NO_USAGE, errorCode });

    // Info: (20261219 - Luphia) ── 呼叫上游 ──
    const upstreamAbort = new AbortController();
    const timeout = setTimeout(() => upstreamAbort.abort(), UPSTREAM_TIMEOUT_MS);
    let res: Response;
    try {
      res = await deps.fetch(new URL("/v1/messages", baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        body: JSON.stringify(t.body),
        signal: upstreamAbort.signal,
      });
    } catch {
      clearTimeout(timeout);
      await fail("upstream_unreachable");
      return c.json(err("Could not reach the upstream provider.", "upstream_error", "upstream_unreachable"), 502);
    }

    if (!res.ok) {
      clearTimeout(timeout);
      const body = await res.json().catch(() => null);
      const m = mapUpstreamError(res.status, body);
      await resolved.checkAvailability?.(res.status, body, Date.now() - started);
      if (res.status === 401 || res.status === 403) console.error("upstream rejected AIHub credentials", res.status);
      else if (m.code === "upstream_quota_exhausted" || m.code === "upstream_model_not_found") console.error(`upstream ${m.code}`, model.id, res.status);
      await fail(m.code);
      forwardRetryAfter(c, res, m.status);
      return c.json(err(m.message, m.type, m.code), m.status);
    }

    const id = `chatcmpl-${requestId}`;
    const created = Math.floor(started / 1000);

    // Info: (20261219 - Luphia) ── 非串流 ──
    if (!req.stream) {
      try {
        const done = fromAnthropicMessage((await res.json()) as Parameters<typeof fromAnthropicMessage>[0], model.id, id, created, t.toolNames);
        await settle({ status: "ok", costMicro: computeCostMicro(model.prices, done.usage), ...usageFields(done.usage), upstreamId: done.upstreamId, finishReason: classifyFinish(done.completion.choices[0].finish_reason, chatMessageFlags(done.completion.choices[0].message)) });
        captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "chat", ...usageFields(done.usage), preview: previewOf(req.messages), record: chatRecord(req, model.id, knowledgeMessage(done.completion.choices[0].message)) });
        return c.json(done.completion);
      } catch {
        // Info: (20261219 - Luphia) 上游回了 200 但內容讀不完整：無法得知用量，不收費
        await fail("upstream_invalid_response");
        return c.json(err("The upstream provider returned an invalid response.", "upstream_error", "upstream_invalid_response"), 502);
      } finally {
        clearTimeout(timeout);
      }
    }

    // Info: (20261219 - Luphia) ── 串流 ──
    if (!res.body) {
      clearTimeout(timeout);
      await fail("upstream_invalid_response");
      return c.json(err("The upstream provider returned an invalid response.", "upstream_error", "upstream_invalid_response"), 502);
    }
    const upstreamBody = res.body;
    c.header("Content-Type", "text/event-stream; charset=utf-8");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");

    return stream(c, async (out) => {
      const state = newStreamState();
      // Info: (20261219 - Luphia) 呼叫端中途斷線時不中止上游：把回應讀完以取得確切用量再結算。
      // Info: (20261219 - Luphia) 上游只在串流結尾回報輸出 token（含不對外顯示的思考 token），中途放棄就無從得知實際成本。
      let clientGone = false;
      out.onAbort(() => {
        clientGone = true;
      });
      const send = async (text: string) => {
        if (clientGone) return;
        try {
          await out.write(text);
        } catch {
          clientGone = true;
        }
      };
      // Info: (20261219 - Luphia) 模型思考期間上游不會送出文字，定時送註解行避免中間的代理因閒置而切斷連線
      const keepalive = setInterval(() => void send(": keepalive\n\n"), KEEPALIVE_MS);
      const collector = key.captureKnowledge ? new CompatCollector() : null;

      try {
        for await (const chunk of toChatChunks(sseData(upstreamBody), state, { id, created, model: model.id, includeUsage: Boolean(req.stream_options?.include_usage), toolNames: t.toolNames })) {
          collector?.feed(chunk);
          await send(`data: ${JSON.stringify(chunk)}\n\n`);
        }
      } catch {
        // Info: (20261219 - Luphia) 上游連線中斷；state.complete 仍為 false，下面依已知用量結算
      } finally {
        clearInterval(keepalive);
        clearTimeout(timeout);
      }

      if (state.complete) {
        await settle({ status: clientGone ? "aborted" : "ok", costMicro: computeCostMicro(model.prices, state.usage), ...usageFields(state.usage), upstreamId: state.upstreamId, finishReason: classifyFinish(state.stopReason, { text: state.sawText, tools: state.sawTools }) });
        if (collector && !clientGone) captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "chat", ...usageFields(state.usage), preview: previewOf(req.messages), record: chatRecord(req, model.id, collector.message()) });
        await send("data: [DONE]\n\n");
        return;
      }
      // Info: (20261219 - Luphia) 上游沒有正常送完：輸入 token 已知，輸出 token 以已送出的文字估算
      const usage = { ...state.usage, outputTokens: estimateOutputTokens(state) };
      const code = state.error?.type ?? "upstream_stream_interrupted";
      await reportStreamError(resolved.checkAvailability, code, Date.now() - started, clientGone);
      await settle({ status: "error", costMicro: computeCostMicro(model.prices, usage), ...usageFields(usage), upstreamId: state.upstreamId, errorCode: code });
      await send(`data: ${JSON.stringify(err("The upstream provider ended the stream unexpectedly.", "upstream_error", code))}\n\n`);
    });
  };
}

// Info: (20270101 - Luphia) 僅內部清單可見節點共同支援的強制程度與驗證層級，不洩漏節點識別。
function modelParameters(m: ModelInfo) {
  const caps = capsOf(m);
  const supported = supportedParameters(caps);
  if (m.provider !== "locutus") return { supported_parameters: supported };
  if (caps.reasoning) supported.push("reasoning_effort");
  return {
    supported_parameters: supported.filter((p) => p !== "response_format" || caps.responseFormat !== "none"),
    capabilities: {
      tools: caps.tools,
      tool_choice: caps.tools ? caps.toolChoice : null,
      parallel_tool_calls: caps.tools && caps.parallelToolCalls,
      response_format: caps.responseFormat,
      reasoning: caps.reasoning,
    },
  };
}

/** Info: (20270102 - Luphia) 上游已排定退役的模型：回應附 Deprecation（RFC 9745）與 Sunset（RFC 8594）標頭 */
export function retirementHeaders(c: Context, model: ModelInfo) {
  if (!model.retiresAt) return;
  c.header("Sunset", new Date(model.retiresAt).toUTCString());
  c.header("Deprecation", `@${Math.floor(Date.parse(model.deprecatedAt ?? model.retiresAt) / 1000)}`);
  c.header("x-aihub-model-retires-at", model.retiresAt);
}

/** Info: (20261219 - Luphia) GET /v1/models：OpenAI 相容的清單，另附上游原價（美元／百萬 token） */
export function listModels(models: readonly ModelInfo[]) {
  const perMillion = (micro: bigint) => Number(micro) / 1_000_000;
  return {
    object: "list",
    data: models.map((m) => ({
      id: m.id,
      object: "model",
      created: 0,
      owned_by: m.provider,
      name: m.name,
      context_length: m.contextWindow,
      ...modelParameters(m),
      max_output_tokens: m.maxOutputTokens,
      ...(m.retiresAt ? { deprecated: true, retires_at: m.retiresAt } : {}),
      pricing: {
        unit: "USD per 1M tokens",
        tiers: m.prices.map((t) => ({
          min_prompt_tokens: t.minPromptTokens,
          input: perMillion(t.input),
          output: perMillion(t.output),
          cache_read: perMillion(t.cacheRead),
          cache_write_5m: perMillion(t.cacheWrite5m),
          cache_write_1h: perMillion(t.cacheWrite1h),
        })),
      },
    })),
  };
}
