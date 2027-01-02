import { decryptSecret, parseSecretKey } from "@aihub/auth";
import { healthLookup, loadHealth, loadCatalog, modelRoutable, type ModelRow, type ProviderRow } from "@aihub/db";
import { db } from "./db";

export type KeyState = "ok" | "env" | "none" | "undecryptable";

/**
 * Info: (20261219 - Luphia) 這家供應商的金鑰狀態：後臺設定且解得開（ok）、Anthropic 沿用環境變數（env）、沒有（none），
 * 或存了但以目前的主金鑰解不開（undecryptable，主金鑰換過時發生，要重新輸入）。
 */
export function keyState(p: ProviderRow): KeyState {
  if (p.keyCipher) {
    try {
      decryptSecret(p.keyCipher, parseSecretKey(process.env.AIHUB_SECRET_KEY), p.id);
      return "ok";
    } catch {
      return "undecryptable";
    }
  }
  return p.id === "anthropic" && process.env.ANTHROPIC_API_KEY ? "env" : "none";
}

/** Info: (20261219 - Luphia) 這家供應商有沒有可用的金鑰 */
export const hasKey = (p: ProviderRow): boolean => {
  const s = keyState(p);
  return s === "ok" || s === "env";
};

/** Info: (20261219 - Luphia) 主金鑰（AIHUB_SECRET_KEY）是否已正確設定；沒設定時無法在後臺儲存上游金鑰 */
export function secretKeyProblem(): string | null {
  try {
    parseSecretKey(process.env.AIHUB_SECRET_KEY);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

export interface CatalogModel extends ModelRow {
  providerName: string;
}

/** Info: (20261219 - Luphia) 目前可呼叫的模型：供應商與模型都啟用、已定報價、上游仍提供，且供應商有金鑰。與匿名查詢 /v1/models 的規則相同。 */
export async function availableModels(): Promise<CatalogModel[]> {
  const { providers, models } = await loadCatalog(db());
  const health = healthLookup(await loadHealth(db()));
  const ok = new Map(providers.filter((p) => p.kind !== "locutus" && p.enabled && hasKey(p) && !health(p)?.isolated).map((p) => [p.id, p]));
  return models.filter((m) => modelRoutable(m) && ok.has(m.providerId) && !health(ok.get(m.providerId)!, m)?.isolated).map((m) => ({ ...m, providerName: ok.get(m.providerId)!.name }));
}

/** Info: (20261219 - Luphia) 所有登錄過的模型代號（含停用的），供用量篩選使用 */
export async function allModelIds(): Promise<string[]> {
  return (await loadCatalog(db())).models.map((m) => m.id);
}

/** Info: (20261219 - Luphia) 每百萬 token 的美元價字串 → 顯示用 */
export const priceLabel = (usd: string): string => `$${Number(usd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
