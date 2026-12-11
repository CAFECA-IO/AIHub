import { serve } from "@hono/node-server";
import { beginRequest, createDb, findActiveApiKey, finishRequest, getBilling, getSpendableMicro, reconcileOrphanRequests, runBillingCycle, runMigrations, touchApiKey } from "@aihub/db";
import { createApp } from "./app";
import { UPSTREAM_TIMEOUT_MS } from "./chat";

const port = Number(process.env.PORT ?? 8080);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

if (process.env.RUN_MIGRATIONS === "1") {
  await runMigrations(databaseUrl, process.env.MIGRATIONS_DIR ?? "./migrations");
  console.log("migrations applied");
}

const { db, ping, close } = createDb(databaseUrl);
const app = createApp({
  pingDb: ping,
  enableDebugSse: process.env.ENABLE_DEBUG_SSE === "1",
  findApiKey: (hash) => findActiveApiKey(db, hash),
  onApiKeyUsed: (key) => void touchApiKey(db, key.id).catch((e) => console.error("touchApiKey failed", e)),
  getSpendableMicro: (account) => getSpendableMicro(db, account),
  getBilling: (account) => getBilling(db, account),
  chat: {
    anthropic: { apiKey: process.env.ANTHROPIC_API_KEY || undefined, baseUrl: process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com" },
    fetch,
    begin: (r) => beginRequest(db, r),
    finish: (f) => finishRequest(db, f),
    // 每個請求一行 JSON；只有計量資料，不含請求與回應內容
    log: (entry) => console.log(JSON.stringify({ event: "chat_completion", ...entry })),
  },
});
if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set: /v1/chat/completions will return 503");

// 回收孤兒請求：時限比單次上游呼叫的時限多 10 分鐘，確保不會回收到仍在進行的請求
const ORPHAN_MINUTES = UPSTREAM_TIMEOUT_MS / 60_000 + 10;
const reconcile = () =>
  reconcileOrphanRequests(db, ORPHAN_MINUTES)
    .then((n) => n > 0 && console.warn(`reconciled ${n} orphan request(s)`))
    .catch((e) => console.error("reconcile failed", e));
void reconcile();
const reconcileTimer = setInterval(reconcile, 5 * 60_000);
reconcileTimer.unref();

// 計費週期：替到期的週期出帳、處理逾期帳單。可重複執行，多個程序同時執行也安全。
const billing = () =>
  runBillingCycle(db)
    .then((r) => (r.invoiced || r.rolled || r.seized) && console.log(JSON.stringify({ event: "billing_cycle", ...r })))
    .catch((e) => console.error("billing cycle failed", e));
void billing();
const billingTimer = setInterval(billing, 60_000);
billingTimer.unref();
const server = serve({ fetch: app.fetch, port }, (info) => console.log(`gateway listening on :${info.port}`));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => void close().finally(() => process.exit(0)));
  });
}
