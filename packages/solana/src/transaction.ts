/**
 * 交易的組裝、序列化與簽署（legacy 格式，不使用位址查找表）。
 * 格式見 Solana 文件「Transactions」：簽章陣列 + 訊息（標頭、帳戶清單、blockhash、指令）。
 */
import { addressBytes, type Address } from "./address";
import { base58Decode, base58Encode } from "./base58";
import type { Keypair } from "./ed25519";

export interface AccountMeta {
  address: Address;
  signer: boolean;
  writable: boolean;
}

export interface Instruction {
  program: Address;
  accounts: AccountMeta[];
  data: Uint8Array;
}

export const readonly = (address: Address): AccountMeta => ({ address, signer: false, writable: false });
export const writable = (address: Address): AccountMeta => ({ address, signer: false, writable: true });
export const signer = (address: Address, isWritable = false): AccountMeta => ({ address, signer: true, writable: isWritable });

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

export function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

/** compact-u16：每個 byte 放 7 bits，最高位表示後面還有 */
export function compactU16(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError("compact-u16 out of range");
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
}

/**
 * 把指令編成訊息。帳戶依「可寫簽署者、唯讀簽署者、可寫非簽署者、唯讀非簽署者」排序，
 * 付費者一定排第一；同一帳戶在多個指令出現時，權限取聯集。
 */
export function compileMessage(feePayer: Address, instructions: Instruction[], recentBlockhash: string): { message: Uint8Array; signers: Address[] } {
  const metas = new Map<Address, { signer: boolean; writable: boolean }>();
  const add = (address: Address, s: boolean, w: boolean) => {
    const m = metas.get(address);
    if (m) {
      m.signer ||= s;
      m.writable ||= w;
    } else metas.set(address, { signer: s, writable: w });
  };
  add(feePayer, true, true);
  for (const ix of instructions) {
    for (const a of ix.accounts) add(a.address, a.signer, a.writable);
    add(ix.program, false, false);
  }

  const rank = (m: { signer: boolean; writable: boolean }) => (m.signer ? 0 : 2) + (m.writable ? 0 : 1);
  const keys = [...metas.entries()]
    .map(([address, m], order) => ({ address, ...m, order }))
    .sort((a, b) => (a.address === feePayer ? -1 : b.address === feePayer ? 1 : rank(a) - rank(b) || a.order - b.order));
  if (keys.length > 256) throw new RangeError("too many accounts in one transaction");
  const index = new Map(keys.map((k, i) => [k.address, i]));
  const signers = keys.filter((k) => k.signer);

  const header = Uint8Array.of(signers.length, signers.filter((k) => !k.writable).length, keys.filter((k) => !k.signer && !k.writable).length);
  const blockhash = base58Decode(recentBlockhash);
  if (blockhash.length !== 32) throw new RangeError("invalid blockhash");

  const message = concat(
    header,
    compactU16(keys.length),
    ...keys.map((k) => addressBytes(k.address)),
    blockhash,
    compactU16(instructions.length),
    ...instructions.flatMap((ix) => [
      Uint8Array.of(index.get(ix.program)!),
      compactU16(ix.accounts.length),
      Uint8Array.from(ix.accounts.map((a) => index.get(a.address)!)),
      compactU16(ix.data.length),
      ix.data,
    ]),
  );
  return { message, signers: signers.map((k) => k.address) };
}

export interface SignedTransaction {
  /** 交易簽章（付費者的簽章），也是交易的識別碼 */
  signature: string;
  /** 可直接送給 RPC 的完整交易位元組 */
  wire: Uint8Array;
}

/** 組裝並簽署交易。signers 必須包含付費者與所有指令要求簽署的帳戶。 */
export function buildTransaction(p: { feePayer: Keypair; instructions: Instruction[]; recentBlockhash: string; signers?: Keypair[] }): SignedTransaction {
  const { message, signers: required } = compileMessage(p.feePayer.address, p.instructions, p.recentBlockhash);
  const available = new Map([p.feePayer, ...(p.signers ?? [])].map((k) => [k.address, k]));
  const signatures = required.map((address) => {
    const kp = available.get(address);
    if (!kp) throw new Error(`missing signer for ${address}`);
    return kp.sign(message);
  });
  return { signature: base58Encode(signatures[0]!), wire: concat(compactU16(signatures.length), ...signatures, message) };
}
