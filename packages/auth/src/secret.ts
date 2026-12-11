import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * 上游金鑰的加解密：AES-256-GCM。
 * 主金鑰來自環境變數 AIHUB_SECRET_KEY（32 位元組，十六進位 64 字元或 base64），不進資料庫；
 * 資料庫外洩時拿不到上游金鑰。context（例如供應商 id）綁進驗證資料，密文搬到別列就解不開。
 */
export class SecretKeyError extends Error {}

export function parseSecretKey(value: string | undefined): Buffer {
  const v = (value ?? "").trim();
  if (!v) throw new SecretKeyError("尚未設定 AIHUB_SECRET_KEY");
  const key = /^[0-9a-fA-F]{64}$/.test(v) ? Buffer.from(v, "hex") : Buffer.from(v, "base64");
  if (key.length !== 32) throw new SecretKeyError("AIHUB_SECRET_KEY 必須是 32 位元組（十六進位 64 字元或 base64）");
  return key;
}

export function encryptSecret(plain: string, key: Buffer, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), ct.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

/** 主金鑰不對、密文被竄改或 context 不符時丟出例外 */
export function decryptSecret(sealed: string, key: Buffer, context: string): string {
  const [v, iv, ct, tag] = sealed.split(".");
  if (v !== "v1" || !iv || !ct || !tag) throw new SecretKeyError("無法辨識的密文格式");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
