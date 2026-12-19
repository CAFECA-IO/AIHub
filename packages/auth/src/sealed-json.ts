import { gunzipSync, gzipSync } from "node:zlib";
import { deriveDataKey, openBytes, parseSecretKey, sealBytes } from "./secret";

/** Info: (20261219 - Luphia) 知識經驗內容的金鑰：由主金鑰導出，與上游金鑰、系統金鑰都不同 */
export const knowledgeKey = (masterValue: string | undefined): Buffer => deriveDataKey(parseSecretKey(masterValue), "knowledge");

/** Info: (20261219 - Luphia) JSON → gzip → AES-256-GCM；aad 用這筆資料的 id，避免密文被搬到別列 */
export const sealJson = (value: unknown, key: Buffer, aad: string): Buffer => sealBytes(gzipSync(Buffer.from(JSON.stringify(value), "utf8")), key, aad);

export const openJson = <T = unknown>(sealed: Buffer, key: Buffer, aad: string): T => JSON.parse(gunzipSync(openBytes(sealed, key, aad)).toString("utf8")) as T;
