import { type Hex, custom, decodeFunctionData, getAddress, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, numberToHex, pad } from "viem";
import { describe, expect, it } from "vitest";
import { RpcDepositSource, aihubDepositAbi, depositBlocker, encodeDeposit, formatBolt, formatRate, parseBolt, parseSnapshot, usdMicroForWei, weiForUsdMicro } from "./index";

const CONTRACT = "0x00000000000000000000000000000000000000Aa";
/** Info: (20261219 - Luphia) 校驗碼格式；系統內的帳號一律存小寫 */
const USER = getAddress("0x64fdac51a74bec427e3024f8bd6cab20d3a37418");
const PAYER = "0x00000000000000000000000000000000000000d1";
const BOLT = 10n ** 18n;

describe("折算", () => {
  it("與合約相同：無條件捨去到 micro-USD", () => {
    expect(usdMicroForWei(40n * BOLT, 2_500_000n)).toBe(100_000_000n);
    expect(usdMicroForWei(31n * BOLT, 3_333_333n)).toBe(103_333_323n);
    expect(usdMicroForWei(40n * BOLT - 1n, 2_500_000n)).toBe(99_999_999n);
    expect(usdMicroForWei(1000n * BOLT, 100_000n)).toBe(100_000_000n);
  });

  it("反推所需的 BOLT 時無條件進位，折算回來不會低於目標", () => {
    for (const rate of [100_000n, 2_500_000n, 3_333_333n, 7n, 999_999_999n]) {
      for (const usd of [1n, 100_000_000n, 123_456_789n, 99_999_999n]) {
        const wei = weiForUsdMicro(usd, rate);
        expect(usdMicroForWei(wei, rate)).toBeGreaterThanOrEqual(usd);
        // Info: (20261219 - Luphia) 少 1 wei 就不夠（或剛好整除時仍夠，但不會多付超過一個最小單位的價值）
        if (wei > 0n) expect(usdMicroForWei(wei - 1n, rate)).toBeLessThanOrEqual(usd);
      }
    }
    expect(weiForUsdMicro(100_000_000n, 100_000n)).toBe(1000n * BOLT);
    expect(() => weiForUsdMicro(1n, 0n)).toThrow();
  });

  it("BOLT 數量的字串轉換", () => {
    expect(formatBolt(40n * BOLT)).toBe("40");
    expect(formatBolt(125n * 10n ** 17n)).toBe("12.5");
    expect(parseBolt("12.5")).toBe(125n * 10n ** 17n);
    expect(parseBolt("0.000000000000000001")).toBe(1n);
    for (const bad of ["", "1e3", "-1", "1.", ".5", "0.0000000000000000001", "1,000", " 1"]) expect(() => parseBolt(bad)).toThrow();
  });

  it("牌價的顯示固定 6 位小數", () => {
    expect(formatRate(100_000n)).toBe("0.100000");
    expect(formatRate(2_500_000n)).toBe("2.500000");
    expect(formatRate(1n)).toBe("0.000001");
    expect(formatRate(123_456_789n)).toBe("123.456789");
  });

  it("入金會被拒絕的原因", () => {
    const cfg = { paused: false, usdMicroPerBolt: 100_000n, rateValidUntil: 1000n, minDepositUsdMicro: 100_000_000n };
    expect(depositBlocker(cfg, 1000n * BOLT, 1000n)).toBeNull();
    expect(depositBlocker(cfg, 1000n * BOLT, 1001n)).toBe("rate_expired");
    expect(depositBlocker(cfg, 999n * BOLT, 1000n)).toBe("below_minimum");
    expect(depositBlocker({ ...cfg, paused: true }, 1000n * BOLT, 1000n)).toBe("paused");
    expect(depositBlocker({ ...cfg, usdMicroPerBolt: 0n }, 1000n * BOLT, 1000n)).toBe("rate_expired");
  });

  it("deposit 的 calldata 可以解回原本的參數", () => {
    const d = decodeFunctionData({ abi: aihubDepositAbi, data: encodeDeposit(USER, 95_000_000n) });
    expect(d.functionName).toBe("deposit");
    expect(d.args).toEqual([USER, 95_000_000n]);
    // Info: (20261219 - Luphia) 系統內的帳號是小寫，同樣可以編碼
    expect(encodeDeposit(USER.toLowerCase() as `0x${string}`, 95_000_000n)).toBe(encodeDeposit(USER, 95_000_000n));
  });

  it("快照格式不對時視為沒有", () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot("{")).toBeNull();
    expect(parseSnapshot('{"cluster":"devnet"}')).toBeNull();
    expect(parseSnapshot('{"contract":"0x1","chainId":28222}')).not.toBeNull();
  });
});

// Info: (20261219 - Luphia) ---- 以假的 JSON-RPC 測 RpcDepositSource ----

const hash = (n: number): Hex => pad(numberToHex(n), { size: 32 });
const block = (n: number) => ({ number: numberToHex(n), hash: hash(n), parentHash: hash(n - 1), timestamp: "0x1", transactions: [], gasLimit: "0x1", gasUsed: "0x0", size: "0x1", nonce: "0x0000000000000000", difficulty: "0x0", extraData: "0x", logsBloom: null, miner: PAYER, mixHash: hash(0), receiptsRoot: hash(0), sha3Uncles: hash(0), stateRoot: hash(0), transactionsRoot: hash(0), uncles: [] });

function depositedLog(o: { block: number; logIndex: number; tx: number; seq: bigint; amountWei: bigint; rate: bigint; address?: string }) {
  const topics = encodeEventTopics({ abi: aihubDepositAbi, eventName: "Deposited", args: { account: USER, payer: PAYER } });
  const data = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [o.amountWei, usdMicroForWei(o.amountWei, o.rate), o.rate, o.seq]);
  return { address: o.address ?? CONTRACT, topics, data, blockNumber: numberToHex(o.block), blockHash: hash(o.block), transactionHash: hash(1000 + o.tx), transactionIndex: "0x0", logIndex: numberToHex(o.logIndex), removed: false };
}

const VALUES: Record<string, unknown> = { admin: PAYER, treasury: PAYER, rateSetter: USER, usdMicroPerBolt: 100_000n, rateValidUntil: 1_800_000_000n, minDepositUsdMicro: 100_000_000n, paused: false, seq: 2n };

function fakeRpc(logs: ReturnType<typeof depositedLog>[], finalized = 120) {
  const calls: { method: string; params: unknown }[] = [];
  const transport = custom({
    async request({ method, params }: { method: string; params: unknown[] }) {
      calls.push({ method, params });
      if (method === "eth_chainId") return "0x6e3e";
      if (method === "eth_getBlockByNumber") {
        const tag = params[0] as string;
        if (tag === "finalized") return block(finalized);
        const n = Number(BigInt(tag));
        return n <= finalized + 5 ? block(n) : null;
      }
      if (method === "eth_getLogs") {
        const f = params[0] as { fromBlock: Hex; toBlock: Hex; address: string };
        return logs.filter((l) => l.address.toLowerCase() === f.address.toLowerCase() && BigInt(l.blockNumber) >= BigInt(f.fromBlock) && BigInt(l.blockNumber) <= BigInt(f.toBlock));
      }
      if (method === "eth_call") {
        const { data } = params[0] as { data: Hex };
        const { functionName } = decodeFunctionData({ abi: aihubDepositAbi, data });
        return encodeFunctionResult({ abi: aihubDepositAbi, functionName: functionName as "seq", result: VALUES[functionName] as never });
      }
      if (method === "eth_getTransactionReceipt") {
        const h = params[0] as Hex;
        const own = logs.filter((l) => l.transactionHash === h);
        if (own.length === 0) return null;
        return { transactionHash: h, status: "0x1", logs: own, blockNumber: own[0]!.blockNumber, blockHash: own[0]!.blockHash, transactionIndex: "0x0", from: PAYER, to: CONTRACT, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: "0x", type: "0x2" };
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  return { transport, calls };
}

describe("RpcDepositSource", () => {
  const logs = [
    depositedLog({ block: 110, logIndex: 3, tx: 2, seq: 2n, amountWei: 2000n * BOLT, rate: 100_000n }),
    depositedLog({ block: 105, logIndex: 0, tx: 1, seq: 1n, amountWei: 1000n * BOLT, rate: 100_000n }),
    depositedLog({ block: 106, logIndex: 0, tx: 3, seq: 9n, amountWei: 1000n * BOLT, rate: 100_000n, address: "0x00000000000000000000000000000000000000bb" }),
  ];

  it("讀取鏈 id、已定案的區塊與區塊雜湊", async () => {
    const { transport } = fakeRpc(logs);
    const s = new RpcDepositSource(transport, CONTRACT);
    expect(await s.chainId()).toBe(28222);
    expect(await s.finalized()).toEqual({ number: 120n, hash: hash(120) });
    expect(await s.blockHash(100n)).toBe(hash(100));
    expect(await s.blockHash(999n)).toBeNull();
  });

  it("讀取合約設定，位址一律小寫", async () => {
    const s = new RpcDepositSource(fakeRpc(logs).transport, CONTRACT);
    expect(await s.config()).toEqual({ admin: PAYER, treasury: PAYER, rateSetter: USER.toLowerCase(), usdMicroPerBolt: 100_000n, rateValidUntil: 1_800_000_000n, minDepositUsdMicro: 100_000_000n, paused: false, seq: 2n });
  });

  it("只取這個合約在範圍內的入金事件，依區塊與 log 位置排序", async () => {
    const { transport, calls } = fakeRpc(logs);
    const s = new RpcDepositSource(transport, CONTRACT);
    const evs = await s.deposits(100n, 120n);
    expect(evs.map((e) => e.seq)).toEqual([1n, 2n]);
    expect(evs[0]).toEqual({ account: USER.toLowerCase(), payer: PAYER, amountWei: 1000n * BOLT, usdMicro: 100_000_000n, rate: 100_000n, seq: 1n, txHash: hash(1001), logIndex: 0, blockNumber: 105n, blockHash: hash(105) });
    expect(await s.deposits(106n, 109n)).toEqual([]);
    const q = calls.find((c) => c.method === "eth_getLogs")!.params as [{ fromBlock: string; toBlock: string }];
    expect(q[0].fromBlock).toBe("0x64");
    expect(q[0].toBlock).toBe("0x78");
  });

  it("以交易雜湊查入金事件；交易還沒上鏈時回傳 null", async () => {
    const s = new RpcDepositSource(fakeRpc(logs).transport, CONTRACT);
    expect((await s.depositsInTransaction(hash(1002)))!.map((e) => e.seq)).toEqual([2n]);
    expect(await s.depositsInTransaction(hash(1003))).toEqual([]); // Info: (20261219 - Luphia) 別的合約的事件
    expect(await s.depositsInTransaction(hash(4242))).toBeNull();
  });
});
