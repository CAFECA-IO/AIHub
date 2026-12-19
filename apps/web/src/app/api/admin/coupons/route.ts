import { COUPON_CODE, createCoupon, normalizeCouponCode } from "@aihub/db";
import { randomInt } from "node:crypto";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { optionalUsd } from "@/server/money";

// Info: (20261219 - Luphia) 不含容易混淆的 0／O、1／I／L
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const randomCode = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** Info: (20261219 - Luphia) 台北時間的日期（YYYY-MM-DD）→ 那天結束的時間點 */
function endOfDayTaipei(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T23:59:59.999+08:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Info: (20261219 - Luphia) 建立優惠券。點數與期限建立後不能修改。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;

  const rawCode = typeof b?.code === "string" ? normalizeCouponCode(b.code) : "";
  const code = rawCode || randomCode();
  if (!COUPON_CODE.test(code)) return jsonError(400, "invalid_code", "代碼需為 3 到 32 個英文字母、數字或連字號，且以字母或數字開頭");

  const amount = optionalUsd(b?.amountUsd, "點數");
  if (amount === null) return jsonError(400, "invalid_amount", "請輸入點數");
  if (typeof amount === "object") return jsonError(400, "invalid_amount", amount.error);
  if (amount > 10_000n * 1_000_000n) return jsonError(400, "invalid_amount", "每張優惠券的點數不超過 10,000 USD");

  const maxRaw = typeof b?.maxRedemptions === "string" ? b.maxRedemptions.trim() : "";
  const maxRedemptions = maxRaw === "" ? null : Number(maxRaw);
  if (maxRedemptions !== null && (!Number.isInteger(maxRedemptions) || maxRedemptions < 1 || maxRedemptions > 1_000_000)) return jsonError(400, "invalid_max", "兌換次數上限需為 1 以上的整數，或留空");

  const untilRaw = typeof b?.redeemUntil === "string" ? b.redeemUntil.trim() : "";
  const redeemUntil = untilRaw === "" ? null : endOfDayTaipei(untilRaw);
  if (untilRaw && !redeemUntil) return jsonError(400, "invalid_until", "兌換截止日格式不正確");
  if (redeemUntil && redeemUntil <= new Date()) return jsonError(400, "invalid_until", "兌換截止日必須在今天或之後");

  let validDays: number | null = null;
  let expiresAt: Date | null = null;
  if (b?.validity === "days") {
    validDays = Number(b.validDays);
    if (!Number.isInteger(validDays) || validDays < 1 || validDays > 3650) return jsonError(400, "invalid_days", "天數需為 1 到 3650 的整數");
  } else if (b?.validity === "fixed") {
    expiresAt = typeof b.expiresAt === "string" ? endOfDayTaipei(b.expiresAt) : null;
    if (!expiresAt || expiresAt <= new Date()) return jsonError(400, "invalid_expiry", "到期日需為今天或之後的日期");
    if (redeemUntil && redeemUntil > expiresAt) return jsonError(400, "invalid_expiry", "兌換截止日不能晚於點數到期日");
  } else if (b?.validity !== "none") return jsonError(400, "invalid_validity", "請選擇點數使用期限");

  const note = typeof b?.note === "string" && b.note.trim() ? b.note.trim().slice(0, 100) : null;
  const id = await createCoupon(db(), { code, amountMicro: amount, maxRedemptions, redeemUntil, validDays, expiresAt, note, createdBy: s.account });
  if (!id) return jsonError(409, "code_exists", "這個代碼已經存在");
  logAdminAction(s.account, "create_coupon", { coupon: id, code, amountMicro: amount.toString(), maxRedemptions, validDays, expiresAt: expiresAt?.toISOString() ?? null });
  return Response.json({ id, code }, { status: 201 });
}
