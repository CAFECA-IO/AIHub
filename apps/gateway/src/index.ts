import { serve } from "@hono/node-server";
import { createDb, findActiveApiKey, getBalanceMicro, runMigrations, touchApiKey } from "@aihub/db";
import { createApp } from "./app";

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
  getBalanceMicro: (account) => getBalanceMicro(db, account),
});
const server = serve({ fetch: app.fetch, port }, (info) => console.log(`gateway listening on :${info.port}`));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close(() => void close().finally(() => process.exit(0)));
  });
}
