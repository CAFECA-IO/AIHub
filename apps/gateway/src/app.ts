import { hashApiKey } from "@aihub/auth";
import type { AccountBilling } from "@aihub/db";
import { MODELS } from "@aihub/providers";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { streamSSE } from "hono/streaming";
import { createChatHandler, listModels, type ChatDeps } from "./chat";
import { anthropicError, createCountTokensHandler, createMessagesHandler } from "./messages";

export interface ApiKeyInfo {
  id: string;
  account: string;
  name: string;
  keyPrefix: string;
  limitMicro: bigint | null;
}

export interface AppDeps {
  /** 檢查資料庫連線；失敗時丟出例外 */
  pingDb?: () => Promise<void>;
  /** 是否開啟 /debug/sse 串流測試端點 */
  enableDebugSse?: boolean;
  /** 以金鑰雜湊找出可用的 API Key；找不到或已停用回傳 null */
  findApiKey?: (keyHash: string) => Promise<ApiKeyInfo | null>;
  /** 驗證通過後呼叫（更新最後使用時間）；失敗不影響請求 */
  onApiKeyUsed?: (key: ApiKeyInfo) => void;
  /** 本期剩餘額度最多能負擔多少上游原價的用量 */
  getSpendableMicro?: (account: string) => Promise<bigint>;
  /** 帳號的計費狀態（保證金、等級、本期上限與應付金額） */
  getBilling?: (account: string) => Promise<AccountBilling>;
  /** 聊天端點所需的上游與計費相依；未提供時不註冊 /v1/chat/completions */
  chat?: Omit<ChatDeps, "getSpendableMicro">;
}

type Env = { Variables: { apiKey: ApiKeyInfo } };

/** OpenAI 相容的錯誤格式 */
const apiError = (message: string, type: string, code: string) => ({ error: { message, type, code } });

const microToUsd = (micro: bigint): number => Number(micro) / 1_000_000;

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<Env>();

  /**
   * 要求 AIHub 金鑰：`Authorization: Bearer sk-aihub-…`，或 Anthropic SDK 使用的 `x-api-key: sk-aihub-…`。
   * format 決定驗證失敗時的錯誤格式。
   */
  const requireKey = (format: "openai" | "anthropic") =>
    createMiddleware<Env>(async (c, next) => {
      const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
      const token = bearer ?? c.req.header("x-api-key");
      const hash = token ? hashApiKey(token) : null;
      const key = hash ? await deps.findApiKey?.(hash) : null;
      if (!key) {
        if (format === "anthropic") return c.json(anthropicError("authentication_error", "Invalid or missing API key."), 401);
        c.header("WWW-Authenticate", "Bearer");
        return c.json(apiError("Invalid or missing API key.", "authentication_error", "invalid_api_key"), 401);
      }
      c.set("apiKey", key);
      deps.onApiKeyUsed?.(key);
      await next();
    });
  const requireApiKey = requireKey("openai");

  // 存活檢查：程序有回應即可
  app.get("/healthz", (c) => c.json({ status: "ok" }));

  // 就緒檢查：資料庫可連線才算就緒
  app.get("/readyz", async (c) => {
    try {
      await deps.pingDb?.();
      return c.json({ status: "ready" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });

  // OpenAI 相容的模型清單，附上游原價
  app.get("/v1/models", (c) => c.json(listModels(MODELS)));

  if (deps.chat) {
    const chat = createChatHandler({ ...deps.chat, getSpendableMicro: deps.getSpendableMicro ?? (async () => 0n) });
    app.post(
      "/v1/chat/completions",
      requireApiKey,
      bodyLimit({ maxSize: 20 * 1024 * 1024, onError: (c) => c.json(apiError("Request body is too large (limit 20 MB).", "invalid_request_error", "request_too_large"), 413) }),
      chat,
    );

    // Anthropic 原生端點：請求與回應原樣直通，可直接搭配 Anthropic SDK 使用
    const messagesLimit = bodyLimit({ maxSize: 32 * 1024 * 1024, onError: (c) => c.json(anthropicError("request_too_large", "Request body is too large (limit 32 MB)."), 413) });
    app.post("/v1/messages", requireKey("anthropic"), messagesLimit, createMessagesHandler({ ...deps.chat, getSpendableMicro: deps.getSpendableMicro ?? (async () => 0n) }));
    app.post("/v1/messages/count_tokens", requireKey("anthropic"), messagesLimit, createCountTokensHandler(deps.chat));
  }

  // 目前這把金鑰的資訊與帳號的計費狀態；也用來確認金鑰是否有效
  app.get("/v1/key", requireApiKey, async (c) => {
    const key = c.get("apiKey");
    const b = await deps.getBilling?.(key.account);
    return c.json({
      data: {
        name: key.name,
        prefix: key.keyPrefix,
        account: key.account,
        limit_usd: key.limitMicro === null ? null : microToUsd(key.limitMicro),
        billing: b
          ? {
              status: b.status,
              collateral_usd: microToUsd(b.collateralMicro),
              tier: b.tier,
              cycle_limit_usd: microToUsd(b.limitMicro),
              owed_usd: microToUsd(b.owedMicro),
              available_usd: microToUsd(b.availableMicro),
              cycle_ends_at: b.cycleEndsAt?.toISOString() ?? null,
              invoice: b.invoice ? { issued_at: b.invoice.issuedAt.toISOString(), on_time_until: b.invoice.onTimeUntil.toISOString(), overdue_at: b.invoice.overdueAt.toISOString() } : null,
            }
          : null,
      },
    });
  });

  if (deps.enableDebugSse) {
    // 串流測試：每隔 interval 毫秒送一筆事件，共 count 筆。
    // 經過反向代理後若事件是「一筆一筆」到達而非最後一次全到，代表代理沒有緩衝 SSE。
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
