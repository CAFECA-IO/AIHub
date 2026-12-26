import type { SignInResponse } from "@aihub/auth";
import { schema } from "@aihub/db";
import type { QrSignInResult } from "@aihub/db/schema";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { verifySignIn } from "@/server/signin";

const { authNonces } = schema;

const MAX_BODY = 64 * 1024;
const NONCE_RE = /^[A-Za-z0-9_-]{8,128}$/;

type WalletPayload = SignInResponse & { error?: string; nonce?: string };

/** Info: (20261226 - Luphia) 只寫入還在等待、未過期的 nonce；同一個 nonce 只有第一個結果算數 */
async function settle(nonce: string, result: QrSignInResult): Promise<boolean> {
  const rows = await db()
    .update(authNonces)
    .set({ qrResult: result })
    .where(and(eq(authNonces.nonce, nonce), gt(authNonces.expiresAt, new Date()), isNull(authNonces.qrResult)))
    .returning({ nonce: authNonces.nonce });
  return rows.length > 0;
}

/**
 * Info: (20261226 - Luphia)
 * 跨裝置 QR 登入（CAFECA mode=post）的 response_uri：使用者手機上的錢包以 no-cors、text/plain 直接 POST 到這裡，
 * 不帶 cookie，所以不能用同源檢查，也不在這裡建立 session。
 * 驗證通過後把結果記在 nonce 上，由原本顯示 QR code 的電腦瀏覽器（持有 nonce cookie）到 /api/auth/qr/status 取走。
 * 錢包看不到這裡的回應（no-cors），驗證失敗也記在 nonce 上，讓電腦畫面顯示原因。
 */
export async function POST(req: Request) {
  const text = await req.text();
  if (text.length > MAX_BODY) return jsonError(413, "too_large", "登入回應過大");

  let body: WalletPayload;
  try {
    body = JSON.parse(text) as WalletPayload;
  } catch {
    return jsonError(400, "invalid_response", "登入回應格式錯誤");
  }
  if (!body || typeof body !== "object" || body.type !== "cafeca:auth") {
    return jsonError(400, "invalid_response", "不是 CAFECA 登入回應");
  }

  // Info: (20261226 - Luphia) 使用者在手機上按了拒絕
  if (body.error) {
    if (typeof body.nonce === "string" && NONCE_RE.test(body.nonce)) {
      const message = body.error === "access_denied" ? "已在手機上拒絕登入" : "CAFECA 錢包拒絕了這個登入請求";
      await settle(body.nonce, { ok: false, code: body.error === "access_denied" ? "access_denied" : "invalid_request", message });
    }
    return Response.json({ ok: true });
  }

  const nonce = body.message?.nonce;
  if (typeof nonce !== "string" || !NONCE_RE.test(nonce)) return jsonError(400, "invalid_response", "登入回應缺少 nonce");

  // Info: (20261226 - Luphia) 先確認 nonce 還在等待，避免任何人拿過期或不存在的 nonce 觸發鏈上驗證
  const [pending] = await db()
    .select({ nonce: authNonces.nonce })
    .from(authNonces)
    .where(and(eq(authNonces.nonce, nonce), gt(authNonces.expiresAt, new Date()), isNull(authNonces.qrResult)))
    .limit(1);
  if (!pending) return jsonError(400, "nonce_expired", "登入逾時，請在電腦上重新產生 QR code");

  const v = await verifySignIn(body, nonce);
  const result: QrSignInResult = v.ok
    ? { ok: true, account: v.verified.account, handle: v.verified.handle, recoveryPending: v.verified.recoveryPending }
    : { ok: false, code: v.code, message: v.message };
  if (!(await settle(nonce, result))) return jsonError(409, "nonce_used", "這個 QR code 已經使用過");
  return v.ok ? Response.json({ ok: true }) : jsonError(v.status, v.code, v.message);
}
