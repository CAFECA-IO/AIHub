import { type Address, type Hex, type PublicClient, type Transport, createPublicClient, getAddress, http, parseEventLogs } from "viem";
import { type DepositContractConfig, type DepositEvent, aihubDepositAbi } from "./deposit";

export interface BlockRef {
  number: bigint;
  hash: Hex;
}

/** Info: (20261219 - Luphia) chain-worker 讀取入金合約所需的操作；測試時以記憶體內的假鏈取代 */
export interface DepositSource {
  readonly contract: Address;
  chainId(): Promise<number>;
  /** Info: (20261219 - Luphia) 已定案的最新區塊 */
  finalized(): Promise<BlockRef>;
  /** Info: (20261219 - Luphia) 指定高度的區塊雜湊；區塊不存在時回傳 null */
  blockHash(number: bigint): Promise<Hex | null>;
  config(): Promise<DepositContractConfig>;
  /** Info: (20261219 - Luphia) 區塊範圍內（含兩端）的入金事件，依區塊高度與 log 位置排序 */
  deposits(fromBlock: bigint, toBlock: bigint): Promise<DepositEvent[]>;
}

const lower = (a: string) => a.toLowerCase() as Address;

function toEvents(logs: Parameters<typeof parseEventLogs>[0]["logs"]): DepositEvent[] {
  const parsed = parseEventLogs({ abi: aihubDepositAbi, eventName: "Deposited", logs, strict: true });
  const out: DepositEvent[] = [];
  for (const l of parsed) {
    // Info: (20261219 - Luphia) 還沒進區塊的 log 沒有位置資訊；只查已定案的範圍時不會出現
    if (l.blockNumber === null || l.blockHash === null || l.transactionHash === null || l.logIndex === null) continue;
    out.push({
      account: lower(l.args.account),
      payer: lower(l.args.payer),
      amountWei: l.args.amountWei,
      usdMicro: l.args.usdMicro,
      rate: l.args.rate,
      seq: l.args.seq,
      txHash: l.transactionHash,
      logIndex: l.logIndex,
      blockNumber: l.blockNumber,
      blockHash: l.blockHash,
    });
  }
  return out.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
}

/** Info: (20261219 - Luphia) 以 JSON-RPC 讀取 BorgChain 上的入金合約。只讀取，不持有金鑰、不送交易。 */
export class RpcDepositSource implements DepositSource {
  readonly contract: Address;
  private readonly client: PublicClient;

  constructor(rpc: string | Transport, contract: string) {
    this.contract = getAddress(contract);
    this.client = createPublicClient({ transport: typeof rpc === "string" ? http(rpc, { timeout: 20_000, retryCount: 2 }) : rpc });
  }

  chainId(): Promise<number> {
    return this.client.getChainId();
  }

  async finalized(): Promise<BlockRef> {
    const b = await this.client.getBlock({ blockTag: "finalized" });
    return { number: b.number, hash: b.hash };
  }

  async blockHash(number: bigint): Promise<Hex | null> {
    try {
      return (await this.client.getBlock({ blockNumber: number })).hash;
    } catch (e) {
      if ((e as { name?: string }).name === "BlockNotFoundError") return null;
      throw e;
    }
  }

  async config(): Promise<DepositContractConfig> {
    const read = <F extends "admin" | "treasury" | "rateSetter" | "usdMicroPerBolt" | "rateValidUntil" | "minDepositUsdMicro" | "paused" | "seq">(functionName: F) =>
      this.client.readContract({ address: this.contract, abi: aihubDepositAbi, functionName });
    const [admin, treasury, rateSetter, usdMicroPerBolt, rateValidUntil, minDepositUsdMicro, paused, seq] = await Promise.all([
      read("admin"),
      read("treasury"),
      read("rateSetter"),
      read("usdMicroPerBolt"),
      read("rateValidUntil"),
      read("minDepositUsdMicro"),
      read("paused"),
      read("seq"),
    ]);
    return { admin: lower(admin), treasury: lower(treasury), rateSetter: lower(rateSetter), usdMicroPerBolt, rateValidUntil: BigInt(rateValidUntil), minDepositUsdMicro, paused, seq };
  }

  async deposits(fromBlock: bigint, toBlock: bigint): Promise<DepositEvent[]> {
    const logs = await this.client.getLogs({ address: this.contract, fromBlock, toBlock });
    return toEvents(logs);
  }

  /** Info: (20261219 - Luphia) 一筆交易裡、由這個合約發出的入金事件（交易還沒上鏈時回傳 null） */
  async depositsInTransaction(txHash: Hex): Promise<DepositEvent[] | null> {
    const r = await this.transaction(txHash);
    return r === null ? null : r.events;
  }

  /** Info: (20261219 - Luphia) 交易的結果：還沒上鏈為 null；執行失敗（例如牌價過期、低於最低儲值）時 reverted 為真、沒有事件 */
  async transaction(txHash: Hex): Promise<{ reverted: boolean; events: DepositEvent[] } | null> {
    try {
      const r = await this.client.getTransactionReceipt({ hash: txHash });
      if (r.status !== "success") return { reverted: true, events: [] };
      return { reverted: false, events: toEvents(r.logs.filter((l) => l.address.toLowerCase() === this.contract.toLowerCase())) };
    } catch (e) {
      if ((e as { name?: string }).name === "TransactionReceiptNotFoundError") return null;
      throw e;
    }
  }
}
