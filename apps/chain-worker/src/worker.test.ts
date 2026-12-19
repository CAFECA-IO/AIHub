import { DEPOSIT_SNAPSHOT_KEY, type BlockRef, type DepositContractConfig, type DepositEvent, type DepositSnapshot, type DepositSource } from "@aihub/borgchain";
import type { NewDeposit } from "@aihub/db";
import { beforeEach, describe, expect, it } from "vitest";
import { DepositWorker, type DepositStore, type WorkerOptions } from "./worker";

const CONTRACT = "0x00000000000000000000000000000000000000Aa" as const;
const USER = "0x64fdac51a74bec427e3024f8bd6cab20d3a37418" as const;
const PAYER = "0x00000000000000000000000000000000000000d1" as const;
const BOLT = 10n ** 18n;
/** Info: (20261219 - Luphia) 1 BOLT = 0.1 USD */
const RATE = 100_000n;

/** Info: (20261219 - Luphia) 記憶體內的假鏈：區塊雜湊由「創世代號:高度」決定，換創世或重組時雜湊跟著變 */
class FakeChain implements DepositSource {
  readonly contract = CONTRACT;
  id = 28222;
  era = "a";
  head = 0n;
  finalizedAt = 0n;
  events: DepositEvent[] = [];
  /** Info: (20261219 - Luphia) 個別區塊的雜湊覆寫，用來模擬重組 */
  overrides = new Map<bigint, string>();
  cfg: DepositContractConfig = { admin: PAYER, treasury: PAYER, rateSetter: PAYER, usdMicroPerBolt: RATE, rateValidUntil: 2_000_000_000n, minDepositUsdMicro: 100_000_000n, paused: false, seq: 0n };
  failConfig = false;
  queries: [bigint, bigint][] = [];
  private nextSeq = 1n;

  hashOf(n: bigint) {
    return (this.overrides.get(n) ?? `0x${this.era}${n.toString(16).padStart(8, "0")}`) as `0x${string}`;
  }
  /** Info: (20261219 - Luphia) 在指定區塊加一筆入金（預設 1000 BOLT = 100 USD） */
  deposit(block: bigint, o: { bolt?: bigint; seq?: bigint; logIndex?: number; usdMicro?: bigint; account?: `0x${string}` } = {}): DepositEvent {
    const amountWei = (o.bolt ?? 1000n) * BOLT;
    const seq = o.seq ?? this.nextSeq;
    this.nextSeq = seq + 1n;
    const ev: DepositEvent = { account: o.account ?? USER, payer: PAYER, amountWei, usdMicro: o.usdMicro ?? (amountWei * RATE) / BOLT, rate: RATE, seq, txHash: `0x${this.era}tx${seq.toString(16).padStart(6, "0")}`, logIndex: o.logIndex ?? 0, blockNumber: block, blockHash: this.hashOf(block) };
    this.events.push(ev);
    if (block > this.head) this.head = block;
    this.cfg.seq = seq;
    return ev;
  }
  async chainId() {
    return this.id;
  }
  async finalized(): Promise<BlockRef> {
    return { number: this.finalizedAt, hash: this.hashOf(this.finalizedAt) };
  }
  async blockHash(n: bigint) {
    return n <= this.head || n <= this.finalizedAt ? this.hashOf(n) : null;
  }
  async config() {
    if (this.failConfig) throw new Error("execution reverted");
    return { ...this.cfg };
  }
  async deposits(from: bigint, to: bigint) {
    this.queries.push([from, to]);
    return this.events.filter((e) => e.blockNumber >= from && e.blockNumber <= to).sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
  }
}

class MemoryStore implements DepositStore {
  state = new Map<string, string>();
  credited: NewDeposit[] = [];
  async getState(k: string) {
    return this.state.get(k) ?? null;
  }
  async setState(k: string, v: string) {
    this.state.set(k, v);
  }
  async deleteState(k: string) {
    this.state.delete(k);
  }
  async credit(d: NewDeposit) {
    if (this.credited.some((c) => c.chain === d.chain && c.contract === d.contract && c.txHash === d.txHash && c.logIndex === d.logIndex)) return false;
    this.credited.push(d);
    return true;
  }
  snapshot(): DepositSnapshot | null {
    const raw = this.state.get(DEPOSIT_SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as DepositSnapshot) : null;
  }
}

let chain: FakeChain;
let store: MemoryStore;
let logs: { event: string; data?: Record<string, unknown> }[];
let nowMs: number;

const make = (o: Partial<WorkerOptions> = {}) =>
  new DepositWorker(chain, store, { chainId: 28222, startBlock: 100n, network: "testnet", publicRpcUrl: "https://rpc.example", explorerUrl: "https://explorer.example", chunkBlocks: 10n, now: () => nowMs, log: (event, data) => logs.push({ event, data }), ...o });

beforeEach(() => {
  chain = new FakeChain();
  store = new MemoryStore();
  logs = [];
  nowMs = 1_900_000_000_000;
  chain.head = 150n;
  chain.finalizedAt = 150n;
});

describe("入帳", () => {
  it("依事件入帳：折算金額、5% 手續費、BOLT 數量、牌價、付款者與鏈上位置", async () => {
    const ev = chain.deposit(120n, { bolt: 1500n });
    expect(await make().tick()).toBe(1);
    expect(store.credited).toEqual([
      { account: USER, chain: "eip155:28222", contract: CONTRACT.toLowerCase(), symbol: "BOLT", amountRaw: 1500n * BOLT, rateMicro: RATE, payer: PAYER, seq: 1n, grossMicro: 150_000_000n, feeMicro: 7_500_000n, txHash: ev.txHash, logIndex: 0, blockNumber: 120n },
    ]);
  });

  it("分段讀取，每段不超過設定的區塊數，游標停在已定案的區塊", async () => {
    chain.deposit(100n);
    chain.deposit(109n);
    chain.deposit(110n);
    chain.deposit(150n);
    expect(await make().tick()).toBe(4);
    expect(chain.queries).toEqual([
      [100n, 109n],
      [110n, 119n],
      [120n, 129n],
      [130n, 139n],
      [140n, 149n],
      [150n, 150n],
    ]);
    expect(store.credited.map((c) => c.seq)).toEqual([1n, 2n, 3n, 4n]);
    expect(store.snapshot()!.cursorBlock).toBe("150");
  });

  it("重跑不會重複入帳，也不會重讀已處理的區塊", async () => {
    chain.deposit(120n);
    const w = make();
    expect(await w.tick()).toBe(1);
    chain.queries = [];
    expect(await w.tick()).toBe(0);
    expect(chain.queries).toEqual([]);
    expect(store.credited).toHaveLength(1);
  });

  it("只處理已定案的區塊；定案後才入帳", async () => {
    chain.finalizedAt = 119n;
    chain.deposit(120n);
    const w = make();
    expect(await w.tick()).toBe(0);
    expect(store.snapshot()!.cursorBlock).toBe("119");
    chain.finalizedAt = 125n;
    expect(await w.tick()).toBe(1);
  });

  it("同一個區塊的多筆事件依 log 位置的順序入帳", async () => {
    chain.deposit(120n, { logIndex: 5, seq: 2n });
    chain.deposit(120n, { logIndex: 1, seq: 1n });
    expect(await make().tick()).toBe(2);
    expect(store.credited.map((c) => c.logIndex)).toEqual([1, 5]);
  });

  it("重新啟動後從游標接續", async () => {
    chain.deposit(120n);
    await make().tick();
    chain.deposit(160n);
    chain.finalizedAt = 170n;
    chain.head = 170n;
    chain.queries = [];
    expect(await make().tick()).toBe(1);
    expect(chain.queries[0]).toEqual([151n, 160n]);
    expect(store.credited.map((c) => c.seq)).toEqual([1n, 2n]);
  });

  it("一輪最多處理設定的段數，剩下的下一輪繼續", async () => {
    chain.deposit(105n);
    chain.deposit(145n);
    const w = make({ maxChunksPerTick: 2 });
    expect(await w.tick()).toBe(1);
    expect(store.snapshot()!.cursorBlock).toBe("119");
    await w.tick();
    expect(await w.tick()).toBe(1);
    expect(store.snapshot()!.cursorBlock).toBe("150");
  });

  it("起始區塊還沒定案時什麼都不做", async () => {
    chain.finalizedAt = 50n;
    expect(await make().tick()).toBe(0);
    expect(chain.queries).toEqual([]);
    expect(store.snapshot()!.cursorBlock).toBe("-1");
  });

  it("起始區塊是 0 也能運作", async () => {
    chain.deposit(0n);
    chain.deposit(3n);
    expect(await make({ startBlock: 0n }).tick()).toBe(2);
    expect(chain.queries[0]).toEqual([0n, 9n]);
  });
});

describe("停止入帳", () => {
  const haltedReason = () => store.snapshot()!.halted;

  it("chain id 不符：不入帳，並撤掉快照", async () => {
    chain.deposit(120n);
    await make().tick();
    chain.id = 1;
    chain.deposit(130n);
    expect(await make().tick()).toBe(0);
    expect(store.snapshot()).toBeNull();
    expect(store.credited).toHaveLength(1);
    expect(logs.at(-1)!.event).toBe("deposit_unavailable");
  });

  it("游標所在區塊的雜湊變了（重組）：停止，不入帳", async () => {
    chain.deposit(120n);
    const w = make();
    await w.tick();
    chain.overrides.set(150n, "0xdeadbeef");
    chain.deposit(160n);
    chain.finalizedAt = 170n;
    expect(await w.tick()).toBe(0);
    expect(haltedReason()).toContain("區塊 150 的雜湊");
    expect(store.credited).toHaveLength(1);
    // Info: (20261219 - Luphia) 之後每一輪都維持停止
    expect(await w.tick()).toBe(0);
    expect(haltedReason()).not.toBeNull();
  });

  it("換創世：停止；管理者更新起始區塊後從頭開始", async () => {
    chain.deposit(120n);
    await make().tick();

    // Info: (20261219 - Luphia) 鏈換了創世，合約以同一個位址重新部署在區塊 5，並有新的入金
    chain.era = "b";
    chain.events = [];
    chain.head = 20n;
    chain.finalizedAt = 20n;
    chain.deposit(8n, { seq: 1n });
    expect(await make().tick()).toBe(0);
    expect(haltedReason()).toContain("換創世");
    expect(store.credited).toHaveLength(1);

    expect(await make({ startBlock: 5n }).tick()).toBe(1);
    expect(haltedReason()).toBeNull();
    expect(store.credited.map((c) => c.blockNumber)).toEqual([120n, 8n]);
    expect(logs.some((l) => l.event === "cursor_reset")).toBe(true);
  });

  it("序號不連續：停在缺漏之前，游標不前進，前面的事件仍入帳", async () => {
    chain.deposit(101n);
    chain.deposit(102n, { seq: 3n });
    const w = make();
    expect(await w.tick()).toBe(1);
    expect(haltedReason()).toContain("預期 2，讀到 3");
    expect(store.snapshot()!.cursorBlock).toBe("-1");
    expect(await w.tick()).toBe(0);
    expect(store.credited.map((c) => c.seq)).toEqual([1n]);
  });

  it("第一筆事件的序號不是 1：起始區塊設得太晚", async () => {
    chain.deposit(120n, { seq: 4n });
    expect(await make().tick()).toBe(0);
    expect(haltedReason()).toContain("AIHUB_DEPOSIT_START_BLOCK");
    expect(store.credited).toEqual([]);
  });

  it("事件的折算金額與牌價不符：不入帳", async () => {
    chain.deposit(120n, { usdMicro: 999_000_000n });
    expect(await make().tick()).toBe(0);
    expect(haltedReason()).toContain("折算金額");
    expect(store.credited).toEqual([]);
  });

  it("讀不到合約設定：撤掉快照，恢復後重新寫入", async () => {
    const w = make();
    await w.tick();
    expect(store.snapshot()).not.toBeNull();
    chain.failConfig = true;
    await w.tick();
    expect(store.snapshot()).toBeNull();
    chain.failConfig = false;
    await w.tick();
    expect(store.snapshot()).not.toBeNull();
  });
});

describe("設定快照", () => {
  it("包含合約設定與給使用者的連線資訊", async () => {
    chain.deposit(120n);
    await make().tick();
    expect(store.snapshot()).toEqual({
      network: "testnet",
      chainId: 28222,
      rpcUrl: "https://rpc.example",
      explorerUrl: "https://explorer.example",
      contract: CONTRACT.toLowerCase(),
      admin: PAYER,
      treasury: PAYER,
      rateSetter: PAYER,
      usdMicroPerBolt: "100000",
      rateValidUntil: 2_000_000_000,
      minDepositUsdMicro: "100000000",
      paused: false,
      seq: "1",
      cursorBlock: "150",
      halted: null,
    });
  });

  it("牌價快到期、已過期、尚未設定時記錄提醒，每小時最多一次", async () => {
    const w = make();
    const events = () => logs.map((l) => l.event).filter((e) => e.startsWith("rate_"));
    await w.tick();
    expect(events()).toEqual([]);

    chain.cfg.rateValidUntil = BigInt(nowMs / 1000) + 47n * 3600n;
    await w.tick();
    await w.tick();
    expect(events()).toEqual(["rate_expiring"]);

    nowMs += 3600_000;
    chain.cfg.rateValidUntil = BigInt(nowMs / 1000) - 1n;
    await w.tick();
    expect(events()).toEqual(["rate_expiring", "rate_expired"]);

    nowMs += 3600_000;
    chain.cfg.usdMicroPerBolt = 0n;
    chain.cfg.rateValidUntil = 0n;
    await w.tick();
    expect(events()).toEqual(["rate_expiring", "rate_expired", "rate_not_set"]);
  });
});
