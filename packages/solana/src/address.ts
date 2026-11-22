import { createHash } from "node:crypto";
import { base58Decode, base58Encode } from "./base58";
import { isOnCurve } from "./ed25519";

/** Solana 位址：32 bytes 的 base58 字串 */
export type Address = string;

export const SYSTEM_PROGRAM: Address = "11111111111111111111111111111111";
export const TOKEN_PROGRAM: Address = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM: Address = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const UPGRADEABLE_LOADER: Address = "BPFLoaderUpgradeab1e11111111111111111111111";

export function addressBytes(address: Address): Uint8Array {
  const bytes = base58Decode(address);
  if (bytes.length !== 32) throw new RangeError(`not a Solana address: ${address}`);
  return bytes;
}

/** 檢查並回傳位址；格式不對時丟出例外 */
export function assertAddress(address: string): Address {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new RangeError(`not a Solana address: ${address}`);
  addressBytes(address);
  return address;
}

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/**
 * 程式衍生位址（PDA）：從 bump = 255 往下找，第一個「不在曲線上」的雜湊就是結果。
 * 不在曲線上代表沒有對應的私鑰，只有該程式能以它的名義簽署。
 */
export function findProgramAddress(seeds: Uint8Array[], program: Address): { address: Address; bump: number } {
  if (seeds.length > 15 || seeds.some((s) => s.length > 32)) throw new RangeError("too many seeds or seed too long");
  const programBytes = addressBytes(program);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s);
    const candidate = new Uint8Array(h.update(Uint8Array.of(bump)).update(programBytes).update("ProgramDerivedAddress").digest());
    if (!isOnCurve(candidate)) return { address: base58Encode(candidate), bump };
  }
  throw new Error("could not find a program address");
}

/** 某個錢包（或 PDA）對某個 mint 的關聯代幣帳戶（ATA） */
export function findTokenAccount(owner: Address, mint: Address): Address {
  return findProgramAddress([addressBytes(owner), addressBytes(TOKEN_PROGRAM), addressBytes(mint)], ASSOCIATED_TOKEN_PROGRAM).address;
}
