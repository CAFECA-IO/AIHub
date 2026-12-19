import { setUserDisabled } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

/** Info: (20261219 - Luphia) 停用或恢復帳號。停用後該帳號的 API 金鑰與登入都立即失效；餘額與紀錄保留。 */
export async function POST(req: Request, { params }: { params: Promise<{ account: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  const account = (await params).account.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(account)) return jsonError(400, "invalid_account", "帳號需為 0x 開頭的 40 位十六進位地址");
  const body = (await req.json().catch(() => null)) as { disabled?: unknown } | null;
  if (typeof body?.disabled !== "boolean") return jsonError(400, "invalid_request", "需要 disabled（true 或 false）");
  // Info: (20261219 - Luphia) 避免管理者把自己鎖在外面
  if (body.disabled && account === s.account.toLowerCase()) return jsonError(400, "cannot_disable_self", "不能停用自己的帳號");

  if (!(await setUserDisabled(db(), account, body.disabled))) return jsonError(404, "account_not_found", "找不到這個帳號");
  logAdminAction(s.account, body.disabled ? "disable_user" : "enable_user", { account });
  return Response.json({ account, disabled: body.disabled });
}
