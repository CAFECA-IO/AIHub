import { newSessionToken, sha256Hex } from "@aihub/auth";
import { schema } from "@aihub/db";
import { and, eq, gt, isNull } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "./db";
import { publicOrigin } from "./env";

export const SESSION_COOKIE = "aihub_session";
export const NONCE_COOKIE = "aihub_nonce";
const SESSION_TTL_SECONDS = 7 * 24 * 3600;

const { sessions, users } = schema;

export interface Session {
  account: string;
  handle: string | null;
  recoveryPending: boolean;
}

/** Info: (20261219 - Luphia) cookie 一律 httpOnly；正式環境（https）加上 Secure */
export function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: publicOrigin().startsWith("https://"), sameSite: "lax" as const, path: "/", maxAge };
}

export async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const [row] = await db()
    .select({ account: users.account, handle: users.handle, recoveryPending: sessions.recoveryPending })
    .from(sessions)
    .innerJoin(users, eq(users.account, sessions.account))
    .where(and(eq(sessions.tokenHash, sha256Hex(token)), gt(sessions.expiresAt, new Date()), isNull(users.disabledAt)))
    .limit(1);
  return row ?? null;
}

export async function createSession(account: string, recoveryPending: boolean): Promise<void> {
  const token = newSessionToken();
  await db()
    .insert(sessions)
    .values({ tokenHash: sha256Hex(token), account, recoveryPending, expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000) });
  (await cookies()).set(SESSION_COOKIE, token, cookieOptions(SESSION_TTL_SECONDS));
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await db().delete(sessions).where(eq(sessions.tokenHash, sha256Hex(token)));
  jar.delete(SESSION_COOKIE);
}
