import { getBalanceMicro } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { getSession } from "@/server/session";

export async function GET() {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const balance = await getBalanceMicro(db(), s.account);
  return Response.json({ account: s.account, handle: s.handle, recoveryPending: s.recoveryPending, balanceMicro: balance.toString() });
}
