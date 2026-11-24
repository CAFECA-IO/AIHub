import { createDb } from "@aihub/db";
import { assertAddress, parseKeypair } from "@aihub/solana";
import { DepositChain } from "./chain";
import { DepositWorker } from "./worker";

const env = process.env;
const POLL_MS = Number(env.DEPOSIT_POLL_MS ?? 20_000);
const CONFIG_REFRESH_MS = 5 * 60_000;

// 入金功能所需的設定都齊全才啟動；缺少時只輸出心跳，讓部署不會因為尚未設定而失敗
const missing = ["DATABASE_URL", "AIHUB_DEPOSIT_PROGRAM", "SOLANA_OPERATOR_KEY"].filter((k) => !env[k]);

let timer: NodeJS.Timeout | undefined;
let stopping = false;
let closeDb: (() => Promise<void>) | undefined;

const idle = (reason: string) => {
  console.warn(`chain-worker idle: ${reason}`);
  timer = setInterval(() => console.log(`chain-worker idle heartbeat ${new Date().toISOString()}`), 5 * 60_000);
};

if (missing.length > 0) {
  idle(`missing ${missing.join(", ")}`);
} else {
  try {
    const cluster = env.SOLANA_CLUSTER ?? "devnet";
    const rpcUrl = env.SOLANA_RPC_URL ?? (cluster === "mainnet-beta" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");
    const operator = parseKeypair(env.SOLANA_OPERATOR_KEY!);
    const chain = new DepositChain(rpcUrl, assertAddress(env.AIHUB_DEPOSIT_PROGRAM!), operator);
    const { db, close } = createDb(env.DATABASE_URL!, { max: 3 });
    closeDb = close;
    const worker = new DepositWorker(db, chain, cluster);
    console.log(JSON.stringify({ event: "chain_worker_started", cluster, program: chain.program, operator: operator.address, pollMs: POLL_MS }));

    let lastRefresh = 0;
    const loop = async () => {
      if (stopping) return;
      if (Date.now() - lastRefresh > CONFIG_REFRESH_MS) {
        try {
          await worker.refreshConfig();
          lastRefresh = Date.now();
        } catch (e) {
          console.error(JSON.stringify({ event: "config_refresh_failed", error: String(e) }));
          await worker.markUnavailable().catch(() => {});
        }
      }
      // 設定讀不到時這一輪不做任何鏈上操作，下一輪再試
      if (lastRefresh > 0) await worker.tick();
      if (!stopping) timer = setTimeout(loop, POLL_MS);
    };
    void loop();
  } catch (e) {
    // 設定值格式錯誤（例如金鑰或程式 ID）時不要反覆重啟，留在待命狀態並把原因寫進日誌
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
