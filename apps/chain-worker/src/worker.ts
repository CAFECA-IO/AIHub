import { depositFeeMicro } from "@aihub/billing";
import { creditDeposit, deleteChainState, getChainState, listOpenVaults, listUnopenedVaults, markVaultOpened, resetVaults, setChainState, updateVaultPending, type Db } from "@aihub/db";
import { deposit, type Address, type DepositConfig } from "@aihub/solana";
import type { DepositChain } from "./chain";

const CURSOR_KEY = "deposit_cursor";
const PROGRAM_KEY = "deposit_program";
/** 入帳時記錄的代幣代號；程式只接受設定中的單一代幣 */
const SYMBOL = "USDC";
export const CONFIG_KEY = "deposit_config";

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

export class DepositWorker {
  private cfg: DepositConfig | null = null;

  constructor(
    private readonly db: Db,
    private readonly chain: DepositChain,
    private readonly cluster: string,
  ) {}

  /**
   * 確認資料庫裡的入金位址屬於目前這個程式。程式 ID 換了的話，舊位址全部失效：
   * 清掉事件游標並重設金庫，之後會在新程式下重新建立。必須在其他步驟之前執行。
   */
  async ensureProgram(): Promise<void> {
    let known = await getChainState(this.db, PROGRAM_KEY);
    if (known === null) {
      // 較早的版本沒有另外記錄程式 ID，但設定快照裡有
      const snapshot = await getChainState(this.db, CONFIG_KEY);
      known = snapshot ? ((JSON.parse(snapshot) as { program?: string }).program ?? null) : null;
    }
    if (known === this.chain.program) {
      await setChainState(this.db, PROGRAM_KEY, this.chain.program);
      return;
    }
    if (known !== null) {
      await deleteChainState(this.db, CURSOR_KEY);
      const reset = await resetVaults(this.db);
      log("program_changed", { from: known, to: this.chain.program, vaultsReset: reset });
    }
    await setChainState(this.db, PROGRAM_KEY, this.chain.program);
  }

  /** 讀取鏈上設定，並把快照寫進資料庫供主控台顯示 */
  async refreshConfig(): Promise<DepositConfig> {
    await this.ensureProgram();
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
        mint: cfg.mint,
        minSweepMicro: cfg.minSweepAmount.toString(),
        paused: cfg.paused,
        operator: this.chain.operator.address,
        operatorLamports: operatorLamports.toString(),
      }),
    );
    if (operatorLamports < 50_000_000n) log("operator_low_balance", { operator: this.chain.operator.address, lamports: operatorLamports });
    return cfg;
  }

  /** 讀不到有效的鏈上設定時撤掉快照，主控台會顯示「儲值功能尚未開放」，不再顯示可能已失效的入金位址 */
  async markUnavailable(): Promise<void> {
    this.cfg = null;
    await deleteChainState(this.db, CONFIG_KEY);
  }

  private async config(): Promise<DepositConfig> {
    return this.cfg ?? this.refreshConfig();
  }

  /** 為已要求入金位址的使用者在鏈上建立 USDC 代幣帳戶 */
  async openRequestedVaults(): Promise<number> {
    const cfg = await this.config();
    let n = 0;
    for (const { account } of await listUnopenedVaults(this.db)) {
      const v = await this.chain.openVault(deposit.accountIdBytes(account), cfg);
      await markVaultOpened(this.db, { account, vaultAddress: v.vault, usdcTokenAccount: v.usdc });
      log("vault_opened", { account, usdc: v.usdc });
      n += 1;
    }
    return n;
  }

  /** 檢查所有金庫的餘額；達到門檻就送出歸集 */
  async scanAndSweep(): Promise<number> {
    const cfg = await this.config();
    const open = await listOpenVaults(this.db);
    if (open.length === 0) return 0;
    const balances = await this.chain.tokenBalances(open.map((v) => v.usdcTokenAccount as Address));
    let swept = 0;
    for (const [i, v] of open.entries()) {
      const amount = balances[i]!;
      await updateVaultPending(this.db, v.account, amount);
      if (cfg.paused || amount === 0n || amount < cfg.minSweepAmount) continue;
      try {
        const signature = await this.chain.sweep(deposit.accountIdBytes(v.account), cfg);
        log("sweep_sent", { account: v.account, amount, signature });
        swept += 1;
      } catch (e) {
        // 可能已被別人歸集，或設定剛變更；下一輪會重新讀取
        log("sweep_failed", { account: v.account, amount, error: String(e) });
        this.cfg = null;
      }
    }
    return swept;
  }

  /** 讀取已 finalized 的歸集事件並入帳；回傳新入帳的筆數 */
  async creditFinalized(): Promise<number> {
    const cfg = await this.config();
    const cursor = await getChainState(this.db, CURSOR_KEY);
    let credited = 0;
    for await (const tx of this.chain.transactionsSince(cursor)) {
      for (const ev of tx.events) {
        // 程式只會歸集設定中的代幣；這是防禦性檢查，正常不會發生
        if (ev.mint !== cfg.mint) {
          log("event_unknown_mint", { signature: tx.signature, mint: ev.mint });
          continue;
        }
        const fee = depositFeeMicro(ev.amount);
        const isNew = await creditDeposit(this.db, { account: ev.account, mint: ev.mint, symbol: SYMBOL, grossMicro: ev.amount, feeMicro: fee, txSignature: tx.signature, eventIndex: ev.eventIndex, slot: tx.slot });
        if (isNew) {
          credited += 1;
          log("deposit_credited", { account: ev.account, gross: ev.amount, fee, signature: tx.signature });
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
