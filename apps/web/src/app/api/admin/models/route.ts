import { createModel, getModel, getProvider, setModelEnabled, updateModel, type PriceTierRow } from "@aihub/db";
import { capabilityOverrides, toCapabilities, toPriceTiers } from "@aihub/providers";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

const PRICE = /^\d{1,6}(\.\d{1,6})?$/;
const FIELDS = ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"] as const;

function parsePrices(raw: unknown): PriceTierRow[] | string {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 6) return "價格級距需要 1 到 6 列";
  const tiers: PriceTierRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const min = Number(r?.minPromptTokens ?? 0);
    if (!Number.isInteger(min) || min < 0 || min > 100_000_000) return "級距門檻需為 0 以上的整數";
    const t = { minPromptTokens: min } as PriceTierRow;
    for (const f of FIELDS) {
      const v = typeof r?.[f] === "string" ? (r[f] as string).trim() : "";
      if (!PRICE.test(v)) return "價格需為 0 以上的數字，最多 6 位小數";
      t[f] = v;
    }
    tiers.push(t);
  }
  try {
    toPriceTiers(tiers);
  } catch {
    return "需要一列門檻為 0 的基本價格，且門檻不可重複";
  }
  return tiers.sort((a, b) => a.minPromptTokens - b.minPromptTokens);
}

const optInt = (v: unknown): number | null | undefined => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 100_000_000 ? n : undefined;
};

/** Info: (20261219 - Luphia) 模型目錄：啟用／停用、新增、修改規格與價格 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = b?.action;
  if (b?.providerId === "locutus" || (typeof b?.id === "string" && b.id.startsWith("locutus/"))) {
    return jsonError(403, "managed_by_node", "Locutus 模型由節點自動回報，無法手動修改。");
  }

  if (action === "enable" || action === "disable") {
    if (typeof b?.id !== "string" || !(await setModelEnabled(db(), s.account, b.id, action === "enable"))) return jsonError(404, "model_not_found", "找不到這個模型");
    logAdminAction(s.account, `${action}_model`, { model: b.id });
    return Response.json({ ok: true });
  }
  if (action !== "create" && action !== "update") return jsonError(400, "invalid_request", "不支援的操作");

  const name = typeof b?.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 80) return jsonError(400, "invalid_name", "顯示名稱需為 1 到 80 個字元");
  const contextWindow = optInt(b?.contextWindow);
  const maxOutputTokens = optInt(b?.maxOutputTokens);
  if (contextWindow === undefined || maxOutputTokens === undefined) return jsonError(400, "invalid_limits", "上下文長度與輸出上限需為正整數，或留空");
  const prices = parsePrices(b?.prices);
  if (typeof prices === "string") return jsonError(400, "invalid_prices", prices);
  const note = typeof b?.note === "string" && b.note.trim() ? b.note.trim().slice(0, 300) : null;
  // Info: (20261219 - Luphia) 能力只存與預設值不同的欄位；不認得的欄位與值忽略
  const capabilities = capabilityOverrides(toCapabilities(b?.capabilities));
  const fields = { name, contextWindow, maxOutputTokens, prices, note, capabilities };

  if (action === "update") {
    if (typeof b?.id !== "string" || !(await getModel(db(), b.id))) return jsonError(404, "model_not_found", "找不到這個模型");
    await updateModel(db(), s.account, b.id, fields);
    logAdminAction(s.account, "update_model", { model: b.id });
    return Response.json({ ok: true, id: b.id });
  }

  const providerId = typeof b?.providerId === "string" ? b.providerId : "";
  const upstreamId = typeof b?.upstreamId === "string" ? b.upstreamId.trim() : "";
  if (!(await getProvider(db(), providerId))) return jsonError(404, "provider_not_found", "找不到這家供應商");
  if (!/^[\w.:-]{1,120}$/.test(upstreamId)) return jsonError(400, "invalid_upstream_id", "上游模型代號只能包含英數字與 . _ : -");
  const id = await createModel(db(), s.account, { providerId, upstreamId, ...fields });
  if (!id) return jsonError(409, "model_exists", "這個模型已經存在");
  logAdminAction(s.account, "create_model", { model: id });
  return Response.json({ ok: true, id });
}
