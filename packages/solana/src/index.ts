/**
 * aihub-deposit 程式的用戶端：位址衍生、指令組裝、設定與事件解碼。
 * 指令與帳戶的版面對應 programs/aihub-deposit/src/lib.rs；測試會以編譯出的程式實際執行來驗證。
 */
import { createHash } from "node:crypto";
import {
  AccountRole,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";

export const SYSTEM_PROGRAM_ADDRESS = "11111111111111111111111111111111" as Address;
export const UPGRADEABLE_LOADER_ADDRESS = "BPFLoaderUpgradeab1e11111111111111111111111" as Address;

const enc = getAddressEncoder();
const dec = getAddressDecoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const sha8 = (preimage: string) => new Uint8Array(createHash("sha256").update(preimage).digest().subarray(0, 8));
/** Anchor 指令的 8-byte 識別碼 */
const ix = (name: string) => sha8(`global:${name}`);
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

// ───────────────────────── 位址 ─────────────────────────

/** CAFECA 身分合約地址（0x + 40 個十六進位字元）→ 20 bytes */
export function accountIdBytes(account: string): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(account)) throw new RangeError(`invalid CAFECA account: ${account}`);
  return Uint8Array.from(Buffer.from(account.slice(2), "hex"));
}

export const accountIdHex = (id: Uint8Array): string => `0x${Buffer.from(id).toString("hex")}`;

export async function findConfigPda(program: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: program, seeds: [utf8("config")] }))[0];
}

/** 使用者的金庫 PDA：代幣帳戶的擁有者，也是可以顯示給使用者的入金位址 */
export async function findVaultPda(program: Address, accountId: Uint8Array): Promise<Address> {
  if (accountId.length !== 20) throw new RangeError("accountId must be 20 bytes");
  return (await getProgramDerivedAddress({ programAddress: program, seeds: [utf8("vault"), accountId] }))[0];
}

export async function findEventAuthorityPda(program: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: program, seeds: [utf8("__event_authority")] }))[0];
}

export async function findProgramDataPda(program: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: UPGRADEABLE_LOADER_ADDRESS, seeds: [enc.encode(program)] }))[0];
}

/** 某個錢包（或 PDA）對某個 mint 的關聯代幣帳戶 */
export async function findTokenAccount(owner: Address, mint: Address): Promise<Address> {
  return (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
}

/** 使用者金庫對某個 mint 的代幣帳戶；入金實際存放的地方 */
export async function findVaultTokenAccount(program: Address, accountId: Uint8Array, mint: Address): Promise<Address> {
  return findTokenAccount(await findVaultPda(program, accountId), mint);
}

// ───────────────────────── 指令 ─────────────────────────

const ro = (address: Address) => ({ address, role: AccountRole.READONLY });
const rw = (address: Address) => ({ address, role: AccountRole.WRITABLE });
const signer = (s: TransactionSigner, writable = false) => ({ address: s.address, role: writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER, signer: s });

/** 歸集：把金庫中某個代幣的全部餘額轉到金庫錢包。任何人都可以送出（只需付交易費）。 */
export async function getSweepInstruction(p: { program: Address; accountId: Uint8Array; mint: Address; treasury: Address }): Promise<Instruction> {
  const vault = await findVaultPda(p.program, p.accountId);
  return {
    programAddress: p.program,
    accounts: [
      ro(await findConfigPda(p.program)),
      ro(vault),
      ro(p.mint),
      rw(await findTokenAccount(vault, p.mint)),
      rw(await findTokenAccount(p.treasury, p.mint)),
      ro(TOKEN_PROGRAM_ADDRESS),
      ro(await findEventAuthorityPda(p.program)),
      ro(p.program),
    ],
    data: concat(ix("sweep"), p.accountId),
  };
}

/** 建立設定。authority 必須是程式的升級權限持有者，並成為管理者。 */
export async function getInitializeInstruction(p: { program: Address; authority: TransactionSigner; treasury: Address; usdtMint: Address; usdcMint: Address; minSweepAmount: bigint }): Promise<Instruction> {
  return {
    programAddress: p.program,
    accounts: [rw(await findConfigPda(p.program)), signer(p.authority, true), ro(p.program), ro(await findProgramDataPda(p.program)), ro(p.usdtMint), ro(p.usdcMint), ro(SYSTEM_PROGRAM_ADDRESS)],
    data: concat(ix("initialize"), new Uint8Array(enc.encode(p.treasury)), u64(p.minSweepAmount)),
  };
}

async function adminInstruction(program: Address, admin: TransactionSigner, name: string, args: Uint8Array = new Uint8Array()): Promise<Instruction> {
  return { programAddress: program, accounts: [rw(await findConfigPda(program)), signer(admin)], data: concat(ix(name), args) };
}

export const getSetPausedInstruction = (p: { program: Address; admin: TransactionSigner; paused: boolean }) => adminInstruction(p.program, p.admin, "set_paused", Uint8Array.of(p.paused ? 1 : 0));
export const getSetMinSweepAmountInstruction = (p: { program: Address; admin: TransactionSigner; minSweepAmount: bigint }) => adminInstruction(p.program, p.admin, "set_min_sweep_amount", u64(p.minSweepAmount));
/** 提出變更金庫錢包（48 小時後才能生效）；newTreasury 傳系統程式位址（全零）可取消 */
export const getProposeTreasuryInstruction = (p: { program: Address; admin: TransactionSigner; newTreasury: Address }) => adminInstruction(p.program, p.admin, "propose_treasury", new Uint8Array(enc.encode(p.newTreasury)));
export const getApplyTreasuryInstruction = (p: { program: Address; admin: TransactionSigner }) => adminInstruction(p.program, p.admin, "apply_treasury");
export const getProposeAdminInstruction = (p: { program: Address; admin: TransactionSigner; newAdmin: Address }) => adminInstruction(p.program, p.admin, "propose_admin", new Uint8Array(enc.encode(p.newAdmin)));
/** 被提名的新管理者自己簽名接受 */
export const getAcceptAdminInstruction = (p: { program: Address; newAdmin: TransactionSigner }) => adminInstruction(p.program, p.newAdmin, "accept_admin");

/** 關閉餘額為零的金庫代幣帳戶並收回租金。僅管理者。 */
export async function getCloseVaultTokenInstruction(p: { program: Address; admin: TransactionSigner; accountId: Uint8Array; mint: Address; rentRecipient: Address }): Promise<Instruction> {
  const vault = await findVaultPda(p.program, p.accountId);
  return {
    programAddress: p.program,
    accounts: [ro(await findConfigPda(p.program)), signer(p.admin), ro(vault), rw(await findTokenAccount(vault, p.mint)), rw(p.rentRecipient), ro(TOKEN_PROGRAM_ADDRESS)],
    data: concat(ix("close_vault_token"), p.accountId),
  };
}

// ───────────────────────── 設定帳戶 ─────────────────────────

export interface DepositConfig {
  admin: Address;
  pendingAdmin: Address;
  treasury: Address;
  pendingTreasury: Address;
  /** 待生效的金庫變更可以套用的時間（Unix 秒）；沒有時為 0 */
  treasuryChangeAt: bigint;
  usdtMint: Address;
  usdcMint: Address;
  minSweepAmount: bigint;
  paused: boolean;
  bump: number;
}

const CONFIG_DISCRIMINATOR = sha8("account:Config");
export const CONFIG_SIZE = 8 + 32 * 4 + 8 + 32 * 2 + 8 + 1 + 1;

export function decodeConfig(data: Uint8Array): DepositConfig {
  if (data.length < CONFIG_SIZE || !eq(data.subarray(0, 8), CONFIG_DISCRIMINATOR)) throw new Error("not an aihub-deposit Config account");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const key = () => dec.decode(data.subarray(o, (o += 32)));
  const admin = key();
  const pendingAdmin = key();
  const treasury = key();
  const pendingTreasury = key();
  const treasuryChangeAt = view.getBigInt64(o, true);
  o += 8;
  const usdtMint = key();
  const usdcMint = key();
  const minSweepAmount = view.getBigUint64(o, true);
  o += 8;
  return { admin, pendingAdmin, treasury, pendingTreasury, treasuryChangeAt, usdtMint, usdcMint, minSweepAmount, paused: data[o] === 1, bump: data[o + 1]! };
}

// ───────────────────────── 事件 ─────────────────────────

/** Anchor 以自我 CPI 發出事件時，內部指令資料的固定前綴 */
const EVENT_IX_TAG = Uint8Array.of(0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d);
const DEPOSITED_DISCRIMINATOR = sha8("event:Deposited");

export interface DepositedEvent {
  /** CAFECA 身分合約地址（小寫 0x…） */
  account: string;
  mint: Address;
  /** 歸集金額（代幣最小單位；6 位小數的代幣即 micro-USD） */
  amount: bigint;
}

/**
 * 解碼一筆「程式對自己」的內部指令資料；不是 Deposited 事件時回傳 null。
 * 呼叫端必須先確認：交易成功、這筆內部指令的程式就是 aihub-deposit。
 * 只有本程式能簽出 event_authority，所以符合這兩個條件的事件一定是本程式發出的。
 */
export function decodeDepositedEvent(data: Uint8Array): DepositedEvent | null {
  if (data.length !== 16 + 20 + 32 + 8) return null;
  if (!eq(data.subarray(0, 8), EVENT_IX_TAG) || !eq(data.subarray(8, 16), DEPOSITED_DISCRIMINATOR)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { account: accountIdHex(data.subarray(16, 36)), mint: dec.decode(data.subarray(36, 68)), amount: view.getBigUint64(68, true) };
}

export { TOKEN_PROGRAM_ADDRESS };
