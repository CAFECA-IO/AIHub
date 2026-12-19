import { setPlanFee } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

/** Info: (20261219 - Luphia) 設定月費（只影響之後的扣款） */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const b = (await req.json().catch(() => null)) as { feeUsd?: unknown } | null;
  const fee = typeof b?.feeUsd === "string" ? b.feeUsd.trim() : "";
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(fee) || Number(fee) > 1000) return jsonError(400, "invalid_fee", "月費需為 0 到 1,000 之間的數字（USD，最多兩位小數）");
  await setPlanFee(db(), s.account, Number(fee).toFixed(2));
  logAdminAction(s.account, "set_plan_fee", { feeUsd: fee });
  return Response.json({ ok: true });
}
