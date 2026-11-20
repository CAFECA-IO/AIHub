import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

export interface AppDeps {
  /** 檢查資料庫連線；失敗時丟出例外 */
  pingDb?: () => Promise<void>;
  /** 是否開啟 /debug/sse 串流測試端點 */
  enableDebugSse?: boolean;
}

export function createApp(deps: AppDeps = {}) {
  const app = new Hono();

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

  // OpenAI 相容的模型清單；M2 接上資料庫的 models 表
  app.get("/v1/models", (c) => c.json({ object: "list", data: [] }));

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
