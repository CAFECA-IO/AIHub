import { SignInError, type SignInResponse, type VerifiedSignIn } from "@aihub/auth";
import { schema } from "@aihub/db";
import { sql } from "drizzle-orm";
import { cafeca } from "./cafeca";
import { db } from "./db";
import { publicOrigin } from "./env";
import { createSession } from "./session";

const { users } = schema;

export type VerifyOutcome =
  | { ok: true; verified: VerifiedSignIn }
  | { ok: false; status: number; code: string; message: string };

/** Info: (20261226 - Luphia) 驗證錢包交回的登入回應；錯誤轉成可以直接回給前端的狀態碼與訊息 */
export async function verifySignIn(body: SignInResponse, nonce: string): Promise<VerifyOutcome> {
  try {
    return { ok: true, verified: await cafeca().verify(body, { domain: publicOrigin(), nonce }) };
  } catch (e) {
    if (e instanceof SignInError) return { ok: false, status: 401, code: e.code, message: e.message };
    console.error("cafeca verify failed", e);
    return { ok: false, status: 502, code: "cafeca_unavailable", message: "暫時無法連線到 CAFECA 驗證登入，請稍後再試" };
  }
}

/**
 * Info: (20261226 - Luphia) 驗證通過後：建立或更新使用者並在這個瀏覽器建立 session。
 * 彈出視窗、整頁導向與跨裝置 QR 三種登入方式共用。帳號已停用時回傳 null、不建立 session。
 */
export async function startSession(v: { account: string; handle: string | null; recoveryPending: boolean }) {
  const [user] = await db()
    .insert(users)
    .values({ account: v.account, handle: v.handle, lastLoginAt: sql`now()` })
    .onConflictDoUpdate({ target: users.account, set: { handle: v.handle, lastLoginAt: sql`now()` } })
    .returning({ account: users.account, handle: users.handle, disabledAt: users.disabledAt });
  if (!user || user.disabledAt) return null;
  await createSession(user.account, v.recoveryPending);
  return { account: user.account, handle: user.handle, recoveryPending: v.recoveryPending };
}
