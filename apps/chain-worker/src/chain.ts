/**
 * 與 Solana 的互動：讀取設定與餘額、建立金庫代幣帳戶、送出歸集交易、讀取歸集事件。
 * 只使用 HTTP RPC 並以輪詢確認交易，不依賴 WebSocket 訂閱（公用 RPC 的訂閱不穩定）。
 */
import { decodeConfig, decodeDepositedEvent, findConfigPda, findTokenAccount, findVaultPda, getSweepInstruction, type DepositConfig, type DepositedEvent } from "@aihub/solana";
import { getCreateAssociatedTokenIdempotentInstruction, getTokenDecoder } from "@solana-program/token";
import {
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";

const b64 = getBase64Encoder();
const b58 = getBase58Encoder();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 操作金鑰：solana-keygen 的 JSON 陣列（64 個數字）或 base58 字串 */
export async function loadOperator(secret: string): Promise<KeyPairSigner> {
  const s = secret.trim();
  const bytes = s.startsWith("[") ? Uint8Array.from(JSON.parse(s) as number[]) : new Uint8Array(b58.encode(s));
  if (bytes.length !== 64) throw new Error("SOLANA_OPERATOR_KEY must be a 64-byte secret key (JSON array or base58)");
  return createKeyPairSignerFromBytes(bytes);
}

export interface SweptEvent extends DepositedEvent {
  /** 事件在交易中的位置：外層指令序號 × 1000 + 內部指令序號 */
  eventIndex: number;
}

export interface ProgramTransaction {
  signature: string;
  slot: bigint;
  failed: boolean;
  events: SweptEvent[];
}

export class DepositChain {
  readonly rpc: ReturnType<typeof createSolanaRpc>;

  constructor(
    rpcUrl: string,
    readonly program: Address,
    readonly operator: KeyPairSigner,
  ) {
    this.rpc = createSolanaRpc(rpcUrl);
  }

  async config(): Promise<DepositConfig> {
    const acc = await this.rpc.getAccountInfo(await findConfigPda(this.program), { encoding: "base64", commitment: "confirmed" }).send();
    if (!acc.value) throw new Error(`aihub-deposit config not found for program ${this.program}; has it been initialized?`);
    return decodeConfig(new Uint8Array(b64.encode(acc.value.data[0])));
  }

  async operatorLamports(): Promise<bigint> {
    return (await this.rpc.getBalance(this.operator.address, { commitment: "confirmed" }).send()).value;
  }

  /** 送出交易並等到 confirmed；失敗或逾時會丟出例外 */
  async send(instructions: Instruction[]): Promise<Signature> {
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const tx = await pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(this.operator, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
      (m) => signTransactionMessageWithSigners(m),
    );
    const signature = getSignatureFromTransaction(tx);
    await this.rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      const { value } = await this.rpc.getSignatureStatuses([signature]).send();
      const st = value[0];
      if (st?.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(st.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return signature;
      const height = await this.rpc.getBlockHeight({ commitment: "confirmed" }).send();
      if (height > blockhash.lastValidBlockHeight) break;
    }
    throw new Error(`transaction ${signature} was not confirmed before its blockhash expired`);
  }

  /** 為使用者建立兩個代幣帳戶（已存在則不動），回傳位址 */
  async openVault(accountId: Uint8Array, cfg: DepositConfig): Promise<{ vault: Address; usdt: Address; usdc: Address }> {
    const vault = await findVaultPda(this.program, accountId);
    const [usdt, usdc] = await Promise.all([findTokenAccount(vault, cfg.usdtMint), findTokenAccount(vault, cfg.usdcMint)]);
    await this.send([
      getCreateAssociatedTokenIdempotentInstruction({ payer: this.operator, ata: usdt, owner: vault, mint: cfg.usdtMint }),
      getCreateAssociatedTokenIdempotentInstruction({ payer: this.operator, ata: usdc, owner: vault, mint: cfg.usdcMint }),
    ]);
    return { vault, usdt, usdc };
  }

  /** 讀取多個代幣帳戶的餘額；不存在的帳戶視為 0 */
  async tokenBalances(accounts: Address[]): Promise<bigint[]> {
    const out: bigint[] = [];
    const decoder = getTokenDecoder();
    for (let i = 0; i < accounts.length; i += 100) {
      const batch = accounts.slice(i, i + 100);
      const { value } = await this.rpc.getMultipleAccounts(batch, { encoding: "base64", commitment: "confirmed" }).send();
      for (const acc of value) out.push(acc ? decoder.decode(new Uint8Array(b64.encode(acc.data[0]))).amount : 0n);
    }
    return out;
  }

  async sweep(accountId: Uint8Array, mint: Address, cfg: DepositConfig): Promise<Signature> {
    return this.send([await getSweepInstruction({ program: this.program, accountId, mint, treasury: cfg.treasury })]);
  }

  /**
   * 取得 `after` 之後、已 finalized 的程式交易，由舊到新。
   * 歸集任何人都能送出，所以入帳的依據是「程式的交易紀錄」而不是自己送出的交易。
   */
  async transactionsSince(after: string | null): Promise<ProgramTransaction[]> {
    const sigs: { signature: Signature; slot: bigint; failed: boolean }[] = [];
    let before: Signature | undefined;
    for (;;) {
      const page = await this.rpc.getSignaturesForAddress(this.program, { limit: 1000, commitment: "finalized", ...(before ? { before } : {}), ...(after ? { until: after as Signature } : {}) }).send();
      for (const s of page) sigs.push({ signature: s.signature, slot: s.slot, failed: s.err !== null });
      if (page.length < 1000) break;
      before = page[page.length - 1]!.signature;
    }
    sigs.reverse();

    const out: ProgramTransaction[] = [];
    for (const s of sigs) {
      out.push({ signature: s.signature, slot: s.slot, failed: s.failed, events: s.failed ? [] : await this.eventsOf(s.signature) });
    }
    return out;
  }

  /** 讀出一筆成功交易中由本程式發出的 Deposited 事件 */
  private async eventsOf(signature: Signature): Promise<SweptEvent[]> {
    const tx = await this.rpc.getTransaction(signature, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 0 }).send();
    if (!tx || !tx.meta || tx.meta.err) return [];
    // 完整的帳戶清單：交易本身列出的，加上位址查找表載入的
    const keys: string[] = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
    const events: SweptEvent[] = [];
    for (const group of tx.meta.innerInstructions ?? []) {
      group.instructions.forEach((ix, innerIndex) => {
        // 只有「對本程式」的內部指令才可能是事件；事件需要本程式才簽得出的 event_authority，無法由別人偽造
        if (keys[ix.programIdIndex] !== this.program) return;
        const ev = decodeDepositedEvent(new Uint8Array(b58.encode(ix.data)));
        if (ev) events.push({ ...ev, eventIndex: group.index * 1000 + innerIndex });
      });
    }
    return events;
  }
}
