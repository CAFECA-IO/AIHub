import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type Address, type Hex, getAddress, isAddress, recoverMessageAddress } from "viem";
import { createSiweMessage, parseSiweMessage } from "viem/siwe";

/**
 * Info: (20261219 - Luphia) 代理以自己的金鑰登入（EIP-4361，Sign-In with Ethereum）。
 *
 * - nonce 由伺服器以 HMAC 簽出並帶有時間，驗證時檢查簽章與時效；伺服器不保存尚未使用的 nonce，
 *   使用過的 nonce 才寫進資料庫防止重放。
 * - **只接受一般金鑰（EOA）的簽章**：以簽章還原出的地址必須等於訊息裡的地址，不呼叫合約的
 *   ERC-1271。CAFECA 的身分是合約帳戶，沒有私鑰，所以這條路徑無法冒用 CAFECA 的帳號。
 */

/** Info: (20261219 - Luphia) nonce 與登入訊息的有效時間 */
export const SIGN_IN_TTL_SECONDS = 300;
export const SIGN_IN_STATEMENT = "Sign in to AIHub with this key. The account is this address.";

export class SignInError extends Error {
  constructor(
    readonly code: "invalid_message" | "invalid_signature" | "wrong_domain" | "wrong_chain" | "expired" | "invalid_nonce",
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

const mac = (key: Buffer, body: string) => createHmac("sha256", key).update(`aihub sign-in nonce|${body}`).digest("hex").slice(0, 32);

/** Info: (20261219 - Luphia) 發出 nonce：發出時間（16 進位秒）＋隨機值＋HMAC，只含英數字（EIP-4361 的要求） */
export function issueSignInNonce(key: Buffer, nowSec: number): string {
  const body = `${Math.floor(nowSec).toString(16).padStart(10, "0")}${randomBytes(8).toString("hex")}`;
  return `${body}${mac(key, body)}`;
}

/** Info: (20261219 - Luphia) nonce 是否由本伺服器發出、尚未過期；回傳它的到期時間（unix 秒） */
export function checkSignInNonce(key: Buffer, nonce: string, nowSec: number): number {
  if (!/^[0-9a-f]{58}$/.test(nonce)) throw new SignInError("invalid_nonce", "nonce 格式不對");
  const body = nonce.slice(0, 26);
  const want = Buffer.from(mac(key, body));
  if (!timingSafeEqual(want, Buffer.from(nonce.slice(26)))) throw new SignInError("invalid_nonce", "nonce 不是這個伺服器發出的");
  const issued = Number.parseInt(body.slice(0, 10), 16);
  if (issued > nowSec + 60) throw new SignInError("invalid_nonce", "nonce 的時間不對");
  const expires = issued + SIGN_IN_TTL_SECONDS;
  if (nowSec > expires) throw new SignInError("expired", "nonce 已過期，請重新取得");
  return expires;
}

export interface SignInContext {
  /** Info: (20261219 - Luphia) 例如 aihub.caloud.tw */
  domain: string;
  /** Info: (20261219 - Luphia) 例如 https://aihub.caloud.tw */
  uri: string;
  chainId: number;
}

/** Info: (20261219 - Luphia) 組出要簽署的訊息 */
export function signInMessage(ctx: SignInContext, address: Address, nonce: string, nowSec: number): { message: string; expiresAt: number } {
  const issued = Number.parseInt(nonce.slice(0, 10), 16);
  const expiresAt = issued + SIGN_IN_TTL_SECONDS;
  const message = createSiweMessage({
    domain: ctx.domain,
    address: getAddress(address),
    statement: SIGN_IN_STATEMENT,
    uri: ctx.uri,
    version: "1",
    chainId: ctx.chainId,
    nonce,
    issuedAt: new Date(Math.min(issued, nowSec) * 1000),
    expirationTime: new Date(expiresAt * 1000),
  });
  return { message, expiresAt };
}

/** Info: (20261219 - Luphia) 驗證簽好的登入訊息；通過時回傳帳號（小寫地址）、nonce 與它的到期時間 */
export async function verifySignIn(ctx: SignInContext, key: Buffer, message: string, signature: Hex, nowSec: number): Promise<{ account: Address; nonce: string; expiresAt: number }> {
  if (message.length > 2000) throw new SignInError("invalid_message", "訊息太長");
  const m = parseSiweMessage(message);
  if (!m.address || !isAddress(m.address) || !m.nonce || !m.domain || !m.uri || m.version !== "1" || m.chainId === undefined) {
    throw new SignInError("invalid_message", "不是有效的 Sign-In with Ethereum 訊息");
  }
  if (m.domain !== ctx.domain || m.uri !== ctx.uri) throw new SignInError("wrong_domain", `訊息的網域必須是 ${ctx.domain}、URI 必須是 ${ctx.uri}`);
  if (m.chainId !== ctx.chainId) throw new SignInError("wrong_chain", `訊息的 Chain ID 必須是 ${ctx.chainId}`);
  const expiresAt = checkSignInNonce(key, m.nonce, nowSec);
  if (m.expirationTime && m.expirationTime.getTime() < nowSec * 1000) throw new SignInError("expired", "訊息已過期");
  if (m.notBefore && m.notBefore.getTime() > nowSec * 1000) throw new SignInError("invalid_message", "訊息尚未生效");
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new SignInError("invalid_signature", "簽章必須是 65 位元組的 secp256k1 簽章（0x 開頭的 130 位十六進位）");
  let signer: Address;
  try {
    signer = await recoverMessageAddress({ message, signature });
  } catch {
    throw new SignInError("invalid_signature", "簽章無效");
  }
  if (signer.toLowerCase() !== m.address.toLowerCase()) throw new SignInError("invalid_signature", "簽章與訊息裡的地址不符；只接受一般金鑰的簽章，不接受合約帳戶");
  return { account: m.address.toLowerCase() as Address, nonce: m.nonce, expiresAt };
}
