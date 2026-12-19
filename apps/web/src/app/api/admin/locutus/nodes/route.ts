import { normalizeNodeAddress, upsertLocutusNode } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

/** Info: (20261219 - Luphia) 登錄 Locutus 節點，或修改已登錄節點的名稱。登錄後節點下一次連線（最慢 60 秒內重試）就會通過。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  const body = (await req.json().catch(() => null)) as { address?: unknown; name?: unknown } | null;
  const address = typeof body?.address === "string" ? normalizeNodeAddress(body.address) : null;
  if (!address) return jsonError(400, "invalid_address", "節點地址需為 0x 開頭的 40 個十六進位字元");
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 60) return jsonError(400, "invalid_name", "名稱需為 1 到 60 個字");

  await upsertLocutusNode(db(), address, name);
  logAdminAction(s.account, "register_locutus_node", { node: address, name });
  return Response.json({ ok: true, address });
}
