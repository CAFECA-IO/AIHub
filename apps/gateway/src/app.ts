import { hashApiKey } from "@aihub/auth";
import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { streamSSE } from "hono/streaming";
import { type AgentDeps, type DepositDeps, registerAgentRoutes, registerDepositRoutes } from "./accounts";
import { createChatHandler, listModels, type ChatDeps } from "./chat";
import { anthropicError, createCountTokensHandler, createMessagesHandler } from "./messages";

export interface ApiKeyInfo {
  id: string;
  account: string;
  name: string;
  keyPrefix: string;
  limitMicro: bigint | null;
  /** Info: (20261219 - Luphia) 內部服務金鑰才有：每月預算（null 表示不限）。這時 account 不是使用者帳號。 */
  internal?: { budgetMicro: bigint | null };
  /** Info: (20261219 - Luphia) 成功的呼叫是否保存為知識經驗 */
  captureKnowledge?: boolean;
}

export interface AppDeps {
  /** Info: (20261219 - Luphia) 檢查資料庫連線；失敗時丟出例外 */
  pingDb?: () => Promise<void>;
  /** Info: (20261219 - Luphia) 是否開啟 /debug/sse 串流測試端點 */
  enableDebugSse?: boolean;
  /** Info: (20261219 - Luphia) 以金鑰雜湊找出可用的 API Key；找不到或已停用回傳 null */
  findApiKey?: (keyHash: string) => Promise<ApiKeyInfo | { pausedKeyId: string } | null>;
  recordRejection?: (keyId: string, requestId: string, status: number) => Promise<void>;
  /** Info: (20261219 - Luphia) 驗證通過後呼叫（更新最後使用時間）；失敗不影響請求 */
  onApiKeyUsed?: (key: ApiKeyInfo) => void;
  /** Info: (20261219 - Luphia) 這把金鑰目前可用的額度：使用者金鑰為帳號餘額；內部金鑰為本月剩餘預算（不限時為 null） */
  getBalanceMicro?: (key: ApiKeyInfo) => Promise<bigint | null>;
  /** Info: (20261219 - Luphia) 聊天端點所需的上游與計費相依；未提供時不註冊 /v1/chat/completions */
  chat?: Omit<ChatDeps, "getBalanceMicro">;
  /** Info: (20261219 - Luphia) 代理以自己的金鑰開帳號（/v1/auth/*、DELETE /v1/key）；未提供時不註冊 */
  agents?: AgentDeps;
  /** Info: (20261219 - Luphia) 純 API 的儲值（/v1/deposit*）；未提供時不註冊 */
  deposit?: DepositDeps;
  /**
   * Info: (20261219 - Luphia) 給後臺（web）查詢與操作 Locutus 集線器的內部端點（/internal/locutus/*）；未提供時不註冊。
   * token 為 null（主金鑰不可用）時一律回 503。
   */
  locutusAdmin?: { token: string | null; status: () => unknown; events?: () => unknown; disconnect: (address: string) => boolean };
  /** Info: (20270102 - Luphia) 給後臺觸發模型目錄同步與能力實測的內部端點（/internal/catalog/*）；未提供時不註冊 */
  catalogAdmin?: { token: string | null; sync: (providerId?: string) => Promise<unknown>; probe: (modelId: string) => Promise<unknown | null> };
}

type Env = { Variables: { apiKey: ApiKeyInfo; pausedKeyId?: string } };

/** Info: (20261219 - Luphia) OpenAI 相容的錯誤格式 */
const apiError = (message: string, type: string, code: string) => ({ error: { message, type, code } });

const microToUsd = (micro: bigint): number => Number(micro) / 1_000_000;

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<Env>();

  const lookupKey = async (authorization?: string, apiKey?: string) => {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1] ?? apiKey;
    const hash = token ? hashApiKey(token) : null;
    return hash ? await deps.findApiKey?.(hash) : null;
  };

  /**
   * Info: (20261219 - Luphia) 要求 AIHub 金鑰：`Authorization: Bearer sk-aihub-…`，或 Anthropic SDK 使用的 `x-api-key: sk-aihub-…`。
   * format 決定驗證失敗時的錯誤格式。
   */
  const requireKey = (format: "openai" | "anthropic") =>
    createMiddleware<Env>(async (c, next) => {
      const key = await lookupKey(c.req.header("authorization"), c.req.header("x-api-key"));
      if (!key || "pausedKeyId" in key) {
        if (key) c.set("pausedKeyId", key.pausedKeyId);
        if (format === "anthropic") return c.json(anthropicError("authentication_error", "Invalid or missing API key."), 401);
        c.header("WWW-Authenticate", "Bearer");
        return c.json(apiError("Invalid or missing API key.", "authentication_error", "invalid_api_key"), 401);
      }
      c.set("apiKey", key);
      deps.onApiKeyUsed?.(key);
      await next();
    });
  const requireApiKey = requireKey("openai");

  /**
   * Info: (20261219 - Luphia) 每個 /v1/* 回應都帶 x-request-id：計費的請求用帳本裡的請求編號（由各端點設定）；
   * 其他回應（金鑰無效、參數錯誤、額度不足等在預扣前就結束的請求）在這裡補一個，並把錯誤記到 log，回報時能對得上。
   */
  app.use("/v1/*", async (c, next) => {
    await next();
    if (c.res.headers.get("x-request-id")) return;
    const id = crypto.randomUUID();
    try {
      c.res.headers.set("x-request-id", id);
    } catch {
      // Info: (20261219 - Luphia) 標頭不可修改（例如直接轉回上游的回應）：複製一份
      c.res = new Response(c.res.body, c.res);
      c.res.headers.set("x-request-id", id);
    }
    if (c.res.status < 400) return;
    const key = c.get("apiKey") as ApiKeyInfo | undefined;
    const keyId = c.get("pausedKeyId") ?? (key?.internal ? key.id : undefined);
    // Info: (20261219 - Luphia) 只記錄尚未寫入 requests 的閘道拒絕，沿用呼叫端收到的識別碼。
    if (keyId && c.res.status < 500 && deps.recordRejection) {
      try {
        await deps.recordRejection(keyId, id, c.res.status);
      } catch {
        console.error("internal rejection recording failed", id);
      }
    }
    let code: unknown = null;
    let message: unknown = null;
    try {
      const b = (await c.res.clone().json()) as { error?: { code?: unknown; type?: unknown; message?: unknown } };
      code = b.error?.code ?? b.error?.type ?? null;
      message = typeof b.error?.message === "string" ? b.error.message.slice(0, 300) : null;
    } catch {
      // Info: (20261219 - Luphia) 不是 JSON 的錯誤回應
    }
    let model: unknown = null;
    try {
      if (!c.get("pausedKeyId")) model = ((await c.req.json()) as { model?: unknown } | null)?.model ?? null;
    } catch {
      // Info: (20261219 - Luphia) 沒有本文或不是 JSON
    }
    console.log(JSON.stringify({ event: "request_rejected", requestId: id, path: c.req.path, status: c.res.status, account: key?.account ?? null, model, code, message }));
  });

  // Info: (20261219 - Luphia) 存活檢查：程序有回應即可
  app.get("/healthz", (c) => c.json({ status: "ok" }));

  // Info: (20261219 - Luphia) 就緒檢查：資料庫可連線才算就緒
  app.get("/readyz", async (c) => {
    try {
      await deps.pingDb?.();
      return c.json({ status: "ready" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });

  // Info: (20261219 - Luphia) OpenAI 相容的模型清單，附上游原價
  app.get("/v1/models", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Authorization, X-API-Key");
    const key = await lookupKey(c.req.header("authorization"), c.req.header("x-api-key"));
    if (key && "pausedKeyId" in key) {
      c.set("pausedKeyId", key.pausedKeyId);
      c.header("WWW-Authenticate", "Bearer");
      return c.json(apiError("Invalid or missing API key.", "authentication_error", "invalid_api_key"), 401);
    }
    if (key) deps.onApiKeyUsed?.(key);
    const internal = Boolean(key?.internal && deps.chat?.locutus);
    return c.json(listModels(deps.chat ? await deps.chat.catalog.list(internal) : []));
  });

  if (deps.chat) {
    const chat = { ...deps.chat, getBalanceMicro: deps.getBalanceMicro ?? (async () => 0n) };
    const chatLimit = bodyLimit({ maxSize: 20 * 1024 * 1024, onError: (c) => c.json(apiError("Request body is too large (limit 20 MB).", "invalid_request_error", "request_too_large"), 413) });
    app.post("/v1/chat/completions", requireApiKey, chatLimit, createChatHandler(chat));
    app.post("/v1/tokenize", requireApiKey, chatLimit, createChatHandler(chat, "tokenize"));

    // Info: (20261219 - Luphia) Anthropic 原生端點：請求與回應原樣直通，可直接搭配 Anthropic SDK 使用
    const messagesLimit = bodyLimit({ maxSize: 32 * 1024 * 1024, onError: (c) => c.json(anthropicError("request_too_large", "Request body is too large (limit 32 MB)."), 413) });
    app.post("/v1/messages", requireKey("anthropic"), messagesLimit, createMessagesHandler({ ...deps.chat, getBalanceMicro: deps.getBalanceMicro ?? (async () => 0n) }));
    app.post("/v1/messages/count_tokens", requireKey("anthropic"), messagesLimit, createCountTokensHandler(deps.chat));
  }

  // Info: (20261219 - Luphia) 目前這把金鑰的資訊與帳號餘額；也用來確認金鑰是否有效
  app.get("/v1/key", requireApiKey, async (c) => {
    const key = c.get("apiKey");
    const balance = deps.getBalanceMicro ? await deps.getBalanceMicro(key) : 0n;
    if (key.internal) {
      return c.json({
        data: {
          name: key.name,
          prefix: key.keyPrefix,
          internal: true,
          monthly_budget_usd: key.internal.budgetMicro === null ? null : microToUsd(key.internal.budgetMicro),
          budget_remaining_usd: balance === null ? null : microToUsd(balance),
        },
      });
    }
    return c.json({
      data: {
        name: key.name,
        prefix: key.keyPrefix,
        account: key.account,
        limit_usd: key.limitMicro === null ? null : microToUsd(key.limitMicro),
        balance_usd: microToUsd(balance ?? 0n),
      },
    });
  });

  // Info: (20261219 - Luphia) 內部端點：web 以主金鑰導出的權杖呼叫；web 只轉發 /v1/*，外部連不到這裡
  const internalGuard = (token: string | null) => createMiddleware(async (c, next) => {
    if (!token) return c.json(apiError("The gateway's secret key is not configured.", "server_error", "not_configured"), 503);
    const got = Buffer.from(/^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? "");
    const want = Buffer.from(token);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return c.json(apiError("Not found.", "invalid_request_error", "not_found"), 404);
    await next();
  });

  if (deps.catalogAdmin) {
    const admin = deps.catalogAdmin;
    const guard = internalGuard(admin.token);
    app.post("/internal/catalog/sync", guard, async (c) => {
      const body = (await c.req.json().catch(() => null)) as { provider?: unknown } | null;
      return c.json({ results: await admin.sync(typeof body?.provider === "string" ? body.provider : undefined) });
    });
    app.post("/internal/catalog/probe", guard, async (c) => {
      const body = (await c.req.json().catch(() => null)) as { model?: unknown } | null;
      if (typeof body?.model !== "string") return c.json(apiError("`model` is required.", "invalid_request_error", "invalid_request"), 400);
      const probe = await admin.probe(body.model);
      return probe ? c.json({ probe }) : c.json(apiError("Model not found.", "invalid_request_error", "model_not_found"), 404);
    });
  }

  if (deps.locutusAdmin) {
    const admin = deps.locutusAdmin;
    const guard = internalGuard(admin.token);
    app.get("/internal/locutus/status", guard, (c) => c.json({ nodes: admin.status(), events: admin.events?.() }));
    app.post("/internal/locutus/disconnect", guard, async (c) => {
      const body = (await c.req.json().catch(() => null)) as { address?: unknown } | null;
      if (typeof body?.address !== "string") return c.json(apiError("`address` is required.", "invalid_request_error", "invalid_request"), 400);
      return c.json({ disconnected: admin.disconnect(body.address) });
    });
  }

  if (deps.agents) registerAgentRoutes(app, deps.agents, requireApiKey);
  if (deps.deposit) registerDepositRoutes(app, deps.deposit, requireApiKey);

  if (deps.enableDebugSse) {
    // Info: (20261219 - Luphia) 串流測試：每隔 interval 毫秒送一筆事件，共 count 筆。
    // Info: (20261219 - Luphia) 經過反向代理後若事件是「一筆一筆」到達而非最後一次全到，代表代理沒有緩衝 SSE。
    app.get("/debug/sse", (c) => {
      const count = clamp(Number(c.req.query("count") ?? 10), 1, 600);
      const interval = clamp(Number(c.req.query("interval") ?? 1000), 0, 60_000);
      c.header("X-Accel-Buffering", "no");
      return streamSSE(c, async (stream) => {
        for (let i = 1; i <= count; i++) {
          await stream.writeSSE({ event: "tick", id: String(i), data: JSON.stringify({ i, count, at: Date.now() }) });
          if (i < count) await stream.sleep(interval);
        }
        await stream.writeSSE({ data: "[DONE]" });
      });
    });
  }

  return app;
}

function clamp(n: number, min: number, max: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : min;
}
