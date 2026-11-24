/**
 * aihub-deposit 程式的用戶端：位址衍生、指令組裝、設定與事件解碼。
 * 指令與帳戶的版面對應 programs/aihub-deposit/src/lib.rs。
 */
import { createHash } from "node:crypto";
import { SYSTEM_PROGRAM, TOKEN_PROGRAM, UPGRADEABLE_LOADER, addressBytes, findProgramAddress, findTokenAccount, utf8, type Address } from "./address";
import { base58Encode } from "./base58";
import { concat, readonly, signer, u64le, writable, type Instruction } from "./transaction";

const sha8 = (preimage: string) => new Uint8Array(createHash("sha256").update(preimage).digest().subarray(0, 8));
/** Anchor 指令的 8-byte 識別碼 */
const ix = (name: string) => sha8(`global:${name}`);
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

// ───────────────────────── 位址 ─────────────────────────

/** CAFECA 身分合約地址（0x + 40 個十六進位字元）→ 20 bytes */
export function accountIdBytes(account: string): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(account)) throw new RangeError(`invalid CAFECA account: ${account}`);
  return Uint8Array.from(Buffer.from(account.slice(2), "hex"));
}

export const accountIdHex = (id: Uint8Array): string => `0x${Buffer.from(id).toString("hex")}`;

export const findConfigAddress = (program: Address): Address => findProgramAddress([utf8("config")], program).address;

/** 使用者的金庫 PDA：USDC 代幣帳戶的擁有者，沒有私鑰 */
export function findVaultAddress(program: Address, accountId: Uint8Array): Address {
  if (accountId.length !== 20) throw new RangeError("accountId must be 20 bytes");
  return findProgramAddress([utf8("vault"), accountId], program).address;
}

const findEventAuthority = (program: Address): Address => findProgramAddress([utf8("__event_authority")], program).address;
export const findProgramDataAddress = (program: Address): Address => findProgramAddress([addressBytes(program)], UPGRADEABLE_LOADER).address;

/** 使用者金庫對 mint 的代幣帳戶；入金實際存放的地方，也是顯示給使用者的入金位址 */
export const findVaultTokenAccount = (program: Address, accountId: Uint8Array, mint: Address): Address => findTokenAccount(findVaultAddress(program, accountId), mint);

// ───────────────────────── 指令 ─────────────────────────

/** 歸集：把金庫中的全部餘額轉到金庫錢包。任何人都可以送出（只需付交易費）。mint 必須是設定中的那一個。 */
export function sweep(p: { program: Address; accountId: Uint8Array; mint: Address; treasury: Address }): Instruction {
  const vault = findVaultAddress(p.program, p.accountId);
  return {
    program: p.program,
    accounts: [
      readonly(findConfigAddress(p.program)),
      readonly(vault),
      readonly(p.mint),
      writable(findTokenAccount(vault, p.mint)),
      writable(findTokenAccount(p.treasury, p.mint)),
      readonly(TOKEN_PROGRAM),
      readonly(findEventAuthority(p.program)),
      readonly(p.program),
    ],
    data: concat(ix("sweep"), p.accountId),
  };
}

/** 建立設定。authority 必須是程式的升級權限持有者，並成為管理者。mint 是唯一接受的代幣（USDC），之後不可更改。 */
export function initialize(p: { program: Address; authority: Address; treasury: Address; mint: Address; minSweepAmount: bigint }): Instruction {
  return {
    program: p.program,
    accounts: [writable(findConfigAddress(p.program)), signer(p.authority, true), readonly(p.program), readonly(findProgramDataAddress(p.program)), readonly(p.mint), readonly(SYSTEM_PROGRAM)],
    data: concat(ix("initialize"), addressBytes(p.treasury), u64le(p.minSweepAmount)),
  };
}

const admin = (program: Address, who: Address, name: string, args: Uint8Array = new Uint8Array()): Instruction => ({
  program,
  accounts: [writable(findConfigAddress(program)), signer(who)],
  data: concat(ix(name), args),
});

export const setPaused = (p: { program: Address; admin: Address; paused: boolean }) => admin(p.program, p.admin, "set_paused", Uint8Array.of(p.paused ? 1 : 0));
export const setMinSweepAmount = (p: { program: Address; admin: Address; minSweepAmount: bigint }) => admin(p.program, p.admin, "set_min_sweep_amount", u64le(p.minSweepAmount));
/** 提出變更金庫錢包（48 小時後才能生效）；newTreasury 傳系統程式位址（全零）可取消 */
export const proposeTreasury = (p: { program: Address; admin: Address; newTreasury: Address }) => admin(p.program, p.admin, "propose_treasury", addressBytes(p.newTreasury));
export const applyTreasury = (p: { program: Address; admin: Address }) => admin(p.program, p.admin, "apply_treasury");
export const proposeAdmin = (p: { program: Address; admin: Address; newAdmin: Address }) => admin(p.program, p.admin, "propose_admin", addressBytes(p.newAdmin));
/** 被提名的新管理者自己簽名接受 */
export const acceptAdmin = (p: { program: Address; newAdmin: Address }) => admin(p.program, p.newAdmin, "accept_admin");

/** 關閉餘額為零的金庫代幣帳戶並收回租金。僅管理者。 */
export function closeVaultToken(p: { program: Address; admin: Address; accountId: Uint8Array; mint: Address; rentRecipient: Address }): Instruction {
  const vault = findVaultAddress(p.program, p.accountId);
  return {
    program: p.program,
    accounts: [readonly(findConfigAddress(p.program)), signer(p.admin), readonly(vault), writable(findTokenAccount(vault, p.mint)), writable(p.rentRecipient), readonly(TOKEN_PROGRAM)],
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
  /** 唯一接受的代幣（USDC）的 mint */
  mint: Address;
  minSweepAmount: bigint;
  paused: boolean;
  bump: number;
}

const CONFIG_DISCRIMINATOR = sha8("account:Config");
export const CONFIG_SIZE = 8 + 32 * 4 + 8 + 32 + 8 + 1 + 1;

export function decodeConfig(data: Uint8Array): DepositConfig {
  // 長度必須完全相符：舊版程式（同時接受 USDT 與 USDC）的設定帳戶較長，欄位位置不同，不能當成新版解讀
  if (data.length !== CONFIG_SIZE || !eq(data.subarray(0, 8), CONFIG_DISCRIMINATOR)) throw new Error("not an aihub-deposit Config account (wrong size or type; is AIHUB_DEPOSIT_PROGRAM an older deployment?)");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const key = () => base58Encode(data.subarray(o, (o += 32)));
  const adminKey = key();
  const pendingAdmin = key();
  const treasury = key();
  const pendingTreasury = key();
  const treasuryChangeAt = view.getBigInt64(o, true);
  o += 8;
  const mint = key();
  const minSweepAmount = view.getBigUint64(o, true);
  o += 8;
  return { admin: adminKey, pendingAdmin, treasury, pendingTreasury, treasuryChangeAt, mint, minSweepAmount, paused: data[o] === 1, bump: data[o + 1]! };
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
  return { account: accountIdHex(data.subarray(16, 36)), mint: base58Encode(data.subarray(36, 68)), amount: view.getBigUint64(68, true) };
}
