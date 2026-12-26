import type { SignInResponse } from "@aihub/auth";
import { schema } from "@aihub/db";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { NONCE_COOKIE } from "@/server/session";
import { startSession, verifySignIn } from "@/server/signin";

const { authNonces } = schema;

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

  const v = await verifySignIn(body, nonce);
  if (!v.ok) return jsonError(v.status, v.code, v.message);

  const user = await startSession(v.verified);
  if (!user) return jsonError(403, "account_disabled", "這個帳號已被停用");
  return Response.json(user);
}
