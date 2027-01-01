import { aihubDepositAbi } from "@aihub/contracts";
import {
  type Address,
  type Hex,
  type PublicClient,
  BaseError,
  ContractFunctionRevertedError,
  EstimateGasExecutionError,
  InternalRpcError,
  InvalidInputRpcError,
  TransactionRejectedRpcError,
  decodeErrorResult,
  encodeErrorResult,
  isHex,
} from "viem";

/** Info: (20270101 - Luphia) Hardhat 3.0.15 會省略 eth_call 的還原資料。只在這種模擬失敗時向 Hardhat 做唯讀追蹤，不重送交易。 */
export async function hardhatRevertName(client: PublicClient, error: unknown, call: () => { from: Address; to: Address; data: Hex }): Promise<string | null> {
  if (!(error instanceof BaseError) || !error.walk((e) => e instanceof InternalRpcError)) return null;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError) || revert.raw || revert.reason !== "Internal error") return null;

  try {
    const diagnostic = { retryCount: 0, signal: AbortSignal.timeout(3000) };
    const version = await client.request({ method: "web3_clientVersion" }, diagnostic);
    if (!version.startsWith("HardhatNetwork/")) return null;
    const options = { disableMemory: true, disableStorage: true, disableStack: true };
    const trace = await client.request<{
      Parameters: [ReturnType<typeof call>, "latest", typeof options];
      ReturnType: { failed: boolean; returnValue: Hex };
    }>({ method: "debug_traceCall", params: [call(), "latest", options] }, diagnostic);
    if (trace.failed !== true || !isHex(trace.returnValue, { strict: true })) return null;

    // Info: (20270101 - Luphia) 只接受入金合約定義且能完整還原的錯誤，排除未知、截斷或夾帶其他資料的回應。
    const { abiItem, errorName, args } = decodeErrorResult({ abi: aihubDepositAbi, data: trace.returnValue });
    if (!aihubDepositAbi.some((item) => item.type === "error" && item.name === errorName)) return null;
    return encodeErrorResult({ abi: [abiItem], errorName, args }) === trace.returnValue.toLowerCase() ? errorName : null;
  } catch {
    return null;
  }
}

/** Info: (20270101 - Luphia) 只在估算 gas 失敗時核對費用與餘額，避免將 RPC、收據或合約錯誤誤判為餘額不足。 */
export async function balanceLimitsGas(client: PublicClient, error: unknown, address: Address, value: bigint): Promise<boolean> {
  if (!(error instanceof BaseError) || !error.walk((e) => e instanceof EstimateGasExecutionError)) return false;
  // Info: (20270101 - Luphia) BorgChain 直接回報所需的最高費用及餘額。
  const input = error.walk((e) => e instanceof InvalidInputRpcError);
  if (input instanceof InvalidInputRpcError) {
    const match = /^Transaction\(LackOfFundForMaxFee \{ fee: (\d{1,78}), balance: (\d{1,78}) \}\)$/.exec(input.details);
    return !!match && BigInt(match[1]!) > BigInt(match[2]!);
  }

  // Info: (20270101 - Luphia) Anvil 的上限也可能來自節點限制，須與扣除轉帳金額後能負擔的 gas 數一致。
  const rejected = error.walk((e) => e instanceof TransactionRejectedRpcError);
  if (!(rejected instanceof TransactionRejectedRpcError)) return false;
  const allowance = /^Out of gas: gas required exceeds allowance: (\d{1,20})$/i.exec(rejected.details ?? "")?.[1];
  if (!allowance) return false;
  try {
    const [balance, { maxFeePerGas }] = await Promise.all([client.getBalance({ address }), client.estimateFeesPerGas()]);
    return maxFeePerGas > 0n && balance >= value && (balance - value) / maxFeePerGas === BigInt(allowance);
  } catch {
    return false;
  }
}
