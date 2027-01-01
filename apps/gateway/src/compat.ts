/**
 * Info: (20261219 - Luphia) OpenAI 相容上游的 /v1/chat/completions：請求原樣轉給上游，回應原樣轉回（只把模型代號換回對外名稱）。
 * 計費流程與 Anthropic 相同：預扣 → 依上游回報的用量結算。
 */
import { reportCompletion, reportStreamError } from "./health";
import { computeCostMicro, selectTier, ZERO_USAGE, type Usage } from "@aihub/billing";
import type { FinishRequest } from "@aihub/db";
import {
  BadRequestError,
  chatMessageFlags,
  chatRecord,
  classifyFinish,
  CompatCollector,
  estimateCompatUsage,
  estimateInput,
  fixCompatFinishReason,
  fromResponsesResult,
  newCompatStreamState,
  newResponsesStreamState,
  parseCompatUsage,
  prepareCompatRequest,
  prepareResponsesRequest,
  previewOf,
  relayCompatEvent,
  responsesToChatChunks,
  sseData,
  wantsResponsesApi,
  type ChatCompletionRequest,
} from "@aihub/providers";
import type { Context } from "hono";
import { stream } from "hono/streaming";
import type { ApiKeyInfo } from "./app";
import type { ResolvedModel } from "./catalog";
import { DEPOSIT_HINT } from "./accounts";
import { captureKnowledge } from "./knowledge";
import { HubError } from "./locutus/errors";
import { observeLocutus, planLocutus, STRATA_SLACK, type LocutusPlan } from "./locutus/routing";
import { forcedToolCheck, locutusFetch, TOOL_CHOICE_ERROR, validToolEvent } from "./locutus/upstream";
import { err, forwardRetryAfter, knowledgeMessage, limitMessage, mapUpstreamError, NO_USAGE, UPSTREAM_TIMEOUT_MS, usageFields, usd, type ChatDeps } from "./chat";

const MIN_AUTO_MAX_TOKENS = 1024;
const KEEPALIVE_MS = 15_000;

export async function handleCompat(c: Context<{ Variables: { apiKey: ApiKeyInfo } }>, deps: ChatDeps, req: ChatCompletionRequest, upstream: ResolvedModel & { apiKey: string }, started: number, countOnly = false) {
  const key = c.get("apiKey");
  const { model } = upstream;
  const log = deps.log ?? (() => {});

  // Info: (20261219 - Luphia) OpenAI 的模型帶工具時改走 Responses API（Chat Completions 不接受 GPT-6 系列的工具呼叫）
  const viaResponses = wantsResponsesApi(req, model);
  // Info: (20261219 - Luphia) Locutus 節點的模型：請求格式相同，只是經集線器派給節點，另有思考等級與輸出上限的限制
  const locutus = upstream.kind === "locutus";
  let plan: LocutusPlan | undefined;
  const onEvent = locutus ? (event: Record<string, unknown>) => {
    if (plan) observeLocutus(plan.timing, event, Math.max(0, Date.now() - started));
  } : undefined;
  if (locutus && !deps.locutus) return c.json(err("This provider is not configured.", "upstream_error", "provider_unavailable"), 503);
  let t;
  let adjusted: string[] = [];
  try {
    t = viaResponses ? prepareResponsesRequest(req, model, estimateInput(req)) : prepareCompatRequest(req, model, upstream.maxTokensParam);
    if (locutus) {
      const prepared = t as ReturnType<typeof prepareCompatRequest>;
      plan = await planLocutus(prepared, upstream, c.req.raw.headers, c.req.raw.signal, deps.locutusTokenize);
      if (countOnly && !plan.counted) {
        return c.json(err("This Locutus node has no model tokenizer. Update the node to l013 or later.", "upstream_error", "locutus_tokenizer_unavailable"), 503);
      }
      adjusted = plan.adjusted;
      c.header("x-aihub-locutus-queue", plan.timing.lane);
      c.header("x-aihub-locutus-tokenizer", plan.timing.source);
      c.header("x-aihub-input-tokens", String(plan.timing.inputTokens));
      c.header("x-aihub-max-tokens", String(prepared.maxTokens));
      const { inputTokens, lane } = plan.timing;
      if (countOnly) {
        c.header("Cache-Control", "private, no-store");
        return c.json({
          model: model.id, count: inputTokens, max_model_len: plan.context, reserved_tokens: STRATA_SLACK,
          available_output_tokens: plan.availableOutput, max_tokens: prepared.maxTokens,
          queue: lane, tokenizer: "strata", fits_input: plan.availableOutput > 0,
        });
      }
      if (plan.availableOutput < 1) {
        const message = "This request has " + (plan.counted ? "" : "about ") + inputTokens + " input tokens. The context window is " +
          plan.context + (plan.counted ? ", including " + STRATA_SLACK + " reserved tokens. Shorten the input to " +
            (plan.context - STRATA_SLACK - 1) + " tokens or fewer." : ".");
        return c.json(err(message, "invalid_request_error", "context_length_exceeded", "messages"), 400);
      }
      const asked = (req.response_format as { type?: string } | undefined)?.type;
      if (asked && asked !== "text" && asked !== (prepared.body.response_format as { type?: string } | undefined)?.type) adjusted.push("response_format");
    }
  } catch (e) {
    if (e instanceof HubError) {
      if (e.reason === "invalid_input") return c.json(err(e.message, "invalid_request_error", "invalid_request", "messages"), 400);
      if (e.reason === "aborted") return Response.json(err(e.message, "invalid_request_error", "cancelled"), { status: 499 });
      c.header("retry-after", "10");
      return c.json(err(e.message, "upstream_error", e.reason === "tokenizer" ? "locutus_tokenizer_unavailable" : "locutus_unavailable"), 503);
    }
    if (e instanceof BadRequestError) return c.json(err(e.message, "invalid_request_error", "invalid_request", e.param), 400);
    throw e;
  }

  // Info: (20261219 - Luphia) ── 預扣：估計輸入 + 輸出上限全部用完 ──
  const checkTools = locutus ? forcedToolCheck(t.body) : null;
  const reserveFor = (maxTokens: number) => computeCostMicro(model.prices, { inputTokens: t.estimatedInputTokens, outputTokens: maxTokens, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 });
  let reserve = reserveFor(t.maxTokens);
  if (!t.maxTokensExplicit) {
    // Info: (20261219 - Luphia) 呼叫端沒指定上限：額度不夠預設值時，調降到額度負擔得起的上限
    const balance = await deps.getBalanceMicro(key);
    if (balance !== null && reserve > balance) {
      const tier = selectTier(model.prices, t.estimatedInputTokens);
      const affordable = tier.output > 0n ? (balance * 1_000_000n - BigInt(t.estimatedInputTokens) * tier.input) / tier.output : 0n;
      if (affordable >= BigInt(MIN_AUTO_MAX_TOKENS) && affordable < BigInt(t.maxTokens)) {
        t.maxTokens = Number(affordable);
        t.body[t.maxTokensParam] = t.maxTokens;
        reserve = reserveFor(t.maxTokens);
        adjusted.push("max_tokens");
      }
    }
  }

  const begun = await deps.begin({ account: key.account, apiKeyId: key.id, keyLimitMicro: key.limitMicro, modelId: model.id, provider: model.provider, stream: t.stream, reserveMicro: reserve, internal: key.internal });
  if (!begun.ok) {
    if (begun.reason !== "insufficient_balance") return c.json(err(limitMessage(begun.reason, begun.availableMicro, reserve), "insufficient_quota", begun.reason), 403);
    return c.json(err(`Insufficient credits: this request may cost up to ${usd(reserve)} but the balance is ${usd(begun.availableMicro)}. Add credits or lower max_tokens.`, "insufficient_quota", "insufficient_credits", undefined, { deposit: DEPOSIT_HINT }), 402);
  }
  const requestId = begun.requestId;
  c.header("x-request-id", requestId);
  if (adjusted.length) c.header("x-aihub-adjusted", [...new Set(adjusted)].join(","));

  const settle = async (f: Omit<FinishRequest, "requestId" | "latencyMs">) => {
    const latencyMs = Date.now() - started;
    await reportCompletion(upstream.checkAvailability, f, latencyMs);
    try {
      await deps.finish({ ...f, requestId, latencyMs, ...(plan ? { locutusTiming: plan.timing } : {}) });
    } catch (e) {
      console.error("settle failed", requestId, e);
    }
    log({
      requestId, account: key.account, model: model.id, stream: t.stream, status: f.status, costMicro: f.costMicro.toString(),
      promptTokens: f.promptTokens, completionTokens: f.completionTokens, latencyMs, errorCode: f.errorCode ?? null,
      ...(locutus ? {
        locutusFirstOutputMs: plan?.timing.firstOutputMs ?? null,
        locutusTiming: plan?.timing,
        locutusEndToEndTokensPerSecond: f.status === "ok" && !f.errorCode && latencyMs > 0
          ? Math.round(f.completionTokens * 100_000 / latencyMs) / 100 : null,
      } : {}),
    });
  };
  const fail = (errorCode: string) => settle({ status: "error", costMicro: 0n, ...NO_USAGE, errorCode });
  const charge = (u: Usage) => ({ costMicro: computeCostMicro(model.prices, u), ...usageFields(u) });

  // Info: (20261219 - Luphia) ── 呼叫上游 ──
  const upstreamAbort = new AbortController();
  const timeout = setTimeout(() => upstreamAbort.abort(), UPSTREAM_TIMEOUT_MS);
  let res: Response;
  try {
    res = locutus
      ? await locutusFetch(deps.locutus!, {
          revision: upstream.revision, model: model.upstreamId, path: "chat/completions", body: JSON.stringify(t.body), requestId,
          signal: AbortSignal.any([upstreamAbort.signal, c.req.raw.signal]), started, timing: plan?.timing,
          maxWaitMs: plan?.maxWaitMs, counted: plan?.counted,
        }, { aggregate: !t.stream, onEvent })
      : await deps.fetch(`${upstream.baseUrl.replace(/\/+$/, "")}/${viaResponses ? "responses" : "chat/completions"}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${upstream.apiKey}` },
          body: JSON.stringify(t.body),
          signal: upstreamAbort.signal,
        });
  } catch {
    clearTimeout(timeout);
    if (locutus && c.req.raw.signal.aborted) {
      await settle({ status: "aborted", costMicro: 0n, ...NO_USAGE, errorCode: "cancelled" });
      return Response.json(err("The request was cancelled.", "invalid_request_error", "cancelled"), { status: 499 });
    }
    await fail("upstream_unreachable");
    return c.json(err("Could not reach the upstream provider.", "upstream_error", "upstream_unreachable"), 502);
  }

  if (plan?.timing.queueMs !== undefined) c.header("x-aihub-queue-ms", String(plan.timing.queueMs));
  if (!res.ok) {
    clearTimeout(timeout);
    const body = await res.json().catch(() => null);
    // Info: (20261219 - Luphia) 有些上游把錯誤包在陣列裡
    const m = mapUpstreamError(res.status, Array.isArray(body) ? body[0] : body);
    // Info: (20261219 - Luphia) 集線器自己的錯誤（沒有節點、節點都滿、節點斷線）：用它的說明，不說成上游過載
    const hubError = locutus ? (body as { error?: { type?: string; message?: string } } | null)?.error : undefined;
    if (hubError?.type?.startsWith("locutus_") && hubError.message) Object.assign(m, { type: "upstream_error", message: hubError.message });
    if (res.status === 401 || res.status === 403) console.error("upstream rejected AIHub credentials", model.provider, res.status);
    else if (m.code === "upstream_quota_exhausted" || m.code === "upstream_model_not_found") console.error(`upstream ${m.code}`, model.id, res.status, JSON.stringify(body)?.slice(0, 500));
    await fail(m.code);
    await upstream.checkAvailability?.(res.status, body, Date.now() - started);
    forwardRetryAfter(c, res, m.status);
    return c.json(err(m.message, m.type, m.code), m.status);
  }

  const created = Math.floor(started / 1000);
  const chatId = `chatcmpl-${requestId}`;

  // Info: (20261219 - Luphia) ── 非串流 ──
  if (!t.stream && viaResponses) {
    try {
      const done = fromResponsesResult((await res.json()) as Parameters<typeof fromResponsesResult>[0], model.id, chatId, created);
      if (!done) throw new Error("no usage");
      await settle({ status: "ok", ...charge(done.usage), upstreamId: done.upstreamId, finishReason: classifyFinish(done.completion.choices[0].finish_reason, chatMessageFlags(done.completion.choices[0].message)) });
      captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "chat", ...usageFields(done.usage), preview: previewOf(req.messages), record: chatRecord(req, model.id, knowledgeMessage(done.completion.choices[0].message)) });
      return c.json(done.completion);
    } catch {
      await fail("upstream_invalid_response");
      return c.json(err("The upstream provider returned an invalid response.", "upstream_error", "upstream_invalid_response"), 502);
    } finally {
      clearTimeout(timeout);
    }
  }
  if (!t.stream) {
    try {
      const body = (await res.json()) as Record<string, unknown>;
      const usage = parseCompatUsage(body.usage);
      if (!usage || !Array.isArray(body.choices)) throw new Error("no usage");
      body.model = model.id;
      fixCompatFinishReason(body);
      const first = (body.choices as { message?: Record<string, unknown>; finish_reason?: string }[])[0];
      if (checkTools && (body.choices.length !== 1 || !checkTools(first?.message, first?.finish_reason))) {
        await settle({ status: "error", ...charge(usage), errorCode: "tool_choice_failed" });
        return c.json(err(TOOL_CHOICE_ERROR, "upstream_error", "tool_choice_failed", "tool_choice"), 502);
      }
      await settle({ status: "ok", ...charge(usage), upstreamId: typeof body.id === "string" ? body.id : null, finishReason: classifyFinish(first?.finish_reason, chatMessageFlags(first?.message)) });
      const msg = (body.choices as { message?: Record<string, unknown> }[])[0]?.message;
      if (msg) captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "chat", ...usageFields(usage), preview: previewOf(req.messages), record: chatRecord(req, model.id, msg) });
      return c.json(body);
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
    const state = newCompatStreamState();
    // Info: (20261219 - Luphia) 呼叫端中途斷線時不中止上游：用量在串流結尾才回報，讀完才能確實結算
    // Info: (20261219 - Luphia) Locutus 節點例外：沒有人在讀就通知節點停止，不讓它為離開的呼叫端繼續佔用 GPU
    let clientGone = false;
    out.onAbort(() => {
      clientGone = true;
      if (locutus) upstreamAbort.abort();
    });
    const send = async (text: string) => {
      if (clientGone) return;
      try {
        await out.write(text);
      } catch {
        clientGone = true;
      }
    };
    const keepalive = setInterval(() => void send(": keepalive\n\n"), KEEPALIVE_MS);
    let interrupted = false;
    const collector = key.captureKnowledge || checkTools ? new CompatCollector() : null;
    // Info: (20270101 - Luphia) 強制工具先合併分段名稱和參數，驗完才交給用戶端執行。一般串流仍即時傳送。
    const pending: string[] = [];
    let pendingBytes = 0;

    if (viaResponses) {
      const rs = newResponsesStreamState();
      try {
        for await (const chunk of responsesToChatChunks(sseData(upstreamBody), rs, { id: chatId, created, model: model.id, includeUsage: t.includeUsage })) {
          collector?.feed(chunk);
          await send(`data: ${JSON.stringify(chunk)}\n\n`);
        }
      } catch {
        interrupted = true;
      } finally {
        clearInterval(keepalive);
        clearTimeout(timeout);
      }
      // Info: (20261219 - Luphia) 拿不到用量時：輸入用估計值，輸出以已送出的內容估算
      const usage = rs.usage ?? { ...ZERO_USAGE, inputTokens: t.estimatedInputTokens, outputTokens: Math.ceil(rs.emittedBytes / 2) };
      if (rs.finished && !rs.error && !interrupted) {
        await settle({ status: clientGone ? "aborted" : "ok", ...charge(usage), upstreamId: rs.upstreamId, errorCode: rs.usage ? undefined : "usage_estimated", finishReason: classifyFinish(rs.finishReason, { text: rs.sawText, tools: rs.sawTools }) });
        if (collector && !clientGone) captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "chat", ...usageFields(usage), preview: previewOf(req.messages), record: chatRecord(req, model.id, collector.message()) });
        await send("data: [DONE]\n\n");
        return;
      }
      const code = rs.error?.type ?? "upstream_stream_interrupted";
      await reportStreamError(upstream.checkAvailability, code, Date.now() - started, clientGone);
      await settle({ status: "error", ...charge(usage), upstreamId: rs.upstreamId, errorCode: code });
      await send(`data: ${JSON.stringify(err("The upstream provider ended the stream unexpectedly.", "upstream_error", code))}\n\n`);
      return;
    }
    try {
      for await (const data of sseData(upstreamBody)) {
        const relayed = relayCompatEvent(data, state, { model: model.id, includeUsage: t.includeUsage, onEvent });
        if (relayed !== null) {
          if (collector) {
            const event: unknown = JSON.parse(relayed);
            if (checkTools && !validToolEvent(event)) {
              state.error = { type: "tool_choice_failed", message: TOOL_CHOICE_ERROR };
              break;
            }
            collector.feed(event);
          }
          if (checkTools) {
            pendingBytes += Buffer.byteLength(relayed);
            if (pendingBytes > 8 * 1024 * 1024 || pending.length >= 65536) throw new Error("tool stream too large");
            pending.push(relayed);
          } else await send(`data: ${relayed}\n\n`);
        }
        if (state.error) break;
      }
    } catch {
      interrupted = true;
    } finally {
      clearInterval(keepalive);
      clearTimeout(timeout);
    }

    const upstreamId = state.upstreamId;
    if (checkTools && !state.error && !interrupted && state.finished && !checkTools(collector?.message(), state.finishReason)) {
      state.error = { type: "tool_choice_failed", message: TOOL_CHOICE_ERROR };
    }
    if (!state.error && !interrupted && state.finished) {
      for (const event of pending) await send(`data: ${event}\n\n`);
      // Info: (20261219 - Luphia) 正常結束。上游沒回報用量時（不支援 include_usage）以估算值入帳
      const usage = state.usage ?? estimateCompatUsage(state, t.estimatedInputTokens);
      await settle({ status: clientGone ? "aborted" : "ok", ...charge(usage), upstreamId, errorCode: state.usage ? undefined : "usage_estimated", finishReason: classifyFinish(state.finishReason, { text: state.sawText, tools: state.sawToolCalls }) });
      if (key.captureKnowledge && collector && !clientGone) captureKnowledge(deps.saveKnowledge, { key, requestId, modelId: model.id, format: "chat", ...usageFields(usage), preview: previewOf(req.messages), record: chatRecord(req, model.id, collector.message()) });
      await send("data: [DONE]\n\n");
      return;
    }
    // Info: (20261219 - Luphia) 上游沒有正常送完：已產生的內容照樣計費，用量以回報值或估算值為準
    const usage = state.usage ?? estimateCompatUsage(state, t.estimatedInputTokens);
    const code = state.error?.type ?? "upstream_stream_interrupted";
    if (locutus && clientGone) return void (await settle({ status: "aborted", ...charge(usage), upstreamId, errorCode: state.usage ? undefined : "usage_estimated" }));
    await reportStreamError(upstream.checkAvailability, code, Date.now() - started, clientGone);
    await settle({ status: "error", ...charge(usage), upstreamId, errorCode: code });
    const message = code === "structured_output_failed" ? mapUpstreamError(502, { error: { code } }).message
      : code === "tool_choice_failed" ? TOOL_CHOICE_ERROR : "The upstream provider ended the stream unexpectedly.";
    await send(`data: ${JSON.stringify(err(message, "upstream_error", code))}\n\n`);
  });
}
