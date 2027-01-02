import { getModel, ROUTABLE_LIFECYCLES, setModelEnabled, setModelPrices, type PriceTierRow } from "@aihub/db";
import { toPriceTiers } from "@aihub/providers";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { gatewayPost } from "@/server/gateway";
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

/**
 * Info: (20270102 - Luphia) 模型目錄：管理者只能開放／停用與調整報價。
 * 模型的新增、名稱、規格、能力與上游狀態都由上游同步與能力實測決定。
 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = b?.action;
  const id = typeof b?.id === "string" ? b.id : "";
  if (id.startsWith("locutus/")) return jsonError(403, "managed_by_node", "Locutus 模型由節點自動回報，無法手動修改。");
  if (action === "create" || action === "update") return jsonError(400, "managed_by_upstream", "模型由上游清單自動同步，只能調整報價與開放。");
  const m = id ? await getModel(db(), id) : null;
  if (!m) return jsonError(404, "model_not_found", "找不到這個模型");

  switch (action) {
    case "enable": {
      if (!m.prices.length) return jsonError(400, "no_price", "請先設定報價再開放");
      if (!ROUTABLE_LIFECYCLES.includes(m.lifecycle)) return jsonError(400, "upstream_unavailable", "上游已不提供這個模型，無法開放");
      await setModelEnabled(db(), s.account, id, true);
      logAdminAction(s.account, "enable_model", { model: id });
      return Response.json({ ok: true });
    }
    case "disable": {
      await setModelEnabled(db(), s.account, id, false);
      logAdminAction(s.account, "disable_model", { model: id });
      return Response.json({ ok: true });
    }
    case "prices": {
      const prices = parsePrices(b?.prices);
      if (typeof prices === "string") return jsonError(400, "invalid_prices", prices);
      await setModelPrices(db(), s.account, id, prices);
      logAdminAction(s.account, "update_model_price", { model: id });
      return Response.json({ ok: true });
    }
    case "probe": {
      const r = await gatewayPost<{ probe: { ok: boolean; message: string } }>("/internal/catalog/probe", { model: id }, 200_000);
      logAdminAction(s.account, "probe_model", { model: id });
      if (!r.ok) return jsonError(502, "gateway_unavailable", r.reason);
      return Response.json({ ok: r.body.probe.ok, message: r.body.probe.message });
    }
    default:
      return jsonError(400, "invalid_request", "不支援的操作");
  }
}
