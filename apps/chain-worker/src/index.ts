// M0 空殼：只輸出心跳，確認映像與部署流程可用。
// M3 會在這裡加入 Solana 入金監聽、送出 sweep、依 Deposited 事件入帳。
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS ?? 30_000);

console.log("chain-worker started (placeholder)");
const timer = setInterval(() => console.log(`chain-worker heartbeat ${new Date().toISOString()}`), HEARTBEAT_MS);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    console.log("chain-worker stopped");
    process.exit(0);
  });
}
