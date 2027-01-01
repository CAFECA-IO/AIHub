import { encodeErrorResult, http, numberToHex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { DepositContractAdmin, aihubDepositAbi } from "./index";

const contract = "0x00000000000000000000000000000000000000ab";
const notAdmin = encodeErrorResult({ abi: aihubDepositAbi, errorName: "NotAdmin" });
const locked = encodeErrorResult({ abi: aihubDepositAbi, errorName: "TreasuryNotReady", args: [123456n] });
const internal = { error: { code: -32603, message: "Internal error", data: { message: "Internal error" } } };
const unsupported = { error: { code: -32601, message: "Method not found" } };
const hardhat = { result: "HardhatNetwork/3.0.15/@nomicfoundation/edr/0.3.8" };

/** Info: (20270101 - Luphia) 保留節點的 JSON-RPC 回應格式，經過 viem 的 HTTP 錯誤封裝，不需要連線或設定測試鏈。 */
function mockAdmin(replies: Record<string, unknown>) {
  const cfg = { chainId: 28222, rpcUrl: "http://rpc.invalid" };
  const calls: { method: string; params: unknown[] }[] = [];
  const transport = http(cfg.rpcUrl, {
    retryCount: 0,
    async fetchFn(_, init) {
      const { id, method, params } = JSON.parse(String(init?.body));
      calls.push({ method, params });
      return Response.json({ jsonrpc: "2.0", id, ...(replies[method] ?? unsupported) });
    },
  });
  const admin = new DepositContractAdmin(generatePrivateKey(), cfg, { transport });
  return { admin, calls, methods: () => calls.map((call) => call.method) };
}

describe("入金合約的模擬失敗", () => {
  it("優先使用節點回傳的合約錯誤，不追蹤、不送交易", async () => {
    const { admin, methods } = mockAdmin({ eth_call: { error: { code: 3, message: "execution reverted", data: notAdmin } } });
    await expect(admin.setPaused(contract, true)).rejects.toMatchObject({ code: "revert_NotAdmin" });
    expect(methods()).toEqual(["eth_call"]);
  });

  it("舊版 Hardhat 只追蹤相同的唯讀呼叫，取回合約拒絕原因", async () => {
    const { admin, methods, calls } = mockAdmin({ eth_call: internal, web3_clientVersion: hardhat, debug_traceCall: { result: { failed: true, returnValue: notAdmin } } });
    await expect(admin.setPaused(contract, true)).rejects.toMatchObject({ code: "revert_NotAdmin" });
    expect(methods()).toEqual(["eth_call", "web3_clientVersion", "debug_traceCall"]);
    expect(calls[2]?.params.slice(0, 2)).toEqual(calls[0]?.params);
  });

  it.each([
    ["未提供追蹤", unsupported],
    ["追蹤已成功", { result: { failed: false, returnValue: notAdmin } }],
    ["不明錯誤", { result: { failed: true, returnValue: "0xdeadbeef" } }],
    ["截斷參數", { result: { failed: true, returnValue: locked.slice(0, 10) } }],
    ["多餘資料", { result: { failed: true, returnValue: notAdmin + "00" } }],
  ])("Hardhat %s 時保留原始分類", async (_, trace) => {
    const { admin, methods } = mockAdmin({ eth_call: internal, web3_clientVersion: hardhat, debug_traceCall: trace });
    await expect(admin.setPaused(contract, true)).rejects.toMatchObject({ code: "chain_error" });
    expect(methods()).toEqual(["eth_call", "web3_clientVersion", "debug_traceCall"]);
  });

  it("其他節點回報內部錯誤時，不追蹤也不以零餘額覆蓋原因", async () => {
    const { admin, methods } = mockAdmin({ eth_call: internal, web3_clientVersion: { result: "BorgChain" }, eth_getBalance: { result: "0x0" } });
    await expect(admin.setPaused(contract, true)).rejects.toMatchObject({ code: "chain_error" });
    expect(methods()).toEqual(["eth_call", "web3_clientVersion"]);
  });

  it("節點不支援版本查詢時仍回報模擬錯誤，佇列中的下一個請求能繼續執行", async () => {
    const { admin, methods } = mockAdmin({ eth_call: internal });
    const results = await Promise.allSettled([admin.setPaused(contract, true), admin.setPaused(contract, false)]);
    expect(results).toMatchObject(Array(2).fill({ status: "rejected", reason: { code: "chain_error" } }));
    expect(methods()).toEqual(["eth_call", "web3_clientVersion", "eth_call", "web3_clientVersion"]);
  });
});

describe("入金合約的手續費估算", () => {
  // Info: (20270101 - Luphia) viem 預設的最高單價為基本費用的 1.2 倍加優先費，此處為 13 wei。
  const estimate = {
    eth_chainId: { result: numberToHex(28222) },
    eth_getTransactionCount: { result: "0x0" },
    eth_getBlockByNumber: { result: { baseFeePerGas: "0xa", transactions: [] } },
    eth_maxPriorityFeePerGas: { result: "0x1" },
  };

  it.each([
    ["零餘額", 0n, "0", "insufficient_funds"],
    ["非零餘額", 13n * 95n + 1n, "95", "insufficient_funds"],
    ["高於基本交易用量仍無法部署", 13n * 52159n, "52159", "insufficient_funds"],
    ["節點上限與餘額不符", 13n * 1000000n, "95", "chain_error"],
    ["無法確認餘額", null, "95", "chain_error"],
  ] as const)("Anvil %s", async (_, balance, limit, code) => {
    const { admin, methods } = mockAdmin({
      ...estimate,
      eth_getBalance: balance === null ? unsupported : { result: numberToHex(balance) },
      eth_estimateGas: { error: { code: -32003, message: `Out of gas: gas required exceeds allowance: ${limit}` } },
    });
    await expect(admin.deploy()).rejects.toMatchObject({ code });
    expect(methods().filter((m) => m === "eth_estimateGas")).toHaveLength(1);
    expect(methods()).not.toContain("eth_sendRawTransaction");
  });

  it.each([
    ["Sender doesn't have enough funds to send tx.", "insufficient_funds"],
    ["insufficient funds for gas * price + value", "insufficient_funds"],
    ["Transaction(LackOfFundForMaxFee { fee: 335544320000000, balance: 0 })", "insufficient_funds"],
    ["Transaction(LackOfFundForMaxFee { fee: 335544320000000, balance: 123 })", "insufficient_funds"],
    ["Transaction(LackOfFundForMaxFee { fee: 10, balance: 100 })", "chain_error"],
    ["gas required exceeds allowance (OutOfGas)", "chain_error"],
    ["Sender has enough funds", "chain_error"],
    ["Out of gas", "chain_error"],
    ["nonce too low", "chain_error"],
  ])("保留節點的明確訊息 %s", async (message, code) => {
    const { admin, methods } = mockAdmin({ ...estimate, eth_estimateGas: { error: { code: -32000, message } } });
    await expect(admin.deploy()).rejects.toMatchObject({ code });
    expect(methods()).not.toContain("eth_getBalance");
  });

  it("金庫收款檢查時，系統金鑰餘額不足不會誤報為金庫拒收", async () => {
    const { admin, methods } = mockAdmin({
      eth_estimateGas: { error: { code: -32000, message: "Transaction(LackOfFundForMaxFee { fee: 1, balance: 0 })" } },
    });
    await expect(admin.proposeTreasury(contract, contract)).rejects.toMatchObject({ code: "insufficient_funds" });
    expect(methods()).toEqual(["eth_estimateGas"]);
  });
});
