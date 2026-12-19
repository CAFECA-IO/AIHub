import { disableInternalKey, setInternalKeyBudget } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { optionalUsd } from "@/server/money";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Info: (20261219 - Luphia) 停用內部金鑰（不可恢復），或修改每月預算 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const id = (await params).id;
  if (!UUID.test(id)) return jsonError(404, "not_found", "找不到這把金鑰");
  const body = (await req.json().catch(() => null)) as { action?: unknown; budgetUsd?: unknown } | null;

  if (body?.action === "disable") {
    if (!(await disableInternalKey(db(), id))) return jsonError(404, "not_found", "找不到這把金鑰，或它已停用");
    logAdminAction(s.account, "disable_internal_key", { internalKey: id });
    return Response.json({ ok: true });
  }
  if (body?.action === "set_budget") {
    const budget = optionalUsd(body.budgetUsd, "每月預算");
    if (budget !== null && typeof budget === "object") return jsonError(400, "invalid_budget", budget.error);
    if (!(await setInternalKeyBudget(db(), id, budget))) return jsonError(404, "not_found", "找不到這把金鑰，或它已停用");
    logAdminAction(s.account, "set_internal_key_budget", { internalKey: id, budgetMicro: budget?.toString() ?? null });
    return Response.json({ ok: true });
  }
  return jsonError(400, "invalid_request", "不支援的操作");
}
