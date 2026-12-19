import { SignInError, type SignInResponse } from "@aihub/auth";
import { schema } from "@aihub/db";
import { and, eq, gt, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { cafeca } from "@/server/cafeca";
import { db } from "@/server/db";
import { publicOrigin } from "@/server/env";
import { jsonError, requireSameOrigin } from "@/server/http";
import { NONCE_COOKIE, createSession } from "@/server/session";

const { authNonces, users } = schema;

export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;

  // Info: (20261219 - Luphia) nonce 不論成功與否都先作廢：一個 nonce 只能用一次
  const jar = await cookies();
  const nonce = jar.get(NONCE_COOKIE)?.value;
  jar.delete(NONCE_COOKIE);
  if (!nonce) return jsonError(400, "nonce_missing", "登入逾時，請重新登入");
  const [live] = await db()
    .delete(authNonces)
    .where(and(eq(authNonces.nonce, nonce), gt(authNonces.expiresAt, new Date())))
    .returning({ nonce: authNonces.nonce });
  if (!live) return jsonError(400, "nonce_expired", "登入逾時，請重新登入");

  let body: SignInResponse;
  try {
    body = (await req.json()) as SignInResponse;
  } catch {
    return jsonError(400, "invalid_response", "登入回應格式錯誤");
  }

  let verified;
  try {
    verified = await cafeca().verify(body, { domain: publicOrigin(), nonce });
  } catch (e) {
    if (e instanceof SignInError) return jsonError(401, e.code, e.message);
    console.error("cafeca verify failed", e);
    return jsonError(502, "cafeca_unavailable", "暫時無法連線到 CAFECA 驗證登入，請稍後再試");
  }

  const [user] = await db()
    .insert(users)
    .values({ account: verified.account, handle: verified.handle, lastLoginAt: sql`now()` })
    .onConflictDoUpdate({ target: users.account, set: { handle: verified.handle, lastLoginAt: sql`now()` } })
    .returning({ account: users.account, handle: users.handle, disabledAt: users.disabledAt });
  if (!user || user.disabledAt) return jsonError(403, "account_disabled", "這個帳號已被停用");

  await createSession(user.account, verified.recoveryPending);
  return Response.json({ account: user.account, handle: user.handle, recoveryPending: verified.recoveryPending });
}
