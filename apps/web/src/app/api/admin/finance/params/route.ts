import { setFinanceParams } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

const NUM = /^\d{1,7}(\.\d{1,4})?$/;

/** Info: (20261219 - Luphia) 儲存估算參數 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const fx = typeof b?.fxRatePercent === "string" ? b.fxRatePercent.trim() : "";
  const hw = typeof b?.hwMonthlyUsd === "string" ? b.hwMonthlyUsd.trim() : "";
  if (!NUM.test(fx) || Number(fx) > 20) return jsonError(400, "invalid_fx", "換匯成本率需為 0 到 20 之間的數字（%）");
  if (!NUM.test(hw) || Number(hw) > 100_000) return jsonError(400, "invalid_hw", "每月硬體成本需為 0 到 100,000 之間的數字（USD）");
  if (b?.fxBase !== "upstream" && b?.fxBase !== "deposits") return jsonError(400, "invalid_base", "請選擇換匯基礎");
  await setFinanceParams(db(), s.account, { fxRatePercent: Number(fx).toFixed(2), fxBase: b.fxBase, hwMonthlyUsd: Number(hw).toFixed(2) });
  logAdminAction(s.account, "set_finance_params", { fxRatePercent: fx, fxBase: b.fxBase, hwMonthlyUsd: hw });
  return Response.json({ ok: true });
}
