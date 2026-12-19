import { createHash, randomBytes } from "node:crypto";

export const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Info: (20261219 - Luphia) 登入用的一次性 nonce（128 bits，base64url；符合 CAFECA 規格的 [A-Za-z0-9_-]{8,128}） */
export const newNonce = (): string => randomBytes(16).toString("base64url");

/** Info: (20261219 - Luphia) session token（256 bits）。cookie 放明文，資料庫只存 sha256。 */
export const newSessionToken = (): string => randomBytes(32).toString("base64url");

export const API_KEY_PREFIX = "sk-aihub-";

export interface NewApiKey {
  /** Info: (20261219 - Luphia) 完整金鑰，只在建立時顯示一次 */
  key: string;
  /** Info: (20261219 - Luphia) 顯示用前綴，例如 sk-aihub-Ab12Cd34 */
  prefix: string;
  /** Info: (20261219 - Luphia) 存入資料庫的 sha256 */
  hash: string;
}

export function newApiKey(): NewApiKey {
  const key = API_KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, prefix: key.slice(0, API_KEY_PREFIX.length + 8), hash: sha256Hex(key) };
}

/** Info: (20261219 - Luphia) 內部服務金鑰的前綴；和使用者金鑰長度不同，不會混淆 */
export const INTERNAL_KEY_PREFIX = "sk-aihub-int-";

export function newInternalKey(): NewApiKey {
  const key = INTERNAL_KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, prefix: key.slice(0, INTERNAL_KEY_PREFIX.length + 8), hash: sha256Hex(key) };
}

export const isInternalKey = (key: string): boolean => /^sk-aihub-int-[A-Za-z0-9_-]{43}$/.test(key);

/** Info: (20261219 - Luphia) 格式不對回傳 null，可在查資料庫前先擋掉。使用者金鑰與內部金鑰都接受。 */
export function hashApiKey(key: string): string | null {
  return /^sk-aihub-[A-Za-z0-9_-]{43}$/.test(key) || isInternalKey(key) ? sha256Hex(key) : null;
}
