import { aihubDepositAbi } from "@aihub/contracts";
import { type Address, type Hex, encodeFunctionData, formatUnits, parseUnits } from "viem";

export { aihubDepositAbi };

/** Info: (20261219 - Luphia) BOLT 的小數位數；1 BOLT = 10^18 wei */
export const BOLT_DECIMALS = 18;
export const WEI_PER_BOLT = 10n ** 18n;
/** Info: (20261219 - Luphia) 記帳單位：1 USD = 1,000,000 micro-USD */
export const MICRO_PER_USD = 1_000_000n;

/** Info: (20261219 - Luphia) 入金合約發出的 `Deposited` 事件，加上它在鏈上的位置 */
export interface DepositEvent {
  /** Info: (20261219 - Luphia) 入帳的 AIHub 帳號（小寫） */
  account: Address;
  /** Info: (20261219 - Luphia) 付款的地址（小寫） */
  payer: Address;
  amountWei: bigint;
  /** Info: (20261219 - Luphia) 合約依牌價折算的金額（micro-USD，內扣手續費前） */
  usdMicro: bigint;
  /** Info: (20261219 - Luphia) 折算用的牌價：1 BOLT 折合多少 micro-USD */
  rate: bigint;
  /** Info: (20261219 - Luphia) 合約的入金序號，從 1 開始逐筆遞增 */
  seq: bigint;
  txHash: Hex;
  /** Info: (20261219 - Luphia) 事件在區塊中的 log 位置 */
  logIndex: number;
  blockNumber: bigint;
  blockHash: Hex;
}

/** Info: (20261219 - Luphia) 入金合約目前的設定 */
export interface DepositContractConfig {
  admin: Address;
  treasury: Address;
  rateSetter: Address;
  /** Info: (20261219 - Luphia) 1 BOLT 折合多少 micro-USD；0 表示尚未設定 */
  usdMicroPerBolt: bigint;
  /** Info: (20261219 - Luphia) 牌價失效的時間（unix 秒） */
  rateValidUntil: bigint;
  minDepositUsdMicro: bigint;
  paused: boolean;
  /** Info: (20261219 - Luphia) 已成功的入金筆數 */
  seq: bigint;
}

/** Info: (20261219 - Luphia) 與合約相同的折算：無條件捨去到 micro-USD */
export function usdMicroForWei(amountWei: bigint, usdMicroPerBolt: bigint): bigint {
  return (amountWei * usdMicroPerBolt) / WEI_PER_BOLT;
}

/** Info: (20261219 - Luphia) 折算後至少有 `usdMicro` 所需的最少 BOLT（wei）：無條件進位，確保合約算出來的金額不低於目標 */
export function weiForUsdMicro(usdMicro: bigint, usdMicroPerBolt: bigint): bigint {
  if (usdMicroPerBolt <= 0n) throw new RangeError("牌價尚未設定");
  if (usdMicro < 0n) throw new RangeError("金額不可為負");
  return (usdMicro * WEI_PER_BOLT + usdMicroPerBolt - 1n) / usdMicroPerBolt;
}

/** Info: (20261219 - Luphia) wei → 十進位字串的 BOLT，不帶多餘的零（例如 "40"、"12.5"） */
export const formatBolt = (wei: bigint): string => formatUnits(wei, BOLT_DECIMALS);

/** Info: (20261219 - Luphia) 十進位字串的 BOLT → wei；小數超過 18 位或不是數字時丟出錯誤 */
export function parseBolt(text: string): bigint {
  if (!/^\d+(\.\d{1,18})?$/.test(text)) throw new RangeError(`不是有效的 BOLT 數量：${text}`);
  return parseUnits(text, BOLT_DECIMALS);
}

/** Info: (20261219 - Luphia) 牌價（micro-USD／BOLT）→「1 BOLT 折合多少 USD」的字串，固定 6 位小數 */
export function formatRate(usdMicroPerBolt: bigint): string {
  const s = usdMicroPerBolt.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`;
}

/** Info: (20261219 - Luphia) `deposit(account, minUsdMicro)` 的 calldata */
export function encodeDeposit(account: Address, minUsdMicro: bigint): Hex {
  return encodeFunctionData({ abi: aihubDepositAbi, functionName: "deposit", args: [account, minUsdMicro] });
}

/** Info: (20261219 - Luphia) 現在送出這個金額的入金會被拒絕的原因；可以入金時回傳 null。`now` 是 unix 秒 */
export function depositBlocker(cfg: Pick<DepositContractConfig, "paused" | "usdMicroPerBolt" | "rateValidUntil" | "minDepositUsdMicro">, amountWei: bigint, now: bigint): "paused" | "rate_expired" | "below_minimum" | null {
  if (cfg.paused) return "paused";
  if (cfg.usdMicroPerBolt === 0n || now > cfg.rateValidUntil) return "rate_expired";
  if (usdMicroForWei(amountWei, cfg.usdMicroPerBolt) < cfg.minDepositUsdMicro) return "below_minimum";
  return null;
}

/** Info: (20261219 - Luphia) CAIP-2 的鏈代號，入金紀錄的 `chain` 欄位用它 */
export const caip2 = (chainId: number): string => `eip155:${chainId}`;

/** Info: (20261219 - Luphia) chain-worker 寫進資料庫、供主控台與 API 顯示的入金狀態（chain_state 的 `bolt_deposit`） */
export const DEPOSIT_SNAPSHOT_KEY = "bolt_deposit";

export interface DepositSnapshot {
  /** Info: (20261219 - Luphia) mainnet 以外的值會在主控台標示為測試環境 */
  network: string;
  chainId: number;
  /** Info: (20261219 - Luphia) 給使用者與代理送交易用的公開 RPC */
  rpcUrl: string;
  explorerUrl: string | null;
  contract: Address;
  admin: Address;
  treasury: Address;
  rateSetter: Address;
  usdMicroPerBolt: string;
  /** Info: (20261219 - Luphia) unix 秒 */
  rateValidUntil: number;
  minDepositUsdMicro: string;
  paused: boolean;
  seq: string;
  /** Info: (20261219 - Luphia) 已處理到的區塊高度 */
  cursorBlock: string;
  /** Info: (20261219 - Luphia) 入帳停止的原因；正常運作時為 null */
  halted: string | null;
}

export function parseSnapshot(raw: string | null): DepositSnapshot | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as DepositSnapshot;
    return typeof s.contract === "string" && typeof s.chainId === "number" ? s : null;
  } catch {
    return null;
  }
}
