import { createEstimate, decideEstimate } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { availableModels } from "@/server/catalog";
import { db } from "@/server/db";
import { EstimateError, runEstimate } from "@/server/estimate";
import { jsonError, requireSameOrigin } from "@/server/http";

export const maxDuration = 200;

/** Info: (20261219 - Luphia) action=run：以 AI 估算；action=apply／discard：套用或放棄待決定的估算 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;

  if (b?.action === "apply" || b?.action === "discard") {
    if (typeof b.id !== "string" || !(await decideEstimate(db(), s.account, b.id, b.action === "apply"))) return jsonError(404, "not_found", "找不到待決定的估算");
    logAdminAction(s.account, `${b.action}_finance_estimate`, { estimate: b.id });
    return Response.json({ ok: true });
  }
  if (b?.action !== "run") return jsonError(400, "invalid_request", "不支援的操作");

  const modelId = typeof b.modelId === "string" ? b.modelId : "";
  if (!(await availableModels()).some((m) => m.id === modelId)) return jsonError(400, "invalid_model", "請選擇目前開放的模型");
  const context = typeof b.context === "string" ? b.context.slice(0, 1000) : "";
  try {
    const r = await runEstimate(modelId, context);
    const id = await createEstimate(db(), { context: context.trim() || null, modelId, ...r, createdBy: s.account });
    logAdminAction(s.account, "run_finance_estimate", { estimate: id, model: modelId });
    return Response.json({ ok: true, id });
  } catch (e) {
    if (e instanceof EstimateError) return jsonError(502, "estimate_failed", e.message);
    throw e;
  }
}
