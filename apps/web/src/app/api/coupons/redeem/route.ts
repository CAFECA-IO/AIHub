import { redeemCoupon } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { hit } from "@/server/ratelimit";
import { getSession } from "@/server/session";

const REASON: Record<string, [number, string]> = {
  // Info: (20261219 - Luphia) 不存在與已停用回同樣的訊息，不透露代碼是否存在
  not_found: [404, "找不到這張優惠券，或它已無法兌換"],
  disabled: [404, "找不到這張優惠券，或它已無法兌換"],
  closed: [410, "這張優惠券已過兌換期限"],
  exhausted: [410, "這張優惠券的兌換次數已用完"],
  already_redeemed: [409, "你已經兌換過這張優惠券"],
};

/** Info: (20261219 - Luphia) 兌換優惠券。每個帳號 10 分鐘內最多嘗試 10 次。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const limit = hit(`redeem:${s.account}`, 10, 10 * 60_000);
  if (!limit.ok) return jsonError(429, "too_many_attempts", `嘗試次數過多，請 ${Math.ceil(limit.retryAfterSec / 60)} 分鐘後再試`);

  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code : "";
  if (code.trim().length < 3 || code.trim().length > 32) return jsonError(400, "invalid_code", "請輸入優惠券代碼");
  const r = await redeemCoupon(db(), s.account, code);
  if (!r.ok) {
    const [status, message] = REASON[r.reason]!;
    return jsonError(status, r.reason === "disabled" ? "not_found" : r.reason, message);
  }
  console.log(JSON.stringify({ event: "coupon_redeemed", account: s.account, code: r.code, amountMicro: r.amountMicro.toString() }));
  return Response.json({ code: r.code, amountMicro: r.amountMicro.toString(), expiresAt: r.expiresAt?.toISOString() ?? null });
}
