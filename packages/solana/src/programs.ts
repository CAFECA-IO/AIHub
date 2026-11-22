/** 系統程式、SPL Token 與關聯代幣帳戶程式中，本專案用到的指令與帳戶格式。 */
import { ASSOCIATED_TOKEN_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, addressBytes, findTokenAccount, type Address } from "./address";
import { concat, readonly, signer, u32le, u64le, writable, type Instruction } from "./transaction";

/** SPL Token 的 mint 帳戶大小 */
export const MINT_SIZE = 82;
/** SPL Token 的代幣帳戶大小 */
export const TOKEN_ACCOUNT_SIZE = 165;

/** 代幣帳戶的餘額（位於資料的第 64–71 bytes） */
export function tokenAmount(data: Uint8Array): bigint {
  if (data.length < TOKEN_ACCOUNT_SIZE) throw new RangeError("not a token account");
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

/** 建立 owner 對 mint 的關聯代幣帳戶；已存在時不做任何事。owner 可以是 PDA。 */
export function createTokenAccountIdempotent(p: { payer: Address; owner: Address; mint: Address }): Instruction {
  return {
    program: ASSOCIATED_TOKEN_PROGRAM,
    accounts: [signer(p.payer, true), writable(findTokenAccount(p.owner, p.mint)), readonly(p.owner), readonly(p.mint), readonly(SYSTEM_PROGRAM), readonly(TOKEN_PROGRAM)],
    data: Uint8Array.of(1),
  };
}

/** 系統程式：建立帳戶（newAccount 也要簽署） */
export function createAccount(p: { payer: Address; newAccount: Address; lamports: bigint; space: number; owner: Address }): Instruction {
  return {
    program: SYSTEM_PROGRAM,
    accounts: [signer(p.payer, true), signer(p.newAccount, true)],
    data: concat(u32le(0), u64le(p.lamports), u64le(BigInt(p.space)), addressBytes(p.owner)),
  };
}

/** SPL Token：初始化 mint（InitializeMint2，不設凍結權限）。測試環境用。 */
export function initializeMint(p: { mint: Address; decimals: number; mintAuthority: Address }): Instruction {
  return { program: TOKEN_PROGRAM, accounts: [writable(p.mint)], data: concat(Uint8Array.of(20, p.decimals), addressBytes(p.mintAuthority), Uint8Array.of(0)) };
}

/** SPL Token：鑄造。測試環境用。 */
export function mintTo(p: { mint: Address; tokenAccount: Address; mintAuthority: Address; amount: bigint }): Instruction {
  return { program: TOKEN_PROGRAM, accounts: [writable(p.mint), writable(p.tokenAccount), signer(p.mintAuthority)], data: concat(Uint8Array.of(7), u64le(p.amount)) };
}

/** SPL Token：轉帳（TransferChecked）。測試環境用來模擬使用者入金。 */
export function transferChecked(p: { source: Address; mint: Address; destination: Address; owner: Address; amount: bigint; decimals: number }): Instruction {
  return {
    program: TOKEN_PROGRAM,
    accounts: [writable(p.source), readonly(p.mint), writable(p.destination), signer(p.owner)],
    data: concat(Uint8Array.of(12), u64le(p.amount), Uint8Array.of(p.decimals)),
  };
}
