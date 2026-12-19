import { depositFeeMicro } from "@aihub/billing";
import { DEPOSIT_SNAPSHOT_KEY, type DepositContractConfig, type DepositSnapshot, type DepositSource, caip2, usdMicroForWei } from "@aihub/borgchain";
import type { NewDeposit } from "@aihub/db";

/** Info: (20261219 - Luphia) chain-worker 需要的資料庫操作；測試時以記憶體內的實作取代 */
export interface DepositStore {
  getState(key: string): Promise<string | null>;
  setState(key: string, value: string): Promise<void>;
  deleteState(key: string): Promise<void>;
  /** Info: (20261219 - Luphia) 入帳一筆事件；已入帳過則回傳 false */
  credit(d: NewDeposit): Promise<boolean>;
}

export interface WorkerOptions {
  /** Info: (20261219 - Luphia) 預期的 chain id；RPC 回報的不同時不入帳 */
  chainId: number;
  /** Info: (20261219 - Luphia) 入金合約部署所在的區塊；從這裡開始讀事件 */
  startBlock: bigint;
  /** Info: (20261219 - Luphia) mainnet 以外的值會在主控台標示為測試環境 */
  network: string;
  /** Info: (20261219 - Luphia) 顯示給使用者與代理的公開 RPC */
  publicRpcUrl: string;
  explorerUrl: string | null;
  /** Info: (20261219 - Luphia) 一次 eth_getLogs 涵蓋的區塊數（BorgChain 的公開 RPC 上限是 10,000） */
  chunkBlocks?: bigint;
  /** Info: (20261219 - Luphia) 一輪最多處理幾段，避免落後很多時一輪跑太久 */
  maxChunksPerTick?: number;
  /** Info: (20261219 - Luphia) 牌價剩下不到這麼多秒就記錄提醒 */
  rateWarnSeconds?: bigint;
  now?: () => number;
  log?: (event: string, data?: Record<string, unknown>) => void;
}

/** Info: (20261219 - Luphia) 讀取進度：已處理到哪個區塊、該區塊的雜湊，以及最後一筆入金的序號 */
interface Cursor {
  /** Info: (20261219 - Luphia) 設定的起始區塊；改了代表管理者重新指定，進度重來 */
  startBlock: string;
  /** Info: (20261219 - Luphia) 創世區塊的雜湊；變了代表鏈換了創世 */
  genesis: string;
  /** Info: (20261219 - Luphia) 已處理到的區塊高度；-1 表示還沒處理任何區塊 */
  block: string;
  hash: string | null;
  seq: string;
}

/** Info: (20261219 - Luphia) 入帳必須停止的情況：鏈與預期不符，繼續處理可能記錯帳。原因會顯示在後臺。 */
export class Halt extends Error {}

const defaultLog = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

/**
 * Info: (20261219 - Luphia) 讀取入金合約的 `Deposited` 事件並入帳。只讀鏈、不送交易、不持有金鑰。
 *
 * - 只處理已定案的區塊，依區塊高度分段讀取。
 * - 每段處理完才前進游標；入帳以（鏈, 合約, 交易雜湊, log 位置）去重，中途中斷後重跑不會重複。
 * - 每輪先確認鏈沒有變：chain id、創世區塊、游標所在區塊的雜湊；事件的序號必須連續。
 *   任何一項不符就停止入帳（Halt），不自動處理。
 */
export class DepositWorker {
  private readonly chunk: bigint;
  private readonly maxChunks: number;
  private readonly warnSeconds: bigint;
  private readonly now: () => number;
  private readonly log: (event: string, data?: Record<string, unknown>) => void;
  private readonly cursorKey: string;
  private lastRateWarn = 0;
  /** Info: (20261219 - Luphia) 這一輪到目前為止新入帳的筆數；中途停止時已入帳的仍要算進去 */
  private credited = 0;

  constructor(
    private readonly source: DepositSource,
    private readonly store: DepositStore,
    private readonly opts: WorkerOptions,
  ) {
    this.chunk = opts.chunkBlocks ?? 2000n;
    this.maxChunks = opts.maxChunksPerTick ?? 50;
    this.warnSeconds = opts.rateWarnSeconds ?? 48n * 3600n;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? defaultLog;
    this.cursorKey = `bolt_deposit_cursor:${opts.chainId}:${source.contract.toLowerCase()}`;
  }

  /** Info: (20261219 - Luphia) 跑一輪：更新設定快照、入帳已定案的事件。回傳新入帳的筆數。失敗只記錄，下一輪再試。 */
  async tick(): Promise<number> {
    let cfg: DepositContractConfig;
    try {
      const chainId = await this.source.chainId();
      if (chainId !== this.opts.chainId) throw new Halt(`RPC 回報的 chain id 是 ${chainId}，設定的是 ${this.opts.chainId}`);
      cfg = await this.source.config();
    } catch (e) {
      // Info: (20261219 - Luphia) 讀不到合約（RPC 連不上、位址上沒有合約、連到別條鏈）：撤掉快照，主控台顯示「儲值功能尚未開放」
      this.log("deposit_unavailable", { error: String(e) });
      await this.store.deleteState(DEPOSIT_SNAPSHOT_KEY).catch(() => {});
      return 0;
    }

    this.credited = 0;
    let halted: string | null = null;
    let cursorBlock = "-1";
    try {
      cursorBlock = await this.creditFinalized();
    } catch (e) {
      if (e instanceof Halt) {
        halted = e.message;
        this.log("deposit_halted", { reason: e.message });
      } else {
        this.log("deposit_scan_failed", { error: String(e) });
      }
      cursorBlock = (await this.readCursor().catch(() => null))?.block ?? "-1";
    }

    this.warnRate(cfg);
    const snapshot: DepositSnapshot = {
      network: this.opts.network,
      chainId: this.opts.chainId,
      rpcUrl: this.opts.publicRpcUrl,
      explorerUrl: this.opts.explorerUrl,
      contract: this.source.contract.toLowerCase() as DepositSnapshot["contract"],
      admin: cfg.admin,
      treasury: cfg.treasury,
      rateSetter: cfg.rateSetter,
      usdMicroPerBolt: cfg.usdMicroPerBolt.toString(),
      rateValidUntil: Number(cfg.rateValidUntil),
      minDepositUsdMicro: cfg.minDepositUsdMicro.toString(),
      paused: cfg.paused,
      seq: cfg.seq.toString(),
      cursorBlock,
      halted,
    };
    await this.store.setState(DEPOSIT_SNAPSHOT_KEY, JSON.stringify(snapshot));
    return this.credited;
  }

  private async readCursor(): Promise<Cursor | null> {
    const raw = await this.store.getState(this.cursorKey);
    return raw ? (JSON.parse(raw) as Cursor) : null;
  }

  private warnRate(cfg: DepositContractConfig): void {
    const nowSec = BigInt(Math.floor(this.now() / 1000));
    const left = cfg.rateValidUntil - nowSec;
    if (left > this.warnSeconds) return;
    // Info: (20261219 - Luphia) 每小時最多記一次
    if (this.now() - this.lastRateWarn < 3600_000) return;
    this.lastRateWarn = this.now();
    if (cfg.usdMicroPerBolt === 0n) this.log("rate_not_set", {});
    else if (left < 0n) this.log("rate_expired", { validUntil: cfg.rateValidUntil });
    else this.log("rate_expiring", { validUntil: cfg.rateValidUntil, secondsLeft: left });
  }

  /** Info: (20261219 - Luphia) 回傳處理到的區塊高度 */
  private async creditFinalized(): Promise<string> {
    const { startBlock } = this.opts;
    const genesis = await this.source.blockHash(0n);
    if (genesis === null) throw new Error("讀不到創世區塊");

    let cursor = await this.readCursor();
    if (cursor && cursor.startBlock !== startBlock.toString()) {
      this.log("cursor_reset", { from: cursor.startBlock, to: startBlock });
      cursor = null;
    }
    if (cursor && cursor.genesis !== genesis) {
      throw new Halt("鏈已換創世（創世區塊的雜湊改變）。重新部署入金合約後，更新 AIHUB_DEPOSIT_CONTRACT 與 AIHUB_DEPOSIT_START_BLOCK");
    }

    const head = await this.source.finalized();
    if (!cursor) {
      if (startBlock > head.number) return "-1";
      const before = startBlock - 1n;
      const hash = before >= 0n ? await this.source.blockHash(before) : null;
      if (before >= 0n && hash === null) throw new Error(`讀不到區塊 ${before}`);
      cursor = { startBlock: startBlock.toString(), genesis, block: before.toString(), hash, seq: "0" };
    } else if (cursor.hash !== null) {
      const actual = await this.source.blockHash(BigInt(cursor.block));
      if (actual !== cursor.hash) throw new Halt(`區塊 ${cursor.block} 的雜湊與先前處理時不同（鏈被重組或換了創世）`);
    }

    let from = BigInt(cursor.block) + 1n;
    let seq = BigInt(cursor.seq);
    for (let i = 0; i < this.maxChunks && from <= head.number; i++) {
      const to = from + this.chunk - 1n < head.number ? from + this.chunk - 1n : head.number;
      for (const ev of await this.source.deposits(from, to)) {
        if (ev.seq !== seq + 1n) {
          throw new Halt(
            seq === 0n
              ? `起始區塊之後的第一筆入金序號是 ${ev.seq}，不是 1：AIHUB_DEPOSIT_START_BLOCK 晚於合約部署的區塊，之前的入金沒有被讀到`
              : `入金序號不連續：預期 ${seq + 1n}，讀到 ${ev.seq}（交易 ${ev.txHash}）`,
          );
        }
        if (ev.usdMicro !== usdMicroForWei(ev.amountWei, ev.rate)) throw new Halt(`事件的折算金額與牌價不符（交易 ${ev.txHash}）`);
        const fee = depositFeeMicro(ev.usdMicro);
        const isNew = await this.store.credit({
          account: ev.account,
          chain: caip2(this.opts.chainId),
          contract: this.source.contract.toLowerCase(),
          symbol: "BOLT",
          amountRaw: ev.amountWei,
          rateMicro: ev.rate,
          payer: ev.payer,
          seq: ev.seq,
          grossMicro: ev.usdMicro,
          feeMicro: fee,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
          blockNumber: ev.blockNumber,
        });
        if (isNew) {
          this.credited += 1;
          this.log("deposit_credited", { account: ev.account, amountWei: ev.amountWei, rate: ev.rate, gross: ev.usdMicro, fee, seq: ev.seq, tx: ev.txHash });
        }
        seq = ev.seq;
      }
      const hash = to === head.number ? head.hash : await this.source.blockHash(to);
      if (hash === null) throw new Error(`讀不到區塊 ${to}`);
      cursor = { ...cursor, block: to.toString(), hash, seq: seq.toString() };
      await this.store.setState(this.cursorKey, JSON.stringify(cursor));
      from = to + 1n;
    }
    return cursor.block;
  }
}
