/** Solana JSON-RPC 用戶端：只包裝本專案用到的方法，以 fetch 呼叫。 */
import type { Address } from "./address";
import type { Keypair } from "./ed25519";
import { buildTransaction, type Instruction } from "./transaction";

export type Commitment = "processed" | "confirmed" | "finalized";

export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${method}: ${message}`);
    this.name = "RpcError";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export interface AccountInfo {
  data: Uint8Array;
  owner: Address;
  lamports: bigint;
  executable: boolean;
}

interface RawAccount {
  data: [string, string];
  owner: string;
  lamports: number;
  executable: boolean;
}
const toAccount = (a: RawAccount | null): AccountInfo | null =>
  a ? { data: new Uint8Array(Buffer.from(a.data[0], "base64")), owner: a.owner, lamports: BigInt(a.lamports), executable: a.executable } : null;

export interface SignatureInfo {
  signature: string;
  slot: number;
  failed: boolean;
}

export interface TransactionInfo {
  slot: number;
  failed: boolean;
  /** 完整的帳戶清單：交易本身列出的，加上位址查找表載入的 */
  accountKeys: string[];
  /** 每個外層指令底下的內部指令 */
  innerInstructions: { index: number; instructions: { programIdIndex: number; accounts: number[]; data: string }[] }[];
}

export class SolanaRpc {
  private nextId = 1;

  constructor(
    readonly url: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** 呼叫 RPC；遇到限流（429）或暫時性的網路錯誤會退避重試 */
  async call<T>(method: string, params: unknown[]): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
      let res: Response;
      try {
        res = await this.fetchImpl(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (e) {
        lastError = e;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastError = new RpcError(method, res.status, `HTTP ${res.status}`);
        continue;
      }
      const body = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } };
      if (body.error) throw new RpcError(method, body.error.code, body.error.message, body.error.data);
      return body.result as T;
    }
    throw lastError instanceof Error ? lastError : new Error(`${method} failed`);
  }

  async getAccount(address: Address, commitment: Commitment = "confirmed"): Promise<AccountInfo | null> {
    const r = await this.call<{ value: RawAccount | null }>("getAccountInfo", [address, { encoding: "base64", commitment }]);
    return toAccount(r.value);
  }

  /** 一次最多 100 個位址；這裡自動分批 */
  async getAccounts(addresses: Address[], commitment: Commitment = "confirmed"): Promise<(AccountInfo | null)[]> {
    const out: (AccountInfo | null)[] = [];
    for (let i = 0; i < addresses.length; i += 100) {
      const r = await this.call<{ value: (RawAccount | null)[] }>("getMultipleAccounts", [addresses.slice(i, i + 100), { encoding: "base64", commitment }]);
      out.push(...r.value.map(toAccount));
    }
    return out;
  }

  async getBalance(address: Address, commitment: Commitment = "confirmed"): Promise<bigint> {
    return BigInt((await this.call<{ value: number }>("getBalance", [address, { commitment }])).value);
  }

  async getMinimumBalanceForRentExemption(space: number): Promise<bigint> {
    return BigInt(await this.call<number>("getMinimumBalanceForRentExemption", [space]));
  }

  async getLatestBlockhash(commitment: Commitment = "confirmed"): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return (await this.call<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment }])).value;
  }

  /**
   * 簽署並送出交易，等到 confirmed。失敗或 blockhash 過期仍未確認時丟出例外。
   * 以輪詢確認，不依賴 WebSocket 訂閱（公用 RPC 的訂閱不穩定）。
   */
  async sendAndConfirm(p: { feePayer: Keypair; instructions: Instruction[]; signers?: Keypair[] }): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await this.getLatestBlockhash();
    const tx = buildTransaction({ ...p, recentBlockhash: blockhash });
    await this.call<string>("sendTransaction", [b64(tx.wire), { encoding: "base64", preflightCommitment: "confirmed" }]);
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const { value } = await this.call<{ value: ({ err: unknown; confirmationStatus: Commitment | null } | null)[] }>("getSignatureStatuses", [[tx.signature]]);
      const st = value[0];
      if (st?.err) throw new Error(`transaction ${tx.signature} failed: ${JSON.stringify(st.err)}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return tx.signature;
      if ((await this.call<number>("getBlockHeight", [{ commitment: "confirmed" }])) > lastValidBlockHeight) break;
    }
    throw new Error(`transaction ${tx.signature} was not confirmed before its blockhash expired`);
  }

  /** 某個位址在 `until` 之後的交易簽章，由新到舊；自動翻頁取完 */
  async getSignaturesSince(address: Address, until: string | null, commitment: Commitment = "finalized"): Promise<SignatureInfo[]> {
    const out: SignatureInfo[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.call<{ signature: string; slot: number; err: unknown }[]>("getSignaturesForAddress", [address, { limit: 1000, commitment, ...(before ? { before } : {}), ...(until ? { until } : {}) }]);
      for (const s of page) out.push({ signature: s.signature, slot: s.slot, failed: s.err !== null });
      if (page.length < 1000) return out;
      before = page[page.length - 1]!.signature;
    }
  }

  async getTransaction(signature: string, commitment: Commitment = "finalized"): Promise<TransactionInfo | null> {
    const tx = await this.call<{
      slot: number;
      transaction: { message: { accountKeys: string[] } };
      meta: { err: unknown; loadedAddresses?: { writable: string[]; readonly: string[] }; innerInstructions?: TransactionInfo["innerInstructions"] } | null;
    } | null>("getTransaction", [signature, { encoding: "json", commitment, maxSupportedTransactionVersion: 0 }]);
    if (!tx || !tx.meta) return null;
    return {
      slot: tx.slot,
      failed: tx.meta.err !== null,
      accountKeys: [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])],
      innerInstructions: tx.meta.innerInstructions ?? [],
    };
  }
}
