import { changeInternalKey } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { optionalUsd } from "@/server/money";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Info: (20261219 - Luphia) 暫停、恢復、刪除內部金鑰或修改每月預算 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const id = (await params).id;
  if (!UUID.test(id)) return jsonError(404, "not_found", "找不到這把金鑰");
  const body = (await req.json().catch(() => null)) as { action?: unknown; budgetUsd?: unknown } | null;

  const action = body?.action;
  if (action !== "pause" && action !== "resume" && action !== "delete" && action !== "set_budget") {
    return jsonError(400, "invalid_request", "不支援的操作");
  }
  const budgetMicro = action === "set_budget" ? optionalUsd(body?.budgetUsd, "每月預算") : null;
  if (budgetMicro !== null && typeof budgetMicro === "object") return jsonError(400, "invalid_budget", budgetMicro.error);
  const changed = await changeInternalKey(db(), id, s.account, action === "set_budget" ? { action, budgetMicro } : { action });
  if (!changed) return jsonError(409, "key_state_changed", "金鑰已移除或狀態已變更，請重新整理。");
  logAdminAction(s.account, action === "set_budget" ? "set_internal_key_budget" : `${action}_internal_key`, {
    internalKey: id,
    ...(action === "set_budget" ? { budgetMicro: budgetMicro?.toString() ?? null } : {}),
  });
  return Response.json({ ok: true });
}
