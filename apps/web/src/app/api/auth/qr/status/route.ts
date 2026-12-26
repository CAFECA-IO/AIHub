import { schema } from "@aihub/db";
import { and, eq, isNotNull } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { NONCE_COOKIE } from "@/server/session";
import { startSession } from "@/server/signin";

const { authNonces } = schema;

/**
 * Info: (20261226 - Luphia)
 * 顯示 QR code 的電腦頁面輪詢這裡。只有持有該 nonce cookie 的瀏覽器能取得結果，
 * 所以手機掃到別人的 QR code 時，登入的是顯示那個 QR code 的瀏覽器，不會是掃描的人。
 * 有結果時以 DELETE … RETURNING 取出：結果只能被取走一次。
 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;

  const jar = await cookies();
  const nonce = jar.get(NONCE_COOKIE)?.value;
  if (!nonce) return jsonError(400, "nonce_missing", "登入逾時，請重新產生 QR code");

  const [row] = await db()
    .select({ expiresAt: authNonces.expiresAt, qrResult: authNonces.qrResult })
    .from(authNonces)
    .where(eq(authNonces.nonce, nonce))
    .limit(1);
  if (!row) {
    jar.delete(NONCE_COOKIE);
    return jsonError(410, "nonce_expired", "QR code 已過期，請重新產生");
  }
  if (!row.qrResult) {
    if (row.expiresAt.getTime() <= Date.now()) {
      jar.delete(NONCE_COOKIE);
      return jsonError(410, "nonce_expired", "QR code 已過期，請重新產生");
    }
    return Response.json({ pending: true });
  }

  const [taken] = await db()
    .delete(authNonces)
    .where(and(eq(authNonces.nonce, nonce), isNotNull(authNonces.qrResult)))
    .returning({ qrResult: authNonces.qrResult });
  jar.delete(NONCE_COOKIE);
  const result = taken?.qrResult;
  if (!result) return jsonError(410, "nonce_expired", "QR code 已過期，請重新產生");
  if (!result.ok) return jsonError(result.code === "access_denied" ? 403 : 401, result.code, result.message);

  const user = await startSession(result);
  if (!user) return jsonError(403, "account_disabled", "這個帳號已被停用");
  return Response.json(user);
}
