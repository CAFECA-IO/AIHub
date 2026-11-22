import { getChainState, requestVault } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { getSession } from "@/server/session";

/** 要求入金位址。chain-worker 會在鏈上建立代幣帳戶，完成後 GET /api/deposit 會回傳位址。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  if (!(await getChainState(db(), "deposit_config"))) return jsonError(503, "deposits_unavailable", "儲值功能尚未開放");
  await requestVault(db(), s.account);
  return Response.json({ ok: true }, { status: 202 });
}
