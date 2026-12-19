import { DEPOSIT_CONTRACT_SETTING, DEPOSIT_SNAPSHOT_KEY, RpcDepositSource, borgchainConfig, parseDeployedContract } from "@aihub/borgchain";
import { createDb, creditDeposit, deleteChainState, getChainState, getSetting, setChainState } from "@aihub/db";
import { DepositWorker, type DepositStore } from "./worker";

const env = process.env;
const POLL_MS = Number(env.DEPOSIT_POLL_MS ?? 20_000);

if (!env.DATABASE_URL) {
  // Info: (20261219 - Luphia) 沒有資料庫就沒有事可做；只輸出心跳，讓部署不會因為尚未設定而失敗
  console.warn("chain-worker idle: missing DATABASE_URL");
  setInterval(() => console.log(`chain-worker idle heartbeat ${new Date().toISOString()}`), 5 * 60_000);
} else {
  const { db, close } = createDb(env.DATABASE_URL, { max: 3 });
  const store: DepositStore = {
    getState: (k) => getChainState(db, k),
    setState: (k, v) => setChainState(db, k, v),
    deleteState: (k) => deleteChainState(db, k),
    credit: (d) => creditDeposit(db, d),
  };

  /**
   * Info: (20261219 - Luphia) 要讀哪個入金合約：環境變數 AIHUB_DEPOSIT_CONTRACT 與 AIHUB_DEPOSIT_START_BLOCK 都設定時以它們為準；
   * 否則用後臺部署後存在 settings 的合約。每一輪都重新讀，後臺部署或換合約後不必重啟。
   */
  const resolve = async (chainId: number): Promise<{ address: string; startBlock: bigint } | { idle: string }> => {
    if (env.AIHUB_DEPOSIT_CONTRACT || env.AIHUB_DEPOSIT_START_BLOCK) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(env.AIHUB_DEPOSIT_CONTRACT ?? "")) return { idle: "AIHUB_DEPOSIT_CONTRACT 不是有效的位址" };
      if (!/^\d+$/.test(env.AIHUB_DEPOSIT_START_BLOCK ?? "")) return { idle: "AIHUB_DEPOSIT_START_BLOCK 必須是區塊高度（非負整數）" };
      return { address: env.AIHUB_DEPOSIT_CONTRACT!, startBlock: BigInt(env.AIHUB_DEPOSIT_START_BLOCK!) };
    }
    const d = parseDeployedContract(await getSetting(db, DEPOSIT_CONTRACT_SETTING));
    if (!d) return { idle: "尚未部署入金合約（在後臺的「入金與帳本」部署）" };
    if (d.chainId !== chainId) return { idle: `後臺部署的合約在 chain id ${d.chainId}，目前設定的是 ${chainId}` };
    return { address: d.address, startBlock: BigInt(d.startBlock) };
  };

  let timer: NodeJS.Timeout | undefined;
  let stopping = false;
  let current: { key: string; worker: DepositWorker } | null = null;
  let lastIdle = "";

  const tick = async () => {
    const cfg = borgchainConfig(env);
    const target = await resolve(cfg.chainId);
    if ("idle" in target) {
      if (target.idle !== lastIdle) console.warn(JSON.stringify({ event: "chain_worker_idle", reason: target.idle }));
      lastIdle = target.idle;
      current = null;
      // Info: (20261219 - Luphia) 沒有人在處理入金時撤掉快照，主控台不再顯示過時的入金資訊
      await deleteChainState(db, DEPOSIT_SNAPSHOT_KEY);
      return;
    }
    lastIdle = "";
    const key = `${cfg.rpcUrl}|${cfg.chainId}|${target.address.toLowerCase()}|${target.startBlock}`;
    if (current?.key !== key) {
      const source = new RpcDepositSource(cfg.rpcUrl, target.address);
      current = {
        key,
        worker: new DepositWorker(source, store, { chainId: cfg.chainId, startBlock: target.startBlock, network: cfg.network, publicRpcUrl: cfg.publicRpcUrl, explorerUrl: cfg.explorerUrl }),
      };
      console.log(JSON.stringify({ event: "chain_worker_started", network: cfg.network, chainId: cfg.chainId, contract: source.contract, startBlock: target.startBlock.toString(), pollMs: POLL_MS }));
    }
    await current.worker.tick();
  };

  const loop = async () => {
    if (stopping) return;
    try {
      await tick();
    } catch (e) {
      // Info: (20261219 - Luphia) 設定格式錯誤、資料庫暫時連不上等：記錄後下一輪再試
      console.error(JSON.stringify({ event: "tick_failed", error: String(e) }));
    }
    if (!stopping) timer = setTimeout(loop, POLL_MS);
  };
  void loop();

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      stopping = true;
      clearTimeout(timer);
      void close().finally(() => process.exit(0));
    });
  }
}
