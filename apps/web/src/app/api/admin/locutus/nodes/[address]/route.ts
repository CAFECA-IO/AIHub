import { normalizeNodeAddress, setLocutusNodeEnabled } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { hubDisconnect } from "@/server/locutus";

/** Info: (20261219 - Luphia) 啟用或停用節點。停用時同時切斷它目前的連線，進行中的請求會失敗。 */
export async function POST(req: Request, { params }: { params: Promise<{ address: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  const address = normalizeNodeAddress((await params).address);
  if (!address) return jsonError(404, "not_found", "找不到這個節點");
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (body?.action !== "enable" && body?.action !== "disable") return jsonError(400, "invalid_request", "不支援的操作");
  const enabled = body.action === "enable";

  if (!(await setLocutusNodeEnabled(db(), address, enabled))) return jsonError(404, "not_found", "找不到這個節點");
  const disconnected = enabled ? false : await hubDisconnect(address);
  logAdminAction(s.account, enabled ? "enable_locutus_node" : "disable_locutus_node", { node: address, disconnected });
  return Response.json({ ok: true, disconnected });
}
