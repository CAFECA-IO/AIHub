import { serve } from "@hono/node-server";
import { randomUUID } from "node:crypto";
import { gatewayInternalToken, decryptSecret, knowledgeKey, parseSecretKey, sealJson, signInNonceKey } from "@aihub/auth";
import { DEFAULT_DEPOSIT_POLICY } from "@aihub/billing";
import { DEPOSIT_SNAPSHOT_KEY, RpcDepositSource, borgchainConfig, parseSnapshot } from "@aihub/borgchain";
import { locutusSupply } from "@aihub/providers";
import {
  getProvider,
  listLocutusNodes,
  findEnabledLocutusNode,
  insertLocutusReceipt,
  touchLocutusNode,
  beginRequest,
  createDb,
  expireCouponGrants,
  insertKnowledge,
  runPlanJobs,
  lookupGatewayKey,
  recordInternalRejection,
  finishRequest,
  getBalanceMicro,
  internalMonthSpentMicro,
  loadCatalog, loadHealth, claimProbe, observeHealth,
  markModelUnavailable,
  applyUpstreamSync,
  setProviderSync,
  saveProbe,
  reconcileOrphanRequests,
  runMigrations,
  touchApiKey,
  createAgentApiKey,
  findDepositsByTx,
  getChainState,
  listRecentDeposits,
  revokeApiKey,
} from "@aihub/db";
import { createApp } from "./app";
import { createCatalog } from "./catalog";
import { createCatalogSync } from "./catalog-sync";
import { UPSTREAM_TIMEOUT_MS } from "./chat";
import { HubError, LocutusHub } from "./locutus/hub";
import { LINK_PATH, attachLocutusLink } from "./locutus/ws";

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

// Info: (20261219 - Luphia) 上游金鑰：後臺設定的存在資料庫（以 AIHUB_SECRET_KEY 加密）；Anthropic 另可沿用環境變數 ANTHROPIC_API_KEY
const catalog = createCatalog({
  load: async () => ({ ...await loadCatalog(db), health: await loadHealth(db) }),
  observe: (p, m, result) => observeHealth(db, p, m, result),
  claim: (p, m, target, revision, checkedAt) => claimProbe(db, p, m, target, revision, checkedAt),
  markUnavailable: (m, p) => markModelUnavailable(db, m, p),
  live: currentSupply,
  decrypt: (cipher, providerId) => decryptSecret(cipher, parseSecretKey(process.env.AIHUB_SECRET_KEY), providerId),
  env: { anthropic: { apiKey: process.env.ANTHROPIC_API_KEY || undefined, baseUrl: process.env.ANTHROPIC_BASE_URL || undefined } },
});

// Info: (20261219 - Luphia) 代理以自己的金鑰開帳號：登入訊息綁定對外網址；nonce 以主金鑰導出的金鑰簽出
const publicOrigin = new URL(process.env.AIHUB_PUBLIC_ORIGIN || "https://aihub.caloud.tw");
const borgchain = borgchainConfig(process.env);
let nonceKey: Buffer | null = null;
try {
  nonceKey = signInNonceKey(process.env.AIHUB_SECRET_KEY);
} catch {
  console.warn("AIHUB_SECRET_KEY is not usable: agent sign-in (/v1/auth/*) is disabled");
}
// Info: (20261219 - Luphia) 交易收據只在查詢入金狀態時讀；依合約位址重用同一個用戶端
let receiptSource: RpcDepositSource | null = null;
const depositSource = (contract: string) => {
  if (receiptSource?.contract.toLowerCase() !== contract.toLowerCase()) receiptSource = new RpcDepositSource(borgchain.rpcUrl, contract);
  return receiptSource;
};

// Info: (20261219 - Luphia) Locutus 集線器：節點（Borg 的 locutusd）以 WebSocket 連到 /locutus/link，只接受後臺登錄的地址。
// Info: (20261219 - Luphia) 這個路徑不經 web 轉發，只有同一個專案內的服務連得到。節點只簽給它設定的集線器名稱，
// Info: (20261219 - Luphia) 所以 LOCUTUS_HUB_NAME 要和節點的 [platform] hub 一致（預設是對外網址的主機名稱）。
const locutusHub = new LocutusHub({
  name: process.env.LOCUTUS_HUB_NAME || publicOrigin.hostname,
  findNode: async (address) => {
    const node = await findEnabledLocutusNode(db, address);
    return node ? { name: node.name } : null;
  },
  canDispatch: async (address, model, revision) => {
    const entry = (await currentSupply(true)).find((m) => m.id === model && m.revision === revision);
    return entry?.allowed.includes(address) ?? false;
  },
  onLinked: (address, agent) => touchLocutusNode(db, address, agent),
  saveReceipt: (r) => insertLocutusReceipt(db, r),
  // Info: (20261219 - Luphia) 只有節點與計量資料，不含請求與回應內容
  log: (e) => console.log(JSON.stringify(e)),
});
async function currentSupply(includingFull = false) {
  const [provider, nodes] = await Promise.all([getProvider(db, "locutus"), listLocutusNodes(db)]);
  const allowed = new Set(nodes.filter((n) => n.enabled).map((n) => n.address));
  return locutusSupply(
    // Info: (20270102 - Luphia) 僅模型清單需要過濾滿載。分詞不佔槽位，派送與出隊在集線器檢查剩餘容量。
    locutusHub.status().filter((n) => allowed.has(n.address)).map((n) => includingFull ? { ...n, accepting: true } : n),
    Boolean(provider?.enabled),
  );
}
// Info: (20270102 - Luphia) 模型目錄以上游清單為準：定期同步、實測已定報價的模型能力
const upstreamEnv = { anthropic: { apiKey: process.env.ANTHROPIC_API_KEY || undefined, baseUrl: process.env.ANTHROPIC_BASE_URL || undefined } };
const catalogSync = createCatalogSync({
  load: () => loadCatalog(db),
  decrypt: (cipher, providerId) => decryptSecret(cipher, parseSecretKey(process.env.AIHUB_SECRET_KEY), providerId),
  env: upstreamEnv,
  apply: (providerId, list) => applyUpstreamSync(db, providerId, list),
  recordSync: (providerId, ok, message, source) => setProviderSync(db, providerId, ok, message, source),
  saveProbe: (m, probe, spec) => saveProbe(db, m, probe, spec),
  markUnavailable: async (m, p) => markModelUnavailable(db, m, p),
});

let internalToken: string | null = null;
try {
  internalToken = gatewayInternalToken(process.env.AIHUB_SECRET_KEY);
} catch {
  // Info: (20261219 - Luphia) 主金鑰不可用：後臺的 Locutus 節點頁讀不到連線狀態（下面另有警告）
}

const app = createApp({
  catalogAdmin: { token: internalToken, sync: (providerId) => catalogSync.sync(providerId), probe: (modelId) => catalogSync.probe(modelId) },
  locutusAdmin: { token: internalToken, status: () => locutusHub.status(), events: () => locutusHub.recentEvents(), disconnect: (address) => locutusHub.disconnect(address, "disabled by the platform") },
  pingDb: ping,
  enableDebugSse: process.env.ENABLE_DEBUG_SSE === "1",
  findApiKey: (hash) => lookupGatewayKey(db, hash),
  recordRejection: (keyId, requestId, status) => recordInternalRejection(db, keyId, requestId, status),
  onApiKeyUsed: (key) => void touchApiKey(db, key.id, Boolean(key.internal)).catch((e) => console.error("touchApiKey failed", e)),
  // Info: (20261219 - Luphia) 內部金鑰：本月剩餘預算（不限時為 null）；使用者金鑰：帳號餘額
  getBalanceMicro: async (key) => {
    if (!key.internal) return getBalanceMicro(db, key.account);
    if (key.internal.budgetMicro === null) return null;
    const left = key.internal.budgetMicro - (await internalMonthSpentMicro(db, key.id));
    return left > 0n ? left : 0n;
  },
  agents: nonceKey
    ? {
        signIn: { domain: publicOrigin.host, uri: publicOrigin.origin, chainId: borgchain.chainId },
        nonceKey,
        createKey: (k) => createAgentApiKey(db, k),
        revokeKey: (id, account) => revokeApiKey(db, id, account),
      }
    : undefined,
  deposit: {
    snapshot: async () => parseSnapshot(await getChainState(db, DEPOSIT_SNAPSHOT_KEY)),
    feeBps: DEFAULT_DEPOSIT_POLICY.feeBps,
    list: (account, limit) => listRecentDeposits(db, account, limit),
    byTx: (account, tx) => findDepositsByTx(db, account, tx),
    txEvents: (contract, tx) => depositSource(contract).depositsInTransaction(tx),
  },
  chat: {
    catalog,
    // Info: (20261219 - Luphia) 知識經驗：內容 gzip 後以 AES-256-GCM 加密（金鑰由主金鑰導出），單筆超過 8 MB 不保存
    saveKnowledge: async (e) => {
      const id = randomUUID();
      const key = knowledgeKey(process.env.AIHUB_SECRET_KEY);
      const payload = sealJson(e.record, key, id);
      if (payload.length > 8 * 1024 * 1024) {
        console.warn("knowledge item too large, skipped", e.requestId, payload.length);
        return;
      }
      await insertKnowledge(db, {
        id,
        ...(e.key.internal ? { internalKeyId: e.key.id } : { account: e.key.account, apiKeyId: e.key.id }),
        requestId: e.requestId,
        modelId: e.modelId,
        format: e.format,
        promptTokens: e.promptTokens,
        completionTokens: e.completionTokens,
        preview: sealJson(e.preview, key, `${id}:preview`),
        payload,
        bytes: payload.length,
      });
    },
    fetch,
    locutusTokenize: async (r) => {
      const match = (await currentSupply(true)).find((m) => m.id === r.model && m.revision === r.revision);
      if (!match?.allowed.length) throw new HubError(503, "Locutus model availability changed", "no_node");
      return locutusHub.tokenize(r, match.allowed);
    },
    locutus: async (r) => {
      const match = (await currentSupply(true)).find((m) => m.id === r.model && m.revision === r.revision);
      if (!match?.allowed.length) throw new HubError(503, "Locutus model availability changed", "no_node");
      return locutusHub.dispatch(r, match.allowed);
    },
    begin: (r) => beginRequest(db, r),
    finish: (f) => finishRequest(db, f),
    // Info: (20261219 - Luphia) 每個請求一行 JSON；只有計量資料，不含請求與回應內容
    log: (entry) => console.log(JSON.stringify({ event: "chat_completion", ...entry })),
  },
});
void catalog
  .list()
  .then((m) => console.log(m.length > 0 ? `catalog: ${m.length} model(s) available` : "catalog: no model is available; set upstream keys in the admin console (or ANTHROPIC_API_KEY)"))
  .catch(() => {});
try {
  parseSecretKey(process.env.AIHUB_SECRET_KEY);
} catch (e) {
  console.warn(`AIHUB_SECRET_KEY is not usable (${(e as Error).message}): upstream keys saved in the admin console cannot be used`);
}

// Info: (20261219 - Luphia) 回收孤兒請求：時限比單次上游呼叫的時限多 10 分鐘，確保不會回收到仍在進行的請求
const ORPHAN_MINUTES = UPSTREAM_TIMEOUT_MS / 60_000 + 10;
const reconcile = () =>
  reconcileOrphanRequests(db, ORPHAN_MINUTES)
    .then((n) => n > 0 && console.warn(`reconciled ${n} orphan request(s)`))
    .catch((e) => console.error("reconcile failed", e));
// Info: (20261219 - Luphia) 優惠點數到期處理：把到期未用完的點數寫成失效分錄（到期後就已不能使用，這裡只是補上帳本）
const expire = () =>
  expireCouponGrants(db)
    .then((n) => n > 0 && console.log(`expired ${n} coupon grant(s)`))
    .catch((e) => console.error("coupon expiry failed", e));
// Info: (20261219 - Luphia) 月費方案：到期續扣、失效標記、失效滿一年的知識經驗刪除
const plans = () =>
  runPlanJobs(db)
    .then((r) => (r.renewed || r.pastDue || r.lapsed || r.purged) && console.log(JSON.stringify({ event: "plan_jobs", ...r })))
    .catch((e) => console.error("plan jobs failed", e));
let scanning = false;
const scan = async () => {
  if (scanning || process.env.AIHUB_HEALTH_PROBES === "off") return;
  scanning = true;
  try {
    await catalog.scan();
  } catch {
    console.error("catalog health scan failed");
  } finally {
    scanning = false;
  }
};
// Info: (20270102 - Luphia) 每 6 小時同步一次上游模型清單；啟動 30 秒後先跑一次。AIHUB_CATALOG_SYNC=off 可關閉。
const syncCatalog = () => {
  if (process.env.AIHUB_CATALOG_SYNC === "off") return;
  void catalogSync.sync()
    .then((results) => console.log(JSON.stringify({ event: "catalog_sync", results: results.map(({ provider, ok, message, probed }) => ({ provider, ok, message, probed })) })))
    .catch((e) => console.error("catalog sync failed", e instanceof Error ? e.message : e));
};
const syncTimer = setInterval(syncCatalog, 6 * 3600_000);
syncTimer.unref();
setTimeout(syncCatalog, 30_000).unref();
const healthTimer = setInterval(scan, 60_000);
healthTimer.unref();
void scan();
void reconcile();
void expire();
void plans();
const planTimer = setInterval(plans, 5 * 60_000);
planTimer.unref();
const expireTimer = setInterval(expire, 5 * 60_000);
expireTimer.unref();
const reconcileTimer = setInterval(reconcile, 5 * 60_000);
reconcileTimer.unref();
const server = serve({ fetch: app.fetch, port }, (info) => console.log(`gateway listening on :${info.port}`));

const closeLocutusLink = attachLocutusLink(server as import("node:http").Server, locutusHub);
console.log(`locutus hub "${process.env.LOCUTUS_HUB_NAME || publicOrigin.hostname}" on ${LINK_PATH}`);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    clearInterval(healthTimer);
    clearInterval(syncTimer);
    closeLocutusLink();
    server.close(() => void close().finally(() => process.exit(0)));
  });
}
