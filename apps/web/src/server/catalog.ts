import { parseSecretKey } from "@aihub/auth";
import { loadCatalog, type ModelRow, type ProviderRow } from "@aihub/db";
import { db } from "./db";

/** 這家供應商有沒有可用的金鑰：後臺設定的，或 Anthropic 沿用環境變數 */
export const hasKey = (p: ProviderRow): boolean => Boolean(p.keyCipher) || (p.id === "anthropic" && Boolean(process.env.ANTHROPIC_API_KEY));

/** 主金鑰（AIHUB_SECRET_KEY）是否已正確設定；沒設定時無法在後臺儲存上游金鑰 */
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

/** 目前可呼叫的模型：供應商與模型都啟用，且供應商有金鑰。與閘道 /v1/models 的規則相同。 */
export async function availableModels(): Promise<CatalogModel[]> {
  const { providers, models } = await loadCatalog(db());
  const ok = new Map(providers.filter((p) => p.enabled && hasKey(p)).map((p) => [p.id, p.name]));
  return models.filter((m) => m.enabled && ok.has(m.providerId)).map((m) => ({ ...m, providerName: ok.get(m.providerId)! }));
}

/** 所有登錄過的模型代號（含停用的），供用量篩選使用 */
export async function allModelIds(): Promise<string[]> {
  return (await loadCatalog(db())).models.map((m) => m.id);
}

/** 每百萬 token 的美元價字串 → 顯示用 */
export const priceLabel = (usd: string): string => `$${Number(usd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
