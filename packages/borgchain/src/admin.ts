import { aihubDepositAbi, aihubDepositBytecode } from "@aihub/contracts";
import {
  type Address,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
  BaseError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { balanceLimitsGas, hardhatRevertName } from "./admin-rpc";
import { type BorgchainConfig, borgchain } from "./config";
import { WEI_PER_BOLT } from "./deposit";

/** Info: (20261219 - Luphia) 牌價的有效期限：合約允許的最長值 */
export const RATE_VALIDITY_SECONDS = 7 * 24 * 3600;
/** Info: (20261219 - Luphia) 後臺單次調整牌價的上限（萬分之一）；與合約對牌價管理者的限制相同，系統金鑰身為管理者時也照這個限制 */
export const ADMIN_RATE_CHANGE_BPS = 2000n;
/** Info: (20261219 - Luphia) 部署時的預設值：最低儲值 100 USD；牌價 1 BOLT = 0.1 USD（使用者 2026-12-14 指定） */
export const DEFAULT_MIN_DEPOSIT_USD_MICRO = 100_000_000n;
export const DEFAULT_RATE_USD_MICRO_PER_BOLT = 100_000n;
/** Info: (20261219 - Luphia) 把系統金鑰的 BOLT 轉到金庫時留下這麼多付手續費 */
export const OPERATOR_GAS_RESERVE_WEI = WEI_PER_BOLT;

export class AdminActionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AdminActionError";
  }
}

/** Info: (20261219 - Luphia) 合約的即時狀態（直接讀鏈） */
export interface ContractState {
  address: Address;
  admin: Address;
  pendingAdmin: Address;
  treasury: Address;
  pendingTreasury: Address;
  /** Info: (20261219 - Luphia) 待生效的金庫最早可以套用的時間（unix 秒）；沒有提案時為 0 */
  pendingTreasuryAt: number;
  rateSetter: Address;
  usdMicroPerBolt: bigint;
  rateValidUntil: number;
  rateChangedAt: number;
  minDepositUsdMicro: bigint;
  paused: boolean;
  seq: bigint;
  /** Info: (20261219 - Luphia) 最新區塊的時間（unix 秒），判斷到期與時間鎖都以它為準 */
  chainTime: number;
}

export interface SentTx {
  hash: Hex;
  blockNumber: bigint;
}

const lower = (a: string) => a.toLowerCase() as Address;
const ZERO = "0x0000000000000000000000000000000000000000";

/** Info: (20261219 - Luphia) 合約還原時的錯誤名稱 → 給管理者看的說明 */
const REVERT_TEXT: Record<string, string> = {
  NotAdmin: "系統金鑰不是這個合約的管理者（管理權可能已移交）",
  NotRateAuthority: "系統金鑰既不是管理者也不是牌價管理者",
  RateChangeTooLarge: "牌價管理者單次只能調整 ±20%",
  RateChangeTooSoon: "牌價管理者兩次調整牌價至少要相隔一天；只延長有效期限不受限制",
  RateNotSet: "合約還沒有牌價，第一個牌價要由管理者設定",
  BadRate: "牌價不在允許的範圍內",
  BadValidUntil: "有效期限不在允許的範圍內",
  ZeroAddress: "位址不可為零",
  NoPendingTreasury: "沒有待生效的金庫變更",
  TreasuryNotReady: "時間鎖還沒到，48 小時後才能套用",
  NotPendingAdmin: "不是被提名的管理者",
  TreasuryRejected: "金庫拒收 BOLT",
};

const reverted = (name: string) => new AdminActionError(`revert_${name}`, REVERT_TEXT[name] ?? `合約拒絕：${name}`);
const insufficientFunds = () => new AdminActionError("insufficient_funds", "系統金鑰的 BOLT 不夠付交易手續費");

function explain(e: unknown): AdminActionError {
  if (e instanceof AdminActionError) return e;
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return reverted(revert.data.errorName);
    // Info: (20270101 - Luphia) 優先採用 viem 的分類，只比對節點明確指出餘額不足的訊息，避免誤讀交易內容。
    if (e.walk((x) => x instanceof InsufficientFundsError) || /^(?:insufficient funds\b|sender (?:doesn't|does not) have enough funds\b)/i.test(e.details ?? "")) return insufficientFunds();
    return new AdminActionError("chain_error", e.shortMessage || e.message);
  }
  return new AdminActionError("chain_error", e instanceof Error ? e.message : String(e));
}

/**
 * Info: (20261219 - Luphia) 以系統金鑰部署與管理入金合約。所有交易依序送出（同一個程序內排隊），等到上鏈才回傳。
 * 金鑰只在這個程序的記憶體裡，由主金鑰導出（`borgchainOperatorKey`）。
 */
export class DepositContractAdmin {
  readonly operator: Address;
  private readonly pub: PublicClient;
  private readonly wallet: WalletClient;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    privateKey: Hex,
    cfg: Pick<BorgchainConfig, "chainId" | "rpcUrl">,
    opts: { transport?: Transport; receiptTimeoutMs?: number } = {},
  ) {
    const account = privateKeyToAccount(privateKey);
    this.operator = lower(account.address);
    const chain = borgchain(cfg);
    const transport = opts.transport ?? http(cfg.rpcUrl, { timeout: 20_000, retryCount: 1 });
    this.pub = createPublicClient({ chain, transport, pollingInterval: 1000 }) as PublicClient;
    this.wallet = createWalletClient({ account, chain, transport });
    this.receiptTimeoutMs = opts.receiptTimeoutMs ?? 90_000;
  }
  private readonly receiptTimeoutMs: number;

  /** Info: (20270101 - Luphia) 依序執行，避免同時送出的交易用到同一個 nonce。等候收據或連線失敗時保留原始分類。 */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn).catch((e) => {
      throw explain(e);
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async withGasCheck<T>(operation: Promise<T>, value = 0n): Promise<T> {
    try {
      return await operation;
    } catch (e) {
      const error = explain(e);
      if (error.code === "chain_error" && await balanceLimitsGas(this.pub, e, this.operator, value)) throw insufficientFunds();
      throw error;
    }
  }

  async chainId(): Promise<number> {
    return this.pub.getChainId();
  }

  async balance(of: Address = this.operator): Promise<bigint> {
    return this.pub.getBalance({ address: of });
  }

  async chainTime(): Promise<number> {
    return Number((await this.pub.getBlock({ blockTag: "latest" })).timestamp);
  }

  /** Info: (20261219 - Luphia) 讀取合約的即時狀態；位址上沒有這個合約時丟出錯誤 */
  async state(address: Address): Promise<ContractState> {
    const read = <F extends Parameters<typeof this.pub.readContract>[0]["functionName"]>(functionName: F) =>
      this.pub.readContract({ address, abi: aihubDepositAbi, functionName: functionName as never }) as Promise<unknown>;
    const [admin, pendingAdmin, treasury, pendingTreasury, pendingTreasuryAt, rateSetter, rate, validUntil, changedAt, min, paused, seq, chainTime] = await Promise.all([
      read("admin"),
      read("pendingAdmin"),
      read("treasury"),
      read("pendingTreasury"),
      read("pendingTreasuryAt"),
      read("rateSetter"),
      read("usdMicroPerBolt"),
      read("rateValidUntil"),
      read("rateChangedAt"),
      read("minDepositUsdMicro"),
      read("paused"),
      read("seq"),
      this.chainTime(),
    ]).catch((e) => {
      throw explain(e);
    });
    return {
      address: lower(address),
      admin: lower(admin as string),
      pendingAdmin: lower(pendingAdmin as string),
      treasury: lower(treasury as string),
      pendingTreasury: lower(pendingTreasury as string),
      pendingTreasuryAt: Number(pendingTreasuryAt),
      rateSetter: lower(rateSetter as string),
      usdMicroPerBolt: rate as bigint,
      rateValidUntil: Number(validUntil),
      rateChangedAt: Number(changedAt),
      minDepositUsdMicro: min as bigint,
      paused: paused as boolean,
      seq: seq as bigint,
      chainTime,
    };
  }

  private async wait(hash: Hex): Promise<SentTx> {
    const r = await this.pub.waitForTransactionReceipt({ hash, timeout: this.receiptTimeoutMs });
    if (r.status !== "success") throw new AdminActionError("tx_failed", `交易 ${hash} 執行失敗`);
    return { hash, blockNumber: r.blockNumber };
  }

  /** Info: (20261219 - Luphia) 呼叫合約的管理函式：先模擬（拿到合約的錯誤名稱），再送出並等到上鏈 */
  private call(address: Address, functionName: string, args: readonly unknown[]): Promise<SentTx> {
    return this.serial(async () => {
      const call = { abi: aihubDepositAbi, functionName: functionName as never, args: args as never };
      const account = this.wallet.account!;
      const { request } = await this.pub.simulateContract({ account, address, ...call }).catch(async (e) => {
        const name = await hardhatRevertName(this.pub, e, () => ({ from: account.address, to: address, data: encodeFunctionData(call) }));
        if (name) throw reverted(name);
        throw e;
      });
      return this.wait(await this.withGasCheck(this.wallet.writeContract(request as never)));
    });
  }

  /**
   * Info: (20261219 - Luphia) 部署入金合約：系統金鑰同時是管理者、金庫與牌價管理者；部署後立刻設定牌價（有效 7 天）。
   * 回傳合約位址與部署所在的區塊（chain-worker 從這裡開始讀事件）。牌價設定失敗時合約仍已部署，
   * `rateError` 說明原因，管理者之後再設定。
   */
  async deploy(o: { minDepositUsdMicro?: bigint; usdMicroPerBolt?: bigint } = {}): Promise<{ address: Address; deploy: SentTx; rate: SentTx | null; rateError: string | null }> {
    const min = o.minDepositUsdMicro ?? DEFAULT_MIN_DEPOSIT_USD_MICRO;
    const rate = o.usdMicroPerBolt ?? DEFAULT_RATE_USD_MICRO_PER_BOLT;
    const deployed = await this.serial(async () => {
      const hash = await this.withGasCheck(this.wallet.deployContract({
        abi: aihubDepositAbi,
        bytecode: aihubDepositBytecode,
        args: [this.operator, this.operator, this.operator, min],
        account: this.wallet.account!,
        chain: this.wallet.chain,
      }));
      const r = await this.pub.waitForTransactionReceipt({ hash, timeout: this.receiptTimeoutMs });
      if (r.status !== "success" || !r.contractAddress) throw new AdminActionError("tx_failed", `部署交易 ${hash} 執行失敗`);
      return { address: lower(r.contractAddress), deploy: { hash, blockNumber: r.blockNumber } };
    });
    try {
      const rateTx = await this.setRate(deployed.address, rate, { initial: true });
      return { ...deployed, rate: rateTx, rateError: null };
    } catch (e) {
      return { ...deployed, rate: null, rateError: explain(e).message };
    }
  }

  /**
   * Info: (20261219 - Luphia) 設定牌價並把有效期限延長到最新區塊時間起 7 天。合約只限制牌價管理者；系統金鑰身為管理者時，
   * 這裡另外限制單次 ±20%（`initial` 時不限，用於設定第一個牌價）。
   */
  async setRate(address: Address, usdMicroPerBolt: bigint, o: { initial?: boolean } = {}): Promise<SentTx> {
    if (usdMicroPerBolt <= 0n) throw new AdminActionError("invalid_rate", "牌價必須大於 0");
    const s = await this.state(address);
    if (!o.initial && s.usdMicroPerBolt > 0n && usdMicroPerBolt !== s.usdMicroPerBolt) {
      const diff = usdMicroPerBolt > s.usdMicroPerBolt ? usdMicroPerBolt - s.usdMicroPerBolt : s.usdMicroPerBolt - usdMicroPerBolt;
      if (diff * 10_000n > s.usdMicroPerBolt * ADMIN_RATE_CHANGE_BPS) throw new AdminActionError("rate_change_too_large", "單次最多調整 ±20%；要調更多，分次調整");
    }
    return this.call(address, "setRate", [usdMicroPerBolt, BigInt(s.chainTime + RATE_VALIDITY_SECONDS)]);
  }

  setPaused(address: Address, paused: boolean): Promise<SentTx> {
    return this.call(address, "setPaused", [paused]);
  }

  /** Info: (20261219 - Luphia) 提出新的金庫位址（48 小時後才能套用）。先確認對方收得下 BOLT，否則之後的入金都會失敗。 */
  async proposeTreasury(address: Address, treasury: Address): Promise<SentTx> {
    const t = lower(getAddress(treasury));
    if (t === ZERO) throw new AdminActionError("invalid_address", "位址不可為零");
    await this.assertCanReceive(t);
    return this.call(address, "proposeTreasury", [t]);
  }

  /** Info: (20261219 - Luphia) 套用待生效的金庫；套用前再確認一次對方收得下 BOLT */
  async applyTreasury(address: Address): Promise<SentTx> {
    const s = await this.state(address);
    if (s.pendingTreasury !== ZERO) await this.assertCanReceive(s.pendingTreasury);
    return this.call(address, "applyTreasury", []);
  }

  cancelTreasury(address: Address): Promise<SentTx> {
    return this.call(address, "cancelTreasury", []);
  }

  /** Info: (20261219 - Luphia) 提名新的管理者；對方以自己的帳戶呼叫 acceptAdmin() 後才生效。傳入零位址表示取消提名。 */
  proposeAdmin(address: Address, admin: Address): Promise<SentTx> {
    return this.call(address, "proposeAdmin", [lower(getAddress(admin))]);
  }

  /**
   * Info: (20261219 - Luphia) 把系統金鑰累積的 BOLT（金庫原本是系統金鑰時收到的入金）轉到合約目前的金庫，留下付手續費的部分。
   * 只能轉到合約的金庫：要把 BOLT 轉到別處，得先變更金庫並等 48 小時，後臺被冒用時也有反應的時間。
   */
  async sweepToTreasury(address: Address): Promise<SentTx & { amountWei: bigint; to: Address }> {
    const s = await this.state(address);
    if (s.treasury === this.operator) throw new AdminActionError("treasury_is_operator", "金庫就是系統金鑰，不需要轉出；先把金庫變更為 CAFECA 的帳戶");
    return this.serial(async () => {
      const amountWei = (await this.balance()) - OPERATOR_GAS_RESERVE_WEI;
      if (amountWei <= 0n) throw new AdminActionError("nothing_to_sweep", "系統金鑰的 BOLT 不超過保留的手續費，不需要轉出");
      const hash = await this.withGasCheck(this.wallet.sendTransaction({ to: s.treasury, value: amountWei, account: this.wallet.account!, chain: this.wallet.chain }), amountWei);
      return { ...(await this.wait(hash)), amountWei, to: s.treasury };
    });
  }

  private async assertCanReceive(to: Address): Promise<void> {
    try {
      await this.withGasCheck(this.pub.estimateGas({ account: this.operator, to, value: 1n }), 1n);
    } catch (e) {
      if (e instanceof AdminActionError && e.code === "insufficient_funds") throw e;
      throw new AdminActionError("treasury_cannot_receive", "這個位址收不下 BOLT（合約沒有接收原生幣的功能，或執行失敗）；設為金庫後所有入金都會失敗");
    }
  }
}
