import { schema } from "@aihub/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { getSession } from "@/server/session";

const { apiKeys } = schema;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Info: (20261219 - Luphia) 撤銷金鑰：標記停用而不刪除，保留用量紀錄的關聯 */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return jsonError(404, "not_found", "找不到這把金鑰");

  const [row] = await db()
    .update(apiKeys)
    .set({ disabledAt: sql`now()` })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.account, s.account), isNull(apiKeys.disabledAt)))
    .returning({ id: apiKeys.id });
  if (!row) return jsonError(404, "not_found", "找不到這把金鑰");
  return Response.json({ ok: true });
}
