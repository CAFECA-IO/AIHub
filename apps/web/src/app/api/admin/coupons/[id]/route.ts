import { disableCoupon } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Info: (20261219 - Luphia) 停用優惠券（不可恢復）。已兌換的點數不受影響。 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const id = (await params).id;
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (body?.action !== "disable") return jsonError(400, "invalid_request", "不支援的操作");
  if (!UUID.test(id) || !(await disableCoupon(db(), id))) return jsonError(404, "not_found", "找不到這張優惠券，或它已停用");
  logAdminAction(s.account, "disable_coupon", { coupon: id });
  return Response.json({ ok: true });
}
