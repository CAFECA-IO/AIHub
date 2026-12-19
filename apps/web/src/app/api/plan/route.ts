import { cancelSubscription, setKnowledgeEnabled, subscribe } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { getSession } from "@/server/session";

const usd = (micro: bigint) => `$${(Number(micro) / 1_000_000).toFixed(2)}`;

/** Info: (20261219 - Luphia) 月費方案：subscribe（訂閱或恢復續訂）、cancel、knowledge（開關知識經驗） */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const b = (await req.json().catch(() => null)) as { action?: unknown; enabled?: unknown } | null;

  if (b?.action === "subscribe") {
    const r = await subscribe(db(), s.account);
    if (!r.ok) return r.reason === "already_active" ? jsonError(409, "already_active", "你已經訂閱月費方案") : jsonError(402, "insufficient_balance", `可用額度不足 ${usd(r.feeMicro)}，請先儲值或兌換優惠券`);
    console.log(JSON.stringify({ event: r.resumed ? "plan_resumed" : "plan_subscribed", account: s.account }));
    return Response.json({ ok: true, resumed: r.resumed, periodEnd: r.periodEnd.toISOString() });
  }
  if (b?.action === "cancel") {
    if (!(await cancelSubscription(db(), s.account))) return jsonError(404, "not_active", "沒有可取消的方案");
    console.log(JSON.stringify({ event: "plan_cancelled", account: s.account }));
    return Response.json({ ok: true });
  }
  if (b?.action === "knowledge" && typeof b.enabled === "boolean") {
    if (!(await setKnowledgeEnabled(db(), s.account, b.enabled))) return jsonError(403, "plan_required", "需要有效的月費方案才能開啟知識經驗");
    return Response.json({ ok: true });
  }
  return jsonError(400, "invalid_request", "不支援的操作");
}
