import { getBilling } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { getSession } from "@/server/session";

export async function GET() {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const b = await getBilling(db(), s.account);
  return Response.json({
    account: s.account,
    handle: s.handle,
    recoveryPending: s.recoveryPending,
    billing: {
      status: b.status,
      collateralMicro: b.collateralMicro.toString(),
      tier: b.tier,
      limitMicro: b.limitMicro.toString(),
      owedMicro: b.owedMicro.toString(),
      availableMicro: b.availableMicro.toString(),
      cycleEndsAt: b.cycleEndsAt,
      invoice: b.invoice ? { issuedAt: b.invoice.issuedAt, onTimeUntil: b.invoice.onTimeUntil, overdueAt: b.invoice.overdueAt } : null,
    },
  });
}
