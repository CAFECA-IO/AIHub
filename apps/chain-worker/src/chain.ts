/** 與 Solana 的互動：讀取設定與餘額、建立金庫代幣帳戶、送出歸集交易、讀取歸集事件。 */
import { SolanaRpc, base58Decode, createTokenAccountIdempotent, deposit, findTokenAccount, tokenAmount, type Address, type DepositConfig, type DepositedEvent, type Instruction, type Keypair } from "@aihub/solana";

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
  readonly rpc: SolanaRpc;

  constructor(
    rpcUrl: string,
    readonly program: Address,
    readonly operator: Keypair,
  ) {
    this.rpc = new SolanaRpc(rpcUrl);
  }

  async config(): Promise<DepositConfig> {
    const acc = await this.rpc.getAccount(deposit.findConfigAddress(this.program));
    if (!acc) throw new Error(`aihub-deposit config not found for program ${this.program}; has it been initialized?`);
    if (acc.owner !== this.program) throw new Error("config account is not owned by the deposit program");
    return deposit.decodeConfig(acc.data);
  }

  operatorLamports(): Promise<bigint> {
    return this.rpc.getBalance(this.operator.address);
  }

  /** 以操作金鑰付費送出交易並等到 confirmed */
  send(instructions: Instruction[], signers: Keypair[] = []): Promise<string> {
    return this.rpc.sendAndConfirm({ feePayer: this.operator, instructions, signers });
  }

  /** 為使用者建立兩個代幣帳戶（已存在則不動），回傳位址 */
  async openVault(accountId: Uint8Array, cfg: DepositConfig): Promise<{ vault: Address; usdt: Address; usdc: Address }> {
    const vault = deposit.findVaultAddress(this.program, accountId);
    await this.send([
      createTokenAccountIdempotent({ payer: this.operator.address, owner: vault, mint: cfg.usdtMint }),
      createTokenAccountIdempotent({ payer: this.operator.address, owner: vault, mint: cfg.usdcMint }),
    ]);
    return { vault, usdt: findTokenAccount(vault, cfg.usdtMint), usdc: findTokenAccount(vault, cfg.usdcMint) };
  }

  /** 讀取多個代幣帳戶的餘額；不存在的帳戶視為 0 */
  async tokenBalances(accounts: Address[]): Promise<bigint[]> {
    return (await this.rpc.getAccounts(accounts)).map((a) => (a ? tokenAmount(a.data) : 0n));
  }

  sweep(accountId: Uint8Array, mint: Address, cfg: DepositConfig): Promise<string> {
    return this.send([deposit.sweep({ program: this.program, accountId, mint, treasury: cfg.treasury })]);
  }

  /**
   * 逐筆取得 `after` 之後、已 finalized 的程式交易，由舊到新。
   * 歸集任何人都能送出，所以入帳的依據是「程式的交易紀錄」而不是自己送出的交易。
   * 以產生器逐筆交出，呼叫端處理完一筆才讀下一筆；中途失敗時，前面已處理的不受影響。
   */
  async *transactionsSince(after: string | null): AsyncGenerator<ProgramTransaction> {
    const sigs = (await this.rpc.getSignaturesSince(this.program, after)).reverse();
    for (const s of sigs) {
      yield { signature: s.signature, slot: BigInt(s.slot), failed: s.failed, events: s.failed ? [] : await this.eventsOf(s.signature) };
    }
  }

  /** 讀出一筆成功交易中由本程式發出的 Deposited 事件 */
  private async eventsOf(signature: string): Promise<SweptEvent[]> {
    const tx = await this.rpc.getTransaction(signature);
    // 剛 finalized 的交易偶爾還查不到內容；丟出例外讓這一輪停在這裡，下一輪從同一筆繼續，不能跳過
    if (!tx) throw new Error(`transaction ${signature} is not available yet`);
    if (tx.failed) return [];
    const events: SweptEvent[] = [];
    for (const group of tx.innerInstructions) {
      group.instructions.forEach((ix, innerIndex) => {
        // 只有「對本程式」的內部指令才可能是事件；事件需要本程式才簽得出的 event_authority，無法由別人偽造
        if (tx.accountKeys[ix.programIdIndex] !== this.program) return;
        const ev = deposit.decodeDepositedEvent(base58Decode(ix.data));
        if (ev) events.push({ ...ev, eventIndex: group.index * 1000 + innerIndex });
      });
    }
    return events;
  }
}
