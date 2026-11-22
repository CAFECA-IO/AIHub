import { depositFeeMicro } from "@aihub/billing";
import { creditDeposit, getChainState, listOpenVaults, listUnopenedVaults, markVaultOpened, setChainState, updateVaultPending, type Db } from "@aihub/db";
import { accountIdBytes, type DepositConfig } from "@aihub/solana";
import type { Address } from "@solana/kit";
import type { DepositChain } from "./chain";

const CURSOR_KEY = "deposit_cursor";
export const CONFIG_KEY = "deposit_config";

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

export class DepositWorker {
  private cfg: DepositConfig | null = null;

  constructor(
    private readonly db: Db,
    private readonly chain: DepositChain,
    private readonly cluster: string,
  ) {}

  /** 讀取鏈上設定，並把快照寫進資料庫供主控台顯示 */
  async refreshConfig(): Promise<DepositConfig> {
    const cfg = await this.chain.config();
    const operatorLamports = await this.chain.operatorLamports();
    this.cfg = cfg;
    await setChainState(
      this.db,
      CONFIG_KEY,
      JSON.stringify({
        cluster: this.cluster,
        program: this.chain.program,
        treasury: cfg.treasury,
        usdtMint: cfg.usdtMint,
        usdcMint: cfg.usdcMint,
        minSweepMicro: cfg.minSweepAmount.toString(),
        paused: cfg.paused,
        operator: this.chain.operator.address,
        operatorLamports: operatorLamports.toString(),
      }),
    );
    if (operatorLamports < 50_000_000n) log("operator_low_balance", { operator: this.chain.operator.address, lamports: operatorLamports });
    return cfg;
  }

  private async config(): Promise<DepositConfig> {
    return this.cfg ?? this.refreshConfig();
  }

  /** 為已要求入金位址的使用者在鏈上建立代幣帳戶 */
  async openRequestedVaults(): Promise<number> {
    const cfg = await this.config();
    let n = 0;
    for (const { account } of await listUnopenedVaults(this.db)) {
      const v = await this.chain.openVault(accountIdBytes(account), cfg);
      await markVaultOpened(this.db, { account, vaultAddress: v.vault, usdtTokenAccount: v.usdt, usdcTokenAccount: v.usdc });
      log("vault_opened", { account, usdt: v.usdt, usdc: v.usdc });
      n += 1;
    }
    return n;
  }

  /** 檢查所有金庫的餘額；達到門檻就送出歸集 */
  async scanAndSweep(): Promise<number> {
    const cfg = await this.config();
    const open = await listOpenVaults(this.db);
    if (open.length === 0) return 0;
    const balances = await this.chain.tokenBalances(open.flatMap((v) => [v.usdtTokenAccount as Address, v.usdcTokenAccount as Address]));
    let swept = 0;
    for (const [i, v] of open.entries()) {
      const usdt = balances[i * 2]!;
      const usdc = balances[i * 2 + 1]!;
      await updateVaultPending(this.db, v.account, usdt, usdc);
      if (cfg.paused) continue;
      for (const [symbol, mint, amount] of [["USDT", cfg.usdtMint, usdt], ["USDC", cfg.usdcMint, usdc]] as const) {
        if (amount === 0n || amount < cfg.minSweepAmount) continue;
        try {
          const signature = await this.chain.sweep(accountIdBytes(v.account), mint, cfg);
          log("sweep_sent", { account: v.account, symbol, amount, signature });
          swept += 1;
        } catch (e) {
          // 可能已被別人歸集，或設定剛變更；下一輪會重新讀取
          log("sweep_failed", { account: v.account, symbol, amount, error: String(e) });
          this.cfg = null;
        }
      }
    }
    return swept;
  }

  /** 讀取已 finalized 的歸集事件並入帳；回傳新入帳的筆數 */
  async creditFinalized(): Promise<number> {
    const cfg = await this.config();
    const symbols = new Map<string, string>([[cfg.usdtMint, "USDT"], [cfg.usdcMint, "USDC"]]);
    const cursor = await getChainState(this.db, CURSOR_KEY);
    let credited = 0;
    for (const tx of await this.chain.transactionsSince(cursor)) {
      for (const ev of tx.events) {
        const symbol = symbols.get(ev.mint);
        if (!symbol) {
          log("event_unknown_mint", { signature: tx.signature, mint: ev.mint });
          continue;
        }
        const fee = depositFeeMicro(ev.amount);
        const isNew = await creditDeposit(this.db, { account: ev.account, mint: ev.mint, symbol, grossMicro: ev.amount, feeMicro: fee, txSignature: tx.signature, eventIndex: ev.eventIndex, slot: tx.slot });
        if (isNew) {
          credited += 1;
          log("deposit_credited", { account: ev.account, symbol, gross: ev.amount, fee, signature: tx.signature });
        }
      }
      // 每處理完一筆交易就前進游標；入帳以（簽章, 事件位置）去重，中途中斷後重跑也不會重複
      await setChainState(this.db, CURSOR_KEY, tx.signature);
    }
    return credited;
  }

  /** 跑一輪；任何一步失敗都只記錄，下一輪再試 */
  async tick(): Promise<void> {
    for (const [name, step] of [
      ["open_vaults", () => this.openRequestedVaults()],
      ["scan_sweep", () => this.scanAndSweep()],
      ["credit", () => this.creditFinalized()],
    ] as const) {
      try {
        await step();
      } catch (e) {
        log("step_failed", { step: name, error: String(e) });
        this.cfg = null;
      }
    }
  }
}
