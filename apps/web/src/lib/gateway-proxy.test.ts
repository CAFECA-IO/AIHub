import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxyToGateway } from "./gateway-proxy";

// Info: (20270102 - Luphia) 以本機 HTTP 連線驗證轉送，不接觸真實服務金鑰或推理節點。
const servers: ReturnType<typeof createServer>[] = [];
async function gateway(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no gateway address");
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:" + address.port);
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

const post = (signal?: AbortSignal) => proxyToGateway(new Request("https://aihub.test/v1/chat/completions?test=1", {
  method: "POST",
  body: "帳目",
  headers: { "x-aihub-locutus-queue": "batch", authorization: "Bearer local-fixture" },
  signal,
}));

describe("閘道的長時間對話轉送", () => {
  it("保留佇列、授權與重試標頭，正確轉送逾時的狀態和內容", async () => {
    const values: unknown[] = [];
    await gateway(async (req, res) => {
      const body: Buffer[] = [];
      for await (const chunk of req) body.push(chunk);
      values.push(req.url, req.method, req.headers["x-aihub-locutus-queue"], req.headers.authorization, Buffer.concat(body).toString());
      res.writeHead(503, { "x-aihub-queue-ms": "310000", "retry-after": "10", "content-type": "application/json" });
      res.end('{"error":{"code":"locutus_queue_timeout"}}');
    });
    const result = await post();
    expect(values).toEqual(["/v1/chat/completions?test=1", "POST", "batch", "Bearer local-fixture", "帳目"]);
    expect(result.status).toBe(503);
    expect(result.headers.get("x-aihub-queue-ms")).toBe("310000");
    expect(result.headers.get("retry-after")).toBe("10");
    expect(result.headers.has("transfer-encoding")).toBe(false);
    expect(await result.json()).toEqual({ error: { code: "locutus_queue_timeout" } });
  });

  it("不等待推理完成就送出串流，呼叫端離開時中止閘道連線", async () => {
    let closed!: () => void;
    const ended = new Promise<void>((resolve) => { closed = resolve; });
    await gateway((req, res) => {
      req.resume();
      res.on("close", closed);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": keepalive\n\n");
    });
    const controller = new AbortController();
    const response = await post(controller.signal);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": keepalive\n\n");
    controller.abort();
    await ended;
    await reader.cancel().catch(() => {});
  });
});
