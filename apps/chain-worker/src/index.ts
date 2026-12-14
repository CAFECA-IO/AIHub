import { DEPOSIT_SNAPSHOT_KEY, RpcDepositSource } from "@aihub/borgchain";
import { createDb, creditDeposit, deleteChainState, getChainState, setChainState } from "@aihub/db";
import { DepositWorker, type DepositStore } from "./worker";

const env = process.env;
const POLL_MS = Number(env.DEPOSIT_POLL_MS ?? 20_000);

// 入金功能所需的設定都齊全才啟動；缺少時只輸出心跳，讓部署不會因為尚未設定而失敗
const missing = ["DATABASE_URL", "AIHUB_DEPOSIT_CONTRACT", "AIHUB_DEPOSIT_START_BLOCK"].filter((k) => !env[k]);

let timer: NodeJS.Timeout | undefined;
let stopping = false;
let closeDb: (() => Promise<void>) | undefined;

const idle = (reason: string) => {
  console.warn(`chain-worker idle: ${reason}`);
  timer = setInterval(() => console.log(`chain-worker idle heartbeat ${new Date().toISOString()}`), 5 * 60_000);
};

if (missing.length > 0) {
  idle(`missing ${missing.join(", ")}`);
  // 入金功能被關掉時撤掉先前的快照，主控台不再顯示沒有人在處理的入金資訊
  if (env.DATABASE_URL) {
    const { db, close } = createDb(env.DATABASE_URL, { max: 1 });
    closeDb = close;
    void deleteChainState(db, DEPOSIT_SNAPSHOT_KEY).catch((e) => console.error(`chain-worker: ${String(e)}`));
  }
} else {
  try {
    const network = env.BORGCHAIN_NETWORK ?? "testnet";
    const rpcUrl = env.BORGCHAIN_RPC_URL ?? "https://borg-rpc.caloud.tw";
    const chainId = Number(env.BORGCHAIN_CHAIN_ID ?? 28222);
    if (!Number.isInteger(chainId) || chainId <= 0) throw new Error("BORGCHAIN_CHAIN_ID 必須是正整數");
    if (!/^\d+$/.test(env.AIHUB_DEPOSIT_START_BLOCK!)) throw new Error("AIHUB_DEPOSIT_START_BLOCK 必須是區塊高度（非負整數）");
    const source = new RpcDepositSource(rpcUrl, env.AIHUB_DEPOSIT_CONTRACT!);
    const { db, close } = createDb(env.DATABASE_URL!, { max: 3 });
    closeDb = close;
    const store: DepositStore = {
      getState: (k) => getChainState(db, k),
      setState: (k, v) => setChainState(db, k, v),
      deleteState: (k) => deleteChainState(db, k),
      credit: (d) => creditDeposit(db, d),
    };
    const worker = new DepositWorker(source, store, {
      chainId,
      startBlock: BigInt(env.AIHUB_DEPOSIT_START_BLOCK!),
      network,
      publicRpcUrl: env.BORGCHAIN_PUBLIC_RPC_URL ?? rpcUrl,
      explorerUrl: env.BORGCHAIN_EXPLORER_URL ?? (network === "testnet" ? "https://borg-explorer.caloud.tw" : null),
    });
    console.log(JSON.stringify({ event: "chain_worker_started", network, chainId, contract: source.contract, startBlock: env.AIHUB_DEPOSIT_START_BLOCK, pollMs: POLL_MS }));

    const loop = async () => {
      if (stopping) return;
      try {
        await worker.tick();
      } catch (e) {
        console.error(JSON.stringify({ event: "tick_failed", error: String(e) }));
      }
      if (!stopping) timer = setTimeout(loop, POLL_MS);
    };
    void loop();
  } catch (e) {
    // 設定值格式錯誤（例如合約位址）時不要反覆重啟，留在待命狀態並把原因寫進日誌
    idle(`invalid configuration: ${e instanceof Error ? e.message : String(e)}`);
  }
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    stopping = true;
    clearTimeout(timer);
    clearInterval(timer);
    void (closeDb?.() ?? Promise.resolve()).finally(() => process.exit(0));
  });
}
