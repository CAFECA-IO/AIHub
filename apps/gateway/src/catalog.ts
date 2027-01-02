import { tier } from "@aihub/billing";
import type { locutusSupply } from "@aihub/providers";
import { classifyHealth, probeModel } from "./health";
import { healthLookup, lifecycleNotice, modelRoutable, revisionOf, type Health, type Observation, type ModelRow, type ProviderRow } from "@aihub/db";
import { MODELS, toCapabilities, toPriceTiers, type ModelInfo } from "@aihub/providers";

/** Info: (20261219 - Luphia) 一個可呼叫的模型與它的上游設定 */
export interface ResolvedModel {
  model: ModelInfo;
  revision?: string;
  checkAvailability?: (status: number, body: unknown, latencyMs?: number, probe?: boolean) => Promise<void>;
  /** Info: (20261219 - Luphia) 上游協定；locutus 是經集線器派給 Locutus 節點的 OpenAI 相容格式（沒有網址與金鑰） */
  kind: "anthropic" | "openai" | "locutus";
  /** Info: (20261219 - Luphia) 只有內部服務金鑰可以呼叫，不列在公開清單（Locutus 節點的模型） */
  internalOnly?: boolean;
  baseUrl: string;
  /** Info: (20261219 - Luphia) 沒設定金鑰時為 undefined；端點回 503 */
  apiKey?: string;
  maxTokensParam: string;
}

export interface Catalog {
  /** Info: (20261219 - Luphia) 預設只列公開模型，內部查詢另提供即時可接單的上游代號 */
  list(internal?: boolean): Promise<ModelInfo[]>;
  /** Info: (20261219 - Luphia) 以對外名稱找模型；停用或不存在回傳 null。anthropicAlias 為 true 時也接受 Anthropic 的上游代號（claude-…）。 */
  resolve(id: unknown, o?: { anthropicAlias?: boolean; includeBusyLocutus?: boolean }): Promise<ResolvedModel | null>;
  /** Info: (20270102 - Luphia) 開放過、但上游已退役或下架的模型：回傳說明（英文），其他情況回傳 null */
  notice?(id: unknown): Promise<string | null>;
}

/** Info: (20261219 - Luphia) Locutus 供應商沒有上游金鑰；填這個值讓「沒有金鑰就不可用」的檢查通過 */
export const LOCUTUS_NO_KEY = "locutus";

/** Info: (20261219 - Luphia) 這把金鑰看不看得到這個模型：僅限內部的模型對一般金鑰等同不存在 */
export const visibleTo = (m: ResolvedModel, key: { internal?: unknown }): boolean => !m.internalOnly || Boolean(key.internal);

function listedModels(entries: ResolvedModel[], available?: ReadonlySet<string>) {
  return entries.filter((e) => e.apiKey && (e.kind === "locutus" ? available?.has(e.model.upstreamId) : !e.internalOnly)).map((e) => e.model);
}

interface Snapshot {
  at: number;
  entries: ResolvedModel[];
  pending: Array<{ p: ProviderRow; m: ModelRow; entry: ResolvedModel; health?: Health; providerDown: boolean; lastAttempt: number }>;
  notices: Map<string, string>;
}

const free = tier({ input: "0", output: "0", cacheRead: "0", cacheWrite5m: "0", cacheWrite1h: "0" });
/** Info: (20261227 - Luphia) 不因路徑錯誤、限流、帳戶額度或工具不支援而停用模型。 */
export function modelUnavailable(status: number, body: unknown, id: string): boolean {
  if (status !== 404 || !id) return false;
  const error = ((Array.isArray(body) ? body[0] : body) as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  if (error?.code === "model_not_found") return true;
  if (typeof error?.message !== "string") return false;
  const message = error.message.toLowerCase();
  const model = id.toLowerCase();
  return [model, "models/" + model].some((name) =>
    ["is no longer available", "has been retired", "has been discontinued", "does not exist"].some((reason) =>
      ["model ", "this model "].some((prefix) => message.startsWith(prefix + name + " " + reason))));
}

export interface CatalogOptions {
  observe?: (p: ProviderRow, m: ModelRow, result: Observation) => Promise<boolean>;
  claim?: (p: ProviderRow, m: ModelRow, target: string, revision: string, checkedAt: Date | null) => Promise<boolean>;
  /** Info: (20270102 - Luphia) 上游回報模型不存在時標成 unavailable（停止派送，不改管理者的開放設定） */
  markUnavailable?: (model: ModelRow, provider: ProviderRow) => Promise<boolean>;
  live?: (includeBusy?: boolean) => Promise<ReturnType<typeof locutusSupply>>;
  load: () => Promise<{ providers: ProviderRow[]; models: ModelRow[]; health?: Health[] }>;
  /** Info: (20261219 - Luphia) 解開資料庫裡的上游金鑰；失敗時丟出例外 */
  decrypt: (cipher: string, providerId: string) => string;
  /** Info: (20261219 - Luphia) 環境變數提供的金鑰與網址（資料庫沒設定金鑰時使用），以供應商 id 為鍵 */
  env?: Record<string, { apiKey?: string; baseUrl?: string } | undefined>;
  /** Info: (20261219 - Luphia) 快取秒數；後臺的異動最慢這麼久後生效 */
  ttlMs?: number;
  now?: () => number;
  onError?: (message: string, e?: unknown) => void;
}

/** Info: (20261219 - Luphia) 資料庫的模型目錄，帶短時間快取；讀取失敗時沿用上一份 */
export function createCatalog(o: CatalogOptions): Catalog & { scan: () => Promise<void> } {
  const ttl = o.ttlMs ?? 15_000;
  const now = o.now ?? Date.now;
  const onError = o.onError ?? ((m, e) => console.error(m, e));
  let snap: Snapshot | null = null;
  let loading: Promise<Snapshot> | null = null;

  const build = async (): Promise<Snapshot> => {
    const { providers, models, health = [] } = await o.load();
    const pending: Snapshot["pending"] = [];
    const healthOf = healthLookup(health);
    const entries: ResolvedModel[] = [];
    const notices = new Map<string, string>();
    for (const p of providers) {
      if (!p.enabled) continue;
      if (p.kind !== "anthropic" && p.kind !== "openai") continue;
      const env = o.env?.[p.id];
      let apiKey: string | undefined;
      if (p.keyCipher) {
        try {
          apiKey = o.decrypt(p.keyCipher, p.id);
        } catch (e) {
          onError(`cannot decrypt the upstream key of provider ${p.id}; check AIHUB_SECRET_KEY`, e instanceof Error ? e.message : e);
        }
      } else apiKey = env?.apiKey || undefined;
      for (const m of models) {
        if (m.providerId !== p.id || !m.enabled) continue;
        // Info: (20270102 - Luphia) 未定報價，或上游已退役、已從清單移除、回報不存在的模型不派送
        if (!modelRoutable(m)) {
          const notice = lifecycleNotice(m);
          if (notice) {
            notices.set(m.id, notice);
            // Info: (20270102 - Luphia) /v1/messages 接受 Anthropic 的上游代號（claude-…），也要能說明原因
            if (p.kind === "anthropic" && !notices.has(m.upstreamId)) notices.set(m.upstreamId, notice);
          }
          continue;
        }
        try {
          const entry: ResolvedModel = {
            model: {
              id: m.id,
              provider: p.id,
              upstreamId: m.upstreamId,
              name: m.name,
              contextWindow: m.contextWindow,
              maxOutputTokens: m.maxOutputTokens,
              prices: toPriceTiers(m.prices),
              capabilities: toCapabilities(m.capabilities),
              ...(m.lifecycle === "deprecated" && m.retiresAt ? { retiresAt: m.retiresAt.toISOString() } : {}),
              ...(m.lifecycle === "deprecated" && m.deprecatedAt ? { deprecatedAt: m.deprecatedAt.toISOString() } : {}),
            },
            checkAvailability: async (status, body, latency = 0, probe = false) => {
              try {
                if (!modelUnavailable(status, body, m.upstreamId)) {
                  const result = classifyHealth(status, body, latency, probe);
                  if (result && await o.observe?.(p, m, result)) {
                    if (loading) await loading;
                    snap = null;
                  }
                  return;
                }
                if (await o.markUnavailable?.(m, p)) {
                  if (loading) await loading;
                  if (snap) snap.entries = snap.entries.filter((entry) => entry.model.id !== m.id);
                }
              } catch (e) {
                onError("Failed to update unavailable model " + m.id, e instanceof Error ? e.name : "error");
              }
            },
            kind: p.kind,
            baseUrl: env?.baseUrl || p.baseUrl,
            apiKey,
            maxTokensParam: p.maxTokensParam,
          };
          const provider = healthOf(p);
          const model = healthOf(p, m);
          const providerDown = Boolean(provider?.isolated);
          if (!providerDown && !model?.isolated) entries.push(entry);
          if (apiKey) pending.push({ p, m, entry, health: providerDown ? provider : model, providerDown, lastAttempt: model?.checkedAt?.getTime() ?? 0 });
        } catch (e) {
          onError(`model ${m.id} has invalid prices and is unavailable`, e instanceof Error ? e.message : e);
        }
      }
    }
    return { at: now(), entries, pending, notices };
  };

  const get = async (): Promise<Snapshot> => {
    if (snap && now() - snap.at < ttl) return snap;
    loading ??= build()
      .then((s) => (snap = s))
      .catch((e) => {
        onError("catalog load failed", e);
        if (!snap) throw e;
        // Info: (20261219 - Luphia) 沿用舊資料，過一個快取週期再試
        return (snap = { ...snap, at: now() });
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  // Info: (20261219 - Luphia) 節點模型不走目錄快取，讀不到授權時也不沿用上次的狀態。
  const live = async (includeBusy = false): Promise<ResolvedModel[]> => {
    try {
      const supply = (await o.live?.(includeBusy)) ?? [];
      return supply
        .filter((m) => m.allowed.length)
        .map((m) => ({
          kind: "locutus",
          internalOnly: true,
          baseUrl: "hub:",
          apiKey: LOCUTUS_NO_KEY,
          maxTokensParam: "max_tokens",
          revision: m.revision,
          model: {
            id: "locutus/" + m.id,
            provider: "locutus",
            upstreamId: m.id,
            name: m.id,
            contextWindow: m.context,
            maxOutputTokens: m.maxOutputTokens,
            prices: [free],
            capabilities: m.capabilities,
          },
        }));
    } catch (e) {
      onError("Locutus status unavailable", e);
      return [];
    }
  };
  return {
    scan: async () => {
      if (!o.claim) return;
      const blocked = new Set<string>();
      // Info: (20261227 - Luphia) 恢復供應商時優先試最久未檢查的模型，避免單一故障模型阻斷其他模型恢復。
      const { pending } = await build();
      for (const { p, m, entry, health, providerDown } of pending.sort((a, b) => a.lastAttempt - b.lastAttempt)) {
        if (blocked.has(p.id)) continue;
        const delay = health?.reason ? 5 * 60_000 : 6 * 3600_000;
        if (health?.checkedAt && now() - health.checkedAt.getTime() < delay) continue;
        if (providerDown) blocked.add(p.id);
        if (!await o.claim(p, m, providerDown ? p.id : m.id, revisionOf(p, providerDown ? undefined : m), health?.checkedAt ?? null)) continue;
        if (await probeModel(entry)) blocked.add(p.id);
      }
    },
    list: async (internal) => {
      const snapshot = await get();
      const models = listedModels(snapshot.entries);
      if (internal) models.push(...(await live()).map((e) => e.model));
      return models;
    },
    notice: async (id) => {
      if (typeof id !== "string") return null;
      return (await get()).notices.get(id) ?? null;
    },
    resolve: async (id, opt) => {
      if (typeof id !== "string") return null;
      if (id.startsWith("locutus/")) return (await live(opt?.includeBusyLocutus)).find((e) => e.model.id === id) ?? null;
      const { entries } = await get();
      return entries.find((e) => e.model.id === id) ?? (opt?.anthropicAlias ? entries.find((e) => e.kind === "anthropic" && e.model.upstreamId === id) : undefined) ?? null;
    },
  };
}

/** Info: (20261219 - Luphia) 測試用：固定的 Anthropic 模型目錄 */
export function staticCatalog(upstream: { apiKey?: string; baseUrl: string }, extra: ResolvedModel[] = [], available?: () => ReadonlySet<string>): Catalog {
  const entries: ResolvedModel[] = [
    ...MODELS.map((model) => ({ model, kind: "anthropic" as const, baseUrl: upstream.baseUrl, apiKey: upstream.apiKey, maxTokensParam: "max_tokens" })),
    ...extra,
  ];
  return {
    list: async (internal) => listedModels(entries, internal ? available?.() : undefined),
    resolve: async (id, opt) =>
      entries.find((e) => e.model.id === id) ?? (opt?.anthropicAlias ? entries.find((e) => e.kind === "anthropic" && e.model.upstreamId === id) : undefined) ?? null,
  };
}
