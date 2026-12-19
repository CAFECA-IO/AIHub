import { deleteAllKnowledge, deleteKnowledgeItem } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { getSession } from "@/server/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Info: (20261219 - Luphia) 刪除自己的知識經驗：{id} 刪一筆，{all: true} 刪全部。刪除後無法復原。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const b = (await req.json().catch(() => null)) as { id?: unknown; all?: unknown } | null;
  if (b?.all === true) {
    const n = await deleteAllKnowledge(db(), { account: s.account });
    console.log(JSON.stringify({ event: "knowledge_deleted_all", account: s.account, count: n }));
    return Response.json({ ok: true, deleted: n });
  }
  if (typeof b?.id !== "string" || !UUID.test(b.id)) return jsonError(400, "invalid_request", "需要 id 或 all");
  if (!(await deleteKnowledgeItem(db(), { account: s.account }, b.id))) return jsonError(404, "not_found", "找不到這筆知識經驗");
  return Response.json({ ok: true, deleted: 1 });
}
