import type { ModelRow, ProviderRow } from "@aihub/db";
import { MODELS, toCapabilities, toPriceTiers, type ModelInfo } from "@aihub/providers";

/** Info: (20261219 - Luphia) 一個可呼叫的模型與它的上游設定 */
export interface ResolvedModel {
  model: ModelInfo;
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
  list(availableLocutus?: () => Promise<ReadonlySet<string>>): Promise<ModelInfo[]>;
  /** Info: (20261219 - Luphia) 以對外名稱找模型；停用或不存在回傳 null。anthropicAlias 為 true 時也接受 Anthropic 的上游代號（claude-…）。 */
  resolve(id: unknown, o?: { anthropicAlias?: boolean }): Promise<ResolvedModel | null>;
}

/** Info: (20261219 - Luphia) Locutus 供應商沒有上游金鑰；填這個值讓「沒有金鑰就不可用」的檢查通過 */
export const LOCUTUS_NO_KEY = "locutus";

/** Info: (20261219 - Luphia) 這把金鑰看不看得到這個模型：僅限內部的模型對一般金鑰等同不存在 */
export const visibleTo = (m: ResolvedModel, key: { internal?: unknown }): boolean => !m.internalOnly || Boolean(key.internal);

function listedModels(entries: ResolvedModel[], available?: ReadonlySet<string>) {
  return entries.filter((e) => e.apiKey && (e.kind === "locutus" ? available?.has(e.model.upstreamId) : !e.internalOnly)).map((e) => e.model);
}

interface Snapshot {
  stale?: boolean;
  at: number;
  entries: ResolvedModel[];
}

export interface CatalogOptions {
  load: () => Promise<{ providers: ProviderRow[]; models: ModelRow[] }>;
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
export function createCatalog(o: CatalogOptions): Catalog {
  const ttl = o.ttlMs ?? 15_000;
  const now = o.now ?? Date.now;
  const onError = o.onError ?? ((m, e) => console.error(m, e));
  let snap: Snapshot | null = null;
  let loading: Promise<Snapshot> | null = null;

  const build = async (): Promise<Snapshot> => {
    const { providers, models } = await o.load();
    const entries: ResolvedModel[] = [];
    for (const p of providers) {
      if (!p.enabled) continue;
      if (p.kind !== "anthropic" && p.kind !== "openai" && p.kind !== "locutus") continue;
      const env = o.env?.[p.id];
      let apiKey: string | undefined;
      if (p.keyCipher) {
        try {
          apiKey = o.decrypt(p.keyCipher, p.id);
        } catch (e) {
          onError(`cannot decrypt the upstream key of provider ${p.id}; check AIHUB_SECRET_KEY`, e instanceof Error ? e.message : e);
        }
      } else apiKey = p.kind === "locutus" ? LOCUTUS_NO_KEY : env?.apiKey || undefined;
      for (const m of models) {
        if (m.providerId !== p.id || !m.enabled) continue;
        try {
          entries.push({
            model: { id: m.id, provider: p.id, upstreamId: m.upstreamId, name: m.name, contextWindow: m.contextWindow, maxOutputTokens: m.maxOutputTokens, prices: toPriceTiers(m.prices), capabilities: toCapabilities(m.capabilities) },
            kind: p.kind,
            ...(p.kind === "locutus" ? { internalOnly: true } : {}),
            baseUrl: env?.baseUrl || p.baseUrl,
            apiKey,
            maxTokensParam: p.maxTokensParam,
          });
        } catch (e) {
          onError(`model ${m.id} has invalid prices and is unavailable`, e instanceof Error ? e.message : e);
        }
      }
    }
    return { at: now(), entries };
  };

  const get = async (refresh = false): Promise<Snapshot> => {
    if (!refresh && snap && now() - snap.at < ttl) return snap;
    loading ??= build()
      .then((s) => (snap = s))
      .catch((e) => {
        onError("catalog load failed", e);
        if (!snap) throw e;
        // Info: (20261219 - Luphia) 沿用舊資料，過一個快取週期再試
        return (snap = { ...snap, at: now(), stale: true });
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  return {
    list: async (available) => {
      // Info: (20261219 - Luphia) 內部清單重新核對開放設定，讀取失敗時只沿用公開模型。
      const snapshot = await get(Boolean(available));
      return listedModels(snapshot.entries, snapshot.stale ? undefined : await available?.());
    },
    resolve: async (id, opt) => {
      if (typeof id !== "string") return null;
      const { entries } = await get();
      return entries.find((e) => e.model.id === id) ?? (opt?.anthropicAlias ? entries.find((e) => e.kind === "anthropic" && e.model.upstreamId === id) : undefined) ?? null;
    },
  };
}

/** Info: (20261219 - Luphia) 測試用：固定的 Anthropic 模型目錄 */
export function staticCatalog(upstream: { apiKey?: string; baseUrl: string }, extra: ResolvedModel[] = []): Catalog {
  const entries: ResolvedModel[] = [...MODELS.map((model) => ({ model, kind: "anthropic" as const, baseUrl: upstream.baseUrl, apiKey: upstream.apiKey, maxTokensParam: "max_tokens" })), ...extra];
  return {
    list: async (available) => listedModels(entries, await available?.()),
    resolve: async (id, opt) => entries.find((e) => e.model.id === id) ?? (opt?.anthropicAlias ? entries.find((e) => e.kind === "anthropic" && e.model.upstreamId === id) : undefined) ?? null,
  };
}
