import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Info: (20261219 - Luphia) 上游金鑰的加解密：AES-256-GCM。
 * 主金鑰來自環境變數 AIHUB_SECRET_KEY，不進資料庫。在 Caloud 上由平臺在第一次部署時隨機產生（${CALOUD_GEN_JWT_SECRET}）；
 * 資料庫外洩時拿不到上游金鑰。context（例如供應商 id）綁進驗證資料，密文搬到別列就解不開。
 */
export class SecretKeyError extends Error {}

/** Info: (20261219 - Luphia) 主金鑰的最短長度（字元）。平臺產生的密鑰格式不固定，以長度確保足夠的隨機性。 */
export const MIN_SECRET_CHARS = 32;

/**
 * Info: (20261219 - Luphia) 主金鑰：
 * - 剛好是 32 位元組的十六進位（64 字元）或 base64／base64url（43–44 字元）時直接使用；
 * - 其他至少 32 個字元的字串（例如平臺產生的密鑰）以 HKDF-SHA256 導出 32 位元組。
 */
export function parseSecretKey(value: string | undefined): Buffer {
  const v = (value ?? "").trim();
  if (!v) throw new SecretKeyError("尚未設定 AIHUB_SECRET_KEY");
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  if (/^[A-Za-z0-9+/]{43}=?$/.test(v) || /^[A-Za-z0-9_-]{43}$/.test(v)) {
    const key = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (key.length === 32) return key;
  }
  if (v.length < MIN_SECRET_CHARS) throw new SecretKeyError(`AIHUB_SECRET_KEY 太短（至少 ${MIN_SECRET_CHARS} 個字元）`);
  return Buffer.from(hkdfSync("sha256", Buffer.from(v, "utf8"), "aihub", "aihub upstream keys v1", 32));
}

export function encryptSecret(plain: string, key: Buffer, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), ct.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

/** Info: (20261219 - Luphia) 主金鑰不對、密文被竄改或 context 不符時丟出例外 */
export function decryptSecret(sealed: string, key: Buffer, context: string): string {
  const [v, iv, ct, tag] = sealed.split(".");
  if (v !== "v1" || !iv || !ct || !tag) throw new SecretKeyError("無法辨識的密文格式");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/**
 * Info: (20261219 - Luphia) 系統自己使用的內部金鑰（例如後臺的 AI 成本估算）：由主金鑰與用途導出，不必另外保存明文。
 * 資料庫只存它的雜湊；主金鑰換了就會導出另一把，舊的那把自然失效。
 */
export function deriveSystemKey(master: Buffer, purpose: string): string {
  return "sk-aihub-int-" + createHmac("sha256", master).update(`aihub system key: ${purpose}`).digest("base64url");
}

/** Info: (20261219 - Luphia) 由主金鑰導出特定用途的資料金鑰（HKDF-SHA256）；用途不同的金鑰互不相同 */
export function deriveDataKey(master: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", master, "aihub data", `aihub ${purpose} v1`, 32));
}

/** Info: (20261219 - Luphia) 加密位元組：iv(12) | tag(16) | 密文。aad 綁定這筆資料的身分，搬到別列就解不開。 */
export function sealBytes(plain: Buffer, key: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

export function openBytes(sealed: Buffer, key: Buffer, aad: string): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

/**
 * Info: (20261219 - Luphia) web 呼叫閘道內部管理端點（/internal/*）用的權杖：兩個服務各自由主金鑰導出，不必另外設定或保存。
 * 這些端點只在專案內網聽得到（web 只轉發 /v1/*），權杖是第二道防線。
 */
export const gatewayInternalToken = (masterValue: string | undefined): string => deriveDataKey(parseSecretKey(masterValue), "gateway internal api").toString("base64url");
