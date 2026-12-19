import { type Address, defineChain } from "viem";

/** Info: (20261219 - Luphia) BorgChain 的連線設定；web、gateway 與 chain-worker 共用同一組環境變數與預設值 */
export interface BorgchainConfig {
  /** Info: (20261219 - Luphia) 伺服器自己連的 RPC */
  rpcUrl: string;
  chainId: number;
  /** Info: (20261219 - Luphia) mainnet 以外的值會在主控台標示為測試環境 */
  network: string;
  /** Info: (20261219 - Luphia) 顯示給使用者與代理、讓他們送交易用的 RPC */
  publicRpcUrl: string;
  explorerUrl: string | null;
}

export function borgchainConfig(env: Record<string, string | undefined> = process.env): BorgchainConfig {
  const network = env.BORGCHAIN_NETWORK || "testnet";
  const rpcUrl = env.BORGCHAIN_RPC_URL || "https://borg-rpc.caloud.tw";
  const chainId = Number(env.BORGCHAIN_CHAIN_ID || 28222);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error("BORGCHAIN_CHAIN_ID 必須是正整數");
  return {
    rpcUrl,
    chainId,
    network,
    publicRpcUrl: env.BORGCHAIN_PUBLIC_RPC_URL || rpcUrl,
    explorerUrl: env.BORGCHAIN_EXPLORER_URL || (network === "testnet" && !env.BORGCHAIN_RPC_URL ? "https://borg-explorer.caloud.tw" : null),
  };
}

export const borgchain = (c: Pick<BorgchainConfig, "chainId" | "rpcUrl">) =>
  defineChain({ id: c.chainId, name: "BorgChain", nativeCurrency: { name: "BOLT", symbol: "BOLT", decimals: 18 }, rpcUrls: { default: { http: [c.rpcUrl] } } });

/** Info: (20261219 - Luphia) 後臺部署的入金合約，存在 settings 的 `bolt_deposit_contract`。chain-worker 讀它決定要讀哪個合約。 */
export const DEPOSIT_CONTRACT_SETTING = "bolt_deposit_contract";

export interface DeployedContract {
  chainId: number;
  /** Info: (20261219 - Luphia) 小寫 */
  address: Address;
  /** Info: (20261219 - Luphia) 部署交易所在的區塊；chain-worker 從這裡開始讀事件 */
  startBlock: string;
  deployTx: `0x${string}`;
  deployedAt: string;
  /** Info: (20261219 - Luphia) 部署的管理者帳號 */
  deployedBy: string;
}

export function parseDeployedContract(raw: string | null | undefined): DeployedContract | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as DeployedContract;
    return /^0x[0-9a-f]{40}$/.test(d.address) && /^\d+$/.test(d.startBlock) && Number.isInteger(d.chainId) ? d : null;
  } catch {
    return null;
  }
}
