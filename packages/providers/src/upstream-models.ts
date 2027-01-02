/**
 * Info: (20270102 - Luphia) 向各家上游查詢「目前有哪些模型」，整理成同一種格式。
 * 模型目錄以這裡的結果為準：新模型自動登錄、上游移除或退役的模型自動下架。
 * 各家提供的欄位差異很大（OpenAI、DeepSeek 只有代號），缺的欄位由 known-models.ts 的內建值與能力實測補上。
 */
import { ANTHROPIC_VERSION } from "./anthropic";

export type Lifecycle = "active" | "deprecated" | "retired";

/** Info: (20270102 - Luphia) 一列價格（美元／百萬 token 的字串），與資料庫 models.prices 相同 */
export interface PriceRow {
  minPromptTokens: number;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite5m: string;
  cacheWrite1h: string;
}

export interface UpstreamModel {
  upstreamId: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** Info: (20270102 - Luphia) 只有 Anthropic 會回報；DashScope 以預定下線時間推得 deprecated */
  lifecycle?: Lifecycle;
  deprecatedAt?: string;
  retiresAt?: string;
  /** Info: (20270102 - Luphia) 上游宣告的能力；沒有宣告時為 undefined */
  reasoning?: boolean;
  tools?: boolean;
  structuredOutputs?: boolean;
  /** Info: (20270102 - Luphia) 上游公布的牌價（xAI、DashScope），只用來預填報價 */
  prices?: PriceRow[];
}

export interface UpstreamList {
  models: UpstreamModel[];
  /** Info: (20270102 - Luphia) 實際查詢的端點（給管理者看資料來源） */
  source: string;
}

export interface ProviderEndpoint {
  id: string;
  kind: string;
  baseUrl: string;
}

export class UpstreamListError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Send = typeof fetch;
type Json = Record<string, unknown>;

const TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

/** Info: (20270102 - Luphia) 不是對話模型的代號（向量、語音、圖片、影片、審核等）；閘道只轉送對話 */
const NON_CHAT = /(embed|tts|whisper|transcri|speech|dall-e|gpt-image|imagen|-image|image-|veo|sora|lyria|audio|realtime|live|moderation|rerank|aqa|robotics|babbage|davinci|computer-use)/i;
export const isChatModelId = (id: string): boolean => !NON_CHAT.test(id);

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const supported = (v: unknown): boolean | undefined => (isObj(v) ? bool(v.supported) : undefined);
const iso = (v: unknown): string | undefined => {
  const s = str(v);
  if (!s) return undefined;
  const t = Date.parse(s.includes("T") || s.endsWith("Z") ? s : s.replace(" ", "T") + "Z");
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : undefined;
};

/** Info: (20270102 - Luphia) 數字 → 最多 6 位小數的價格字串 */
export function usdString(n: number): string | undefined {
  if (!Number.isFinite(n) || n < 0) return undefined;
  return n.toFixed(6).replace(/\.?0+$/, "") || "0";
}

const row = (minPromptTokens: number, input: string, output: string, cacheRead?: string, cacheWrite?: string): PriceRow => ({
  minPromptTokens,
  input,
  output,
  cacheRead: cacheRead ?? input,
  cacheWrite5m: cacheWrite ?? input,
  cacheWrite1h: cacheWrite ?? input,
});

async function getJson(send: Send, url: string, headers: Record<string, string>): Promise<unknown> {
  let r: Response;
  try {
    r = await send(url, { headers, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new UpstreamListError(0, (e as Error).name === "TimeoutError" ? "連線逾時" : "無法連線到上游");
  }
  if (!r.ok) {
    await r.body?.cancel().catch(() => {});
    throw new UpstreamListError(r.status, r.status === 401 || r.status === 403 ? `金鑰被上游拒絕（HTTP ${r.status}）` : `上游回應 HTTP ${r.status}`);
  }
  try {
    return await r.json();
  } catch {
    throw new UpstreamListError(502, "上游回應不是 JSON");
  }
}

const trim = (base: string) => base.replace(/\/+$/, "");

/** Info: (20270102 - Luphia) Anthropic：有顯示名稱、上下文、輸出上限、能力與生命週期（含已退役的模型） */
async function anthropic(p: ProviderEndpoint, key: string, send: Send): Promise<UpstreamList> {
  const headers = { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
  const base = `${trim(p.baseUrl)}/v1/models?limit=1000&lifecycle[]=active&lifecycle[]=deprecated&lifecycle[]=retired`;
  const models: UpstreamModel[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    let body: unknown;
    try {
      body = await getJson(send, after ? `${base}&after_id=${encodeURIComponent(after)}` : base, headers);
    } catch (e) {
      // Info: (20270102 - Luphia) 舊版 API 不認得 lifecycle 參數時改用預設清單（只有使用中與已棄用）
      if (page === 0 && e instanceof UpstreamListError && e.status === 400) body = await getJson(send, `${trim(p.baseUrl)}/v1/models?limit=1000`, headers);
      else throw e;
    }
    const b = body as { data?: unknown; has_more?: unknown; last_id?: unknown };
    for (const m of Array.isArray(b.data) ? (b.data as Json[]) : []) {
      const id = str(m.id);
      if (!id) continue;
      const caps = isObj(m.capabilities) ? m.capabilities : {};
      const lifecycle = m.lifecycle === "deprecated" || m.lifecycle === "retired" ? m.lifecycle : m.lifecycle === "active" ? "active" : undefined;
      models.push({
        upstreamId: id,
        name: str(m.display_name),
        contextWindow: int(m.max_input_tokens),
        maxOutputTokens: int(m.max_tokens),
        lifecycle,
        deprecatedAt: iso(m.deprecated_at),
        retiresAt: iso(m.retires_at),
        reasoning: supported(caps.thinking),
        structuredOutputs: supported(caps.structured_outputs),
      });
    }
    if (b.has_more !== true || !str(b.last_id)) break;
    after = str(b.last_id);
  }
  return { models, source: "GET /v1/models" };
}

/** Info: (20270102 - Luphia) Gemini：用原生的 models.list（OpenAI 相容介面的清單沒有上下文與思考能力） */
async function google(p: ProviderEndpoint, key: string, send: Send): Promise<UpstreamList> {
  const base = trim(p.baseUrl).replace(/\/openai$/, "");
  const models: UpstreamModel[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${base}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`;
    const b = (await getJson(send, url, { "x-goog-api-key": key })) as { models?: unknown; nextPageToken?: unknown };
    for (const m of Array.isArray(b.models) ? (b.models as Json[]) : []) {
      const id = str(m.name)?.replace(/^models\//, "");
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!id || !methods.includes("generateContent")) continue;
      models.push({ upstreamId: id, name: str(m.displayName), contextWindow: int(m.inputTokenLimit), maxOutputTokens: int(m.outputTokenLimit), reasoning: bool(m.thinking) });
    }
    token = str(b.nextPageToken);
    if (!token) break;
  }
  return { models, source: "GET /v1beta/models" };
}

/** Info: (20270102 - Luphia) xAI：清單附上下文與牌價（美分／一億 token） */
async function xai(p: ProviderEndpoint, key: string, send: Send): Promise<UpstreamList> {
  const b = (await getJson(send, `${trim(p.baseUrl)}/models`, { authorization: `Bearer ${key}` })) as { data?: unknown };
  const cents = (v: unknown) => (typeof v === "number" && v >= 0 ? usdString(v / 10_000) : undefined);
  const models = (Array.isArray(b.data) ? (b.data as Json[]) : []).flatMap((m): UpstreamModel[] => {
    const id = str(m.id);
    if (!id) return [];
    const input = cents(m.prompt_text_token_price);
    const output = cents(m.completion_text_token_price);
    const prices = input && output ? [row(0, input, output, cents(m.cached_prompt_text_token_price))] : undefined;
    const longIn = cents(m.prompt_text_token_price_long_context);
    const longOut = cents(m.completion_text_token_price_long_context);
    // Info: (20270102 - Luphia) 長上下文的門檻上游沒有給，由內建值補（resolveSpec）；這裡先以 -1 標記
    if (prices && longIn && longOut && (longIn !== input || longOut !== output)) prices.push(row(-1, longIn, longOut, cents(m.cached_prompt_text_token_price_long_context)));
    return [{ upstreamId: id, contextWindow: int(m.context_length), prices }];
  });
  return { models, source: "GET /v1/models" };
}

/** Info: (20270102 - Luphia) Kimi：清單附上下文與是否思考 */
async function moonshot(p: ProviderEndpoint, key: string, send: Send): Promise<UpstreamList> {
  const b = (await getJson(send, `${trim(p.baseUrl)}/models`, { authorization: `Bearer ${key}` })) as { data?: unknown };
  const models = (Array.isArray(b.data) ? (b.data as Json[]) : []).flatMap((m): UpstreamModel[] => {
    const id = str(m.id);
    return id ? [{ upstreamId: id, contextWindow: int(m.context_length), reasoning: bool(m.supports_reasoning) }] : [];
  });
  return { models, source: "GET /v1/models" };
}

/** Info: (20270102 - Luphia) DashScope 價格區間名稱（例如 32k<Input<=128k）→ 級距門檻 */
function rangeStart(name: string | undefined): number | null {
  if (!name || /^default$/i.test(name)) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*([km]?)\s*</i.exec(name.trim());
  if (!m) return /^(input)?\s*<=?/i.test(name.trim()) ? 0 : null;
  const suffix = (m[2] ?? "").toLowerCase();
  const unit = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  return Math.round(Number(m[1]) * unit) + 1;
}

function dashscopePrices(raw: unknown): PriceRow[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows: PriceRow[] = [];
  for (const interval of raw as Json[]) {
    const start = rangeStart(str(interval.range_name));
    if (start === null || !Array.isArray(interval.prices)) continue;
    let input: string | undefined, output: string | undefined, cacheRead: string | undefined, cacheWrite: string | undefined;
    for (const item of interval.prices as Json[]) {
      const label = `${str(item.price_name) ?? ""} ${str(item.type) ?? ""}`.toLowerCase();
      const unit = (str(item.price_unit) ?? "").toLowerCase();
      const value = Number(str(item.price) ?? NaN);
      if (!Number.isFinite(value) || /image|audio|video|search|thinking|reasoning/.test(label)) continue;
      // Info: (20270102 - Luphia) 只接受「每百萬 token」或「每千 token」的單位，其他單位不猜
      const perMillion = /million|1m|百万|百萬/.test(unit) ? value : /thousand|1k|千/.test(unit) ? value * 1000 : NaN;
      const usd = usdString(perMillion);
      if (!usd) continue;
      if (/cache|缓存|快取/.test(label)) {
        if (/creat|write|写入/.test(label)) cacheWrite ??= usd;
        else cacheRead ??= usd;
      } else if (/input|输入|輸入/.test(label)) input ??= usd;
      else if (/output|输出|輸出/.test(label)) output ??= usd;
    }
    if (input && output && !rows.some((r) => r.minPromptTokens === start)) rows.push(row(start, input, output, cacheRead, cacheWrite));
  }
  return rows.some((r) => r.minPromptTokens === 0) ? rows.sort((a, b) => a.minPromptTokens - b.minPromptTokens) : undefined;
}

/** Info: (20270102 - Luphia) DashScope：原生的模型清單有上下文、功能、預定下線時間與牌價；讀不到時改用相容介面的代號清單 */
async function dashscope(p: ProviderEndpoint, key: string, send: Send): Promise<UpstreamList> {
  const native = trim(p.baseUrl).replace(/\/compatible-mode\/v1$/, "/api/v1/models");
  if (native === trim(p.baseUrl)) return idsOnly(p, key, send);
  const models: UpstreamModel[] = [];
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = `${native}?providers=qwen&capabilities=TG&language=en-US&page_size=100&page_no=${page}`;
      const b = (await getJson(send, url, { authorization: `Bearer ${key}` })) as { output?: { models?: unknown; total?: unknown } };
      const list = Array.isArray(b.output?.models) ? (b.output.models as Json[]) : [];
      for (const m of list) {
        const id = str(m.model);
        if (!id) continue;
        const info = isObj(m.model_info) ? m.model_info : {};
        const features = Array.isArray(m.features) ? m.features : [];
        const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
        const offline = iso(isObj(m.inference_offline_info) ? m.inference_offline_info.offline_time : undefined);
        models.push({
          upstreamId: id,
          name: str(m.name),
          contextWindow: int(info.context_window) ?? int(info.max_input_tokens),
          maxOutputTokens: int(info.max_output_tokens),
          lifecycle: offline ? (Date.parse(offline) <= Date.now() ? "retired" : "deprecated") : undefined,
          retiresAt: offline,
          reasoning: caps.length ? caps.includes("Reasoning") : undefined,
          tools: features.length ? features.includes("function-calling") : undefined,
          structuredOutputs: features.length ? features.includes("structured-outputs") : undefined,
          prices: dashscopePrices(m.prices),
        });
      }
      const total = typeof b.output?.total === "number" ? b.output.total : 0;
      if (!list.length || models.length >= total) break;
    }
  } catch (e) {
    if (e instanceof UpstreamListError && (e.status === 401 || e.status === 0)) throw e;
    return idsOnly(p, key, send);
  }
  return models.length ? { models, source: "GET /api/v1/models" } : idsOnly(p, key, send);
}

/** Info: (20270102 - Luphia) OpenAI、DeepSeek 等只回代號的 OpenAI 相容清單 */
async function idsOnly(p: ProviderEndpoint, key: string, send: Send): Promise<UpstreamList> {
  const b = (await getJson(send, `${trim(p.baseUrl)}/models`, { authorization: `Bearer ${key}` })) as { data?: unknown };
  const models = (Array.isArray(b.data) ? (b.data as Json[]) : []).flatMap((m): UpstreamModel[] => {
    const id = str(m.id);
    return id ? [{ upstreamId: id }] : [];
  });
  return { models, source: "GET /models" };
}

const ADAPTERS: Record<string, (p: ProviderEndpoint, key: string, send: Send) => Promise<UpstreamList>> = {
  anthropic,
  google,
  xai,
  moonshot,
  dashscope,
};

/** Info: (20270102 - Luphia) 查詢這家供應商目前的對話模型；失敗時丟出 UpstreamListError */
export async function listUpstreamModels(p: ProviderEndpoint, apiKey: string, send: Send = fetch): Promise<UpstreamList> {
  const adapter = ADAPTERS[p.id] ?? (p.kind === "anthropic" ? anthropic : idsOnly);
  const list = await adapter(p, apiKey, send);
  const seen = new Set<string>();
  const models = list.models.filter((m) => {
    if (!/^[\w.:-]{1,120}$/.test(m.upstreamId) || !isChatModelId(m.upstreamId) || seen.has(m.upstreamId)) return false;
    seen.add(m.upstreamId);
    return true;
  });
  return { ...list, models };
}
