/**
 * Ed25519：金鑰、簽章，以及「32 bytes 是否為曲線上的點」的判斷。
 * 簽章用 Node 內建的 crypto；曲線判斷是衍生 PDA 所必需的，Node 沒有提供，這裡以 BigInt 實作。
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { base58Decode, base58Encode } from "./base58";

const P = 2n ** 255n - 19n;
/** 曲線常數 d = -121665 / 121666 (mod p) */
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;

const mod = (a: bigint) => ((a % P) + P) % P;
function pow(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

/**
 * 這 32 bytes 能否解壓成 Ed25519 曲線上的點。
 * 做法與 curve25519-dalek 的 CompressedEdwardsY::decompress 相同（Solana 用它判斷位址是否在曲線上）：
 * 取 y，計算 x² = (y² − 1) / (d·y² + 1)，有平方根就是曲線上的點。
 */
export function isOnCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) throw new RangeError("expected 32 bytes");
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  y = mod(y);
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  // 候選根 x = u·v³·(u·v⁷)^((p−5)/8)；v·x² 等於 ±u 才有平方根
  const v3 = (((v * v) % P) * v) % P;
  const v7 = (((v3 * v3) % P) * v) % P;
  const x = (((u * v3) % P) * pow((u * v7) % P, (P - 5n) / 8n)) % P;
  const vx2 = (v * ((x * x) % P)) % P;
  return vx2 === u || vx2 === mod(-u);
}

/** PKCS#8 與 SPKI 的固定前綴；後面接 32 bytes 的種子或公鑰 */
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface Keypair {
  /** base58 位址（即公鑰） */
  address: string;
  publicKey: Uint8Array;
  sign(message: Uint8Array): Uint8Array;
  /** solana-keygen 的格式：種子 32 bytes + 公鑰 32 bytes */
  secretKey(): Uint8Array;
}

function fromSeed(seed: Uint8Array): Keypair {
  if (seed.length !== 32) throw new RangeError("seed must be 32 bytes");
  const key: KeyObject = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const publicKey = new Uint8Array(createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32));
  return {
    address: base58Encode(publicKey),
    publicKey,
    sign: (message) => new Uint8Array(sign(null, message, key)),
    secretKey: () => Uint8Array.from([...seed, ...publicKey]),
  };
}

export function generateKeypair(): Keypair {
  const { privateKey } = generateKeyPairSync("ed25519");
  return fromSeed(new Uint8Array(privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32)));
}

/** 讀取金鑰：solana-keygen 的 JSON 陣列（64 個數字）或 base58 字串（64 bytes） */
export function parseKeypair(secret: string): Keypair {
  const s = secret.trim();
  let bytes: Uint8Array;
  try {
    bytes = s.startsWith("[") ? Uint8Array.from(JSON.parse(s) as number[]) : base58Decode(s);
  } catch {
    throw new Error("secret key must be a JSON array of 64 numbers or a base58 string");
  }
  if (bytes.length !== 64) throw new Error("secret key must be 64 bytes (JSON array or base58)");
  const kp = fromSeed(bytes.subarray(0, 32));
  // 後 32 bytes 必須是前 32 bytes 的公鑰，否則是壞掉或拼錯的金鑰
  if (!kp.publicKey.every((b, i) => b === bytes[32 + i])) throw new Error("secret key is corrupt: public key half does not match");
  return kp;
}

export function verifySignature(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, publicKey]), format: "der", type: "spki" });
  return verify(null, message, key, signature);
}
