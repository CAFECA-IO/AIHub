/**
 * Info: (20270102 - Luphia) 定期向上游同步模型清單，並實測已定報價的模型能力。
 * 模型的名稱、規格、能力與上游狀態都由這裡決定；管理者只能調整報價與開放。
 */
import { tier } from "@aihub/billing";
import type { ModelProbe, ModelRow, ProviderRow, SyncedModel, SyncSummary } from "@aihub/db";
import {
  ANTHROPIC_VERSION,
  BadRequestError,
  estimateInput,
  listUpstreamModels,
  prepareCompatRequest,
  prepareResponsesRequest,
  resolveSpec,
  toAnthropicRequest,
  toCapabilities,
  UpstreamListError,
  wantsResponsesApi,
  type ChatCompletionRequest,
  type ModelInfo,
  type ProbeCapabilities,
  type UpstreamModel,
} from "@aihub/providers";
import { modelUnavailable } from "./catalog";

export interface CatalogSyncDeps {
  load: () => Promise<{ providers: ProviderRow[]; models: ModelRow[] }>;
  decrypt: (cipher: string, providerId: string) => string;
  env?: Record<string, { apiKey?: string; baseUrl?: string } | undefined>;
  apply: (providerId: string, list: SyncedModel[]) => Promise<SyncSummary>;
  recordSync: (providerId: string, ok: boolean, message: string, source: string | null) => Promise<void>;
  saveProbe: (m: ModelRow, probe: ModelProbe, spec?: { capabilities: Record<string, unknown>; sources: Record<string, string> }) => Promise<void>;
  markUnavailable?: (m: ModelRow, p: ProviderRow) => Promise<boolean>;
  send?: typeof fetch;
  /** Info: (20270102 - Luphia) 每家每次同步最多實測幾個模型（實測會產生少量上游費用） */
  probesPerRun?: number;
  onError?: (message: string, e?: unknown) => void;
}

export interface ProviderSyncResult {
  provider: string;
  ok: boolean;
  message: string;
  summary?: SyncSummary;
  probed?: string[];
}

const PROBE_TIMEOUT_MS = 30_000;
const RETRY_UNAVAILABLE_MS = 24 * 3600_000;
const free = tier({ input: "0", output: "0", cacheRead: "0", cacheWrite5m: "0", cacheWrite1h: "0" });

const TOOL = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get the current weather for a city.",
    parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false },
  },
};
const ASK_TOOL = [{ role: "user", content: "What is the weather in Taipei right now? Use the tool." }];
const SCHEMA = {
  type: "json_schema",
  json_schema: { name: "answer", strict: true, schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false } },
};

/** Info: (20270102 - Luphia) 依資料庫的來源標記還原上游回報的欄位（實測後重算能力時使用） */
export function upstreamFromRow(m: ModelRow): UpstreamModel {
  const src = m.specSources ?? {};
  const caps = toCapabilities(m.capabilities);
  return {
    upstreamId: m.upstreamId,
    name: src.name === "upstream" ? m.name : undefined,
    contextWindow: src.contextWindow === "upstream" ? (m.contextWindow ?? undefined) : undefined,
    maxOutputTokens: src.maxOutputTokens === "upstream" ? (m.maxOutputTokens ?? undefined) : undefined,
    reasoning: src.reasoning === "upstream" ? caps.reasoning : undefined,
    tools: src.tools === "upstream" ? caps.tools : undefined,
    structuredOutputs: src.responseFormat === "upstream" ? caps.responseFormat === "json_schema" : undefined,
  };
}

export function createCatalogSync(deps: CatalogSyncDeps) {
  const send = deps.send ?? fetch;
  const onError = deps.onError ?? ((m, e) => console.error(m, e));
  const perRun = deps.probesPerRun ?? 3;

  const keyOf = (p: ProviderRow): string | undefined => {
    if (p.keyCipher) {
      try {
        return deps.decrypt(p.keyCipher, p.id);
      } catch {
        return undefined;
      }
    }
    return deps.env?.[p.id]?.apiKey || undefined;
  };
  const baseOf = (p: ProviderRow) => deps.env?.[p.id]?.baseUrl || p.baseUrl;

  /** Info: (20270102 - Luphia) 送一個測試請求，經過與正式請求相同的轉換；回傳 HTTP 狀態（本地轉換就拒絕時為 400） */
  async function attempt(p: ProviderRow, key: string, model: ModelInfo, req: ChatCompletionRequest): Promise<{ status: number; body: unknown }> {
    let url: string;
    let headers: Record<string, string>;
    let body: Record<string, unknown>;
    try {
      if (p.kind === "anthropic") {
        body = toAnthropicRequest(req, model).body as unknown as Record<string, unknown>;
        url = new URL("/v1/messages", baseOf(p)).toString();
        headers = { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
      } else {
        const viaResponses = wantsResponsesApi(req, model);
        body = (viaResponses ? prepareResponsesRequest(req, model, estimateInput(req)) : prepareCompatRequest(req, model, p.maxTokensParam)).body;
        url = `${baseOf(p).replace(/\/+$/, "")}/${viaResponses ? "responses" : "chat/completions"}`;
        headers = { authorization: `Bearer ${key}` };
      }
    } catch (e) {
      if (e instanceof BadRequestError) return { status: 400, body: null };
      throw e;
    }
    try {
      const r = await send(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ ...body, stream: false }),
        redirect: "error",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch {
      return { status: 0, body: null };
    }
  }

  /** Info: (20270102 - Luphia) 實測一個模型：基本對話、工具呼叫、強制工具、結構化輸出 */
  async function probe(p: ProviderRow, m: ModelRow): Promise<ModelProbe> {
    const key = keyOf(p);
    if (!key) return { ok: false, message: "沒有可用的上游金鑰，無法實測", tests: {} };
    const caps = toCapabilities(m.capabilities);
    const model: ModelInfo = {
      id: m.id, provider: p.id, upstreamId: m.upstreamId, name: m.name, contextWindow: m.contextWindow, maxOutputTokens: m.maxOutputTokens, prices: [free],
      // Info: (20270102 - Luphia) 以「全部支援」轉換，才能測出上游實際接受哪些參數
      capabilities: { tools: true, toolChoice: "any", parallelToolCalls: true, responseFormat: "json_schema", reasoning: caps.reasoning },
    };
    const tests: Record<string, number> = {};
    const run = async (name: string, req: Omit<ChatCompletionRequest, "model">) => {
      const r = await attempt(p, key, model, { model: m.id, max_tokens: 512, ...req } as ChatCompletionRequest);
      tests[name] = r.status;
      return r;
    };
    const supported = (s: number) => s >= 200 && s < 300;
    const rejected = (s: number) => s === 400 || s === 404 || s === 422;
    const stop = (name: string, s: number): ModelProbe => ({
      ok: false, tests,
      message: `實測中斷：${name} 回應 ${s === 0 ? "連線失敗或逾時" : `HTTP ${s}`}，能力維持原設定`,
    });

    const ping = await run("ping", { messages: [{ role: "user", content: "Reply only OK" }] });
    if (!supported(ping.status)) {
      // Info: (20270102 - Luphia) 只有上游明確說模型不存在才算；其他 404（例如路徑錯誤）視為實測中斷
      if (modelUnavailable(ping.status, ping.body, m.upstreamId)) {
        await deps.markUnavailable?.(m, p).catch(() => false);
        return { ok: false, tests, message: "上游回報模型不存在（HTTP 404）" };
      }
      return stop("基本對話", ping.status);
    }
    const found: ProbeCapabilities = {};
    const tools = await run("tools", { messages: ASK_TOOL, tools: [TOOL], tool_choice: "auto" });
    if (!supported(tools.status) && !rejected(tools.status)) return stop("工具呼叫", tools.status);
    found.tools = supported(tools.status);
    if (found.tools) {
      const forced = await run("forced", { messages: ASK_TOOL, tools: [TOOL], tool_choice: { type: "function", function: { name: "get_weather" } } });
      if (!supported(forced.status) && !rejected(forced.status)) return stop("指定工具", forced.status);
      if (supported(forced.status)) found.toolChoice = "any";
      else {
        const required = await run("required", { messages: ASK_TOOL, tools: [TOOL], tool_choice: "required" });
        if (!supported(required.status) && !rejected(required.status)) return stop("強制工具", required.status);
        found.toolChoice = supported(required.status) ? "required" : "auto";
      }
    }
    const schema = await run("schema", { messages: [{ role: "user", content: "Reply with a JSON object whose answer is OK." }], response_format: SCHEMA });
    if (!supported(schema.status) && !rejected(schema.status)) return stop("json_schema", schema.status);
    if (supported(schema.status)) found.responseFormat = "json_schema";
    else {
      const json = await run("json", { messages: [{ role: "user", content: "Reply with a JSON object whose answer is OK." }], response_format: { type: "json_object" } });
      if (!supported(json.status) && !rejected(json.status)) return stop("json_object", json.status);
      found.responseFormat = supported(json.status) ? "json_object" : "none";
    }
    const label = [
      found.tools ? `工具呼叫（${found.toolChoice === "any" ? "可指定工具" : found.toolChoice === "required" ? "只能 required" : "不能強制"}）` : "不支援工具呼叫",
      found.responseFormat === "json_schema" ? "json_schema" : found.responseFormat === "json_object" ? "只支援 json_object" : "不支援結構化輸出",
    ];
    return { ok: true, tests, capabilities: found, message: `實測完成：${label.join("、")}` };
  }

  async function probeAndSave(p: ProviderRow, m: ModelRow): Promise<ModelProbe> {
    const result = await probe(p, m);
    const spec = result.ok ? resolveSpec(p.id, upstreamFromRow(m), result.capabilities) : undefined;
    await deps.saveProbe(m, result, spec ? { capabilities: spec.capabilities, sources: spec.sources } : undefined);
    return result;
  }

  async function syncOne(p: ProviderRow, rows: ModelRow[]): Promise<ProviderSyncResult> {
    const key = keyOf(p);
    if (!key) return { provider: p.id, ok: false, message: "尚未設定金鑰" };
    let source: string | null = null;
    try {
      const list = await listUpstreamModels({ id: p.id, kind: p.kind, baseUrl: baseOf(p) }, key, send);
      source = list.source;
      const byId = new Map(rows.filter((m) => m.providerId === p.id).map((m) => [m.upstreamId, m]));
      const synced: SyncedModel[] = list.models.map((u) => {
        const spec = resolveSpec(p.id, u, byId.get(u.upstreamId)?.probe?.capabilities);
        return {
          upstreamId: u.upstreamId, name: spec.name, contextWindow: spec.contextWindow, maxOutputTokens: spec.maxOutputTokens,
          capabilities: spec.capabilities, sources: spec.sources, referencePrices: spec.referencePrices,
          lifecycle: u.lifecycle, deprecatedAt: u.deprecatedAt ?? null, retiresAt: u.retiresAt ?? null,
        };
      });
      const summary = await deps.apply(p.id, synced);
      const parts = [
        `上游 ${list.models.length} 個模型`,
        summary.added.length ? `新增 ${summary.added.length}` : null,
        summary.updated.length ? `規格更新 ${summary.updated.length}` : null,
        summary.deprecated.length ? `排定退役 ${summary.deprecated.length}` : null,
        summary.retired.length ? `退役 ${summary.retired.length}` : null,
        summary.missing.length ? `上游移除 ${summary.missing.length}` : null,
        summary.restored.length ? `恢復 ${summary.restored.length}` : null,
        summary.priceNotices.length ? `牌價變動 ${summary.priceNotices.length}` : null,
        summary.missingSkipped ? "清單疑似異常，未下架任何模型" : null,
      ];
      await deps.recordSync(p.id, true, parts.filter(Boolean).join("，"), source);

      // Info: (20270102 - Luphia) 實測：已定報價但還沒實測過的模型，以及被標成 unavailable、超過一天沒重試的模型
      const fresh = (await deps.load()).models.filter((m) => m.providerId === p.id && m.prices.length);
      const now = Date.now();
      const queue = fresh.filter((m) =>
        (m.lifecycle === "active" || m.lifecycle === "deprecated") ? !m.probedAt
          : m.lifecycle === "unavailable" && (!m.probedAt || now - m.probedAt.getTime() > RETRY_UNAVAILABLE_MS));
      const probed: string[] = [];
      for (const m of queue.slice(0, perRun)) {
        const r = await probeAndSave(p, m);
        probed.push(m.id);
        if (!r.ok && /HTTP (401|403|429)|連線失敗/.test(r.message)) break;
      }
      return { provider: p.id, ok: true, message: parts.filter(Boolean).join("，"), summary, probed };
    } catch (e) {
      const message = e instanceof Error ? e.message : "同步失敗";
      await deps.recordSync(p.id, false, message, source).catch(() => {});
      if (!(e instanceof UpstreamListError)) onError(`catalog sync failed for ${p.id}`, e instanceof Error ? e.message : e);
      return { provider: p.id, ok: false, message };
    }
  }

  let running: Promise<ProviderSyncResult[]> | null = null;
  return {
    /** Info: (20270102 - Luphia) 同步全部（或指定的）外部供應商；同時只跑一次 */
    sync(providerId?: string): Promise<ProviderSyncResult[]> {
      if (running) return running;
      running = (async () => {
        const { providers, models } = await deps.load();
        const targets = providers.filter((p) => p.kind !== "locutus" && (!providerId || p.id === providerId));
        const out: ProviderSyncResult[] = [];
        for (const p of targets) out.push(await syncOne(p, models));
        return out;
      })().finally(() => {
        running = null;
      });
      return running;
    },
    /** Info: (20270102 - Luphia) 管理者要求重新實測單一模型 */
    async probe(modelId: string): Promise<ModelProbe | null> {
      const { providers, models } = await deps.load();
      const m = models.find((x) => x.id === modelId);
      const p = m && providers.find((x) => x.id === m.providerId);
      if (!m || !p || p.kind === "locutus") return null;
      return probeAndSave(p, m);
    },
  };
}
