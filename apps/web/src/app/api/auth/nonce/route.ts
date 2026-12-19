import { newNonce } from "@aihub/auth";
import { schema } from "@aihub/db";
import { lt } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "@/server/db";
import { requireSameOrigin } from "@/server/http";
import { NONCE_COOKIE, cookieOptions } from "@/server/session";

const NONCE_TTL_SECONDS = 5 * 60;

/** Info: (20261219 - Luphia) 發出一次性 nonce：存入資料庫，並以 httpOnly cookie 綁定這個瀏覽器 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;

  const now = new Date();
  await db().delete(schema.authNonces).where(lt(schema.authNonces.expiresAt, now));
  await db().delete(schema.sessions).where(lt(schema.sessions.expiresAt, now));

  const nonce = newNonce();
  await db().insert(schema.authNonces).values({ nonce, expiresAt: new Date(now.getTime() + NONCE_TTL_SECONDS * 1000) });
  (await cookies()).set(NONCE_COOKIE, nonce, cookieOptions(NONCE_TTL_SECONDS));
  return Response.json({ nonce });
}
