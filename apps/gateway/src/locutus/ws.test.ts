import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { LocutusHub } from "./hub";
import { HARDHAT0, MODEL, testNode } from "./testnode";
import { attachLocutusLink } from "./ws";

let cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function start(pingMs?: number) {
  const hub = new LocutusHub({ name: "aihub.test", findNode: async (a) => (a === testNode().address ? { name: "node-a" } : null) });
  const server: Server = createServer((_, res) => res.writeHead(404).end());
  const detach = attachLocutusLink(server, hub, { pingMs });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(detach, () => new Promise<void>((r) => server.close(() => r())));
  return { hub, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Info: (20261219 - Luphia) 以真的 WebSocket 連線扮演節點 */
function client(url: string) {
  const ws = new WebSocket(url, { perMessageDeflate: true });
  const frames: Array<Record<string, any>> = [];
  const waiters: Array<() => void> = [];
  ws.on("message", (d) => {
    frames.push(JSON.parse(d.toString()));
    waiters.splice(0).forEach((w) => w());
  });
  cleanup.push(() => ws.terminate());
  return {
    ws,
    frames,
    send: (f: unknown) => ws.send(JSON.stringify(f)),
    next: async (t: string) => {
      for (let i = 0; i < 300 && !frames.some((f) => f.t === t); i++) await new Promise<void>((r) => (waiters.push(r), setTimeout(r, 10)));
      const f = frames.find((x) => x.t === t);
      if (!f) throw new Error(`no ${t} frame; got ${JSON.stringify(frames)}`);
      return f;
    },
  };
}

describe("WebSocket 入口", () => {
  it("節點要求訊息壓縮時仍以未壓縮的連線進行驗證", async () => {
    const { url } = await start();
    const c = client(`${url}/locutus/link`);
    await c.next("challenge");
    expect(c.ws.extensions).not.toContain("permessage-deflate");
  });

  it("節點連上、通過驗證、處理一個串流請求並送回收據", async () => {
    const { hub, url } = await start();
    const node = testNode(HARDHAT0);
    const c = client(`${url}/locutus/link`);
    c.send(await node.hello((await c.next("challenge")) as never));
    expect(await c.next("welcome")).toEqual({ t: "welcome", label: "node-a" });

    const body = JSON.stringify({ model: MODEL.id, messages: [{ role: "user", content: "hi" }] });
    const pending = hub.dispatch({ model: MODEL.id, path: "chat/completions", body });
    const job = await c.next("job");
    expect(job.body).toBe(body);
    c.send({ t: "head", id: job.id, status: 200, type: "text/event-stream" });
    c.send({ t: "data", id: job.id, chunk: "data: 一\n\n" });
    c.send({ t: "data", id: job.id, chunk: "data: [DONE]\n\n" });
    c.send({ t: "end", id: job.id, receipt: await node.receipt(job.id, body) });
    const res = await pending;
    expect(await new Response(res.body).text()).toBe("data: 一\n\ndata: [DONE]\n\n");
    expect(await res.receipt).toMatchObject({ valid: true });
  });

  it("連線中斷時節點從名單移除，進行中的請求失敗", async () => {
    const { hub, url } = await start();
    const c = client(`${url}/locutus/link`);
    c.send(await testNode().hello((await c.next("challenge")) as never));
    await c.next("welcome");
    const pending = hub.dispatch({ model: MODEL.id, path: "chat/completions", body: "{}" }).then(
      () => null,
      (e) => e,
    );
    await c.next("job");
    c.ws.terminate();
    expect(await pending).toMatchObject({ status: 503, reason: "unlinked" });
    expect(hub.status()).toEqual([]);
  });

  it("被拒絕的節點收到 error 後連線關閉", async () => {
    const { url } = await start();
    const c = client(`${url}/locutus/link`);
    await c.next("challenge");
    c.send({ t: "hello", v: 1 });
    expect((await c.next("error")).message).toMatch(/address/);
    await new Promise<void>((r) => c.ws.once("close", () => r()));
  });

  it("其他路徑不能升級成 WebSocket", async () => {
    const { url } = await start();
    const ws = new WebSocket(`${url}/v1/models`);
    const status = await new Promise<number>((resolve) => {
      ws.on("unexpected-response", (_, res) => resolve(res.statusCode ?? 0));
      ws.on("error", () => resolve(-1));
    });
    expect(status).toBe(404);
  });

  it("定時送 ping；不回應的連線被切斷", async () => {
    const { hub, url } = await start(40);
    const c = client(`${url}/locutus/link`);
    let pings = 0;
    c.ws.on("ping", () => pings++);
    c.send(await testNode().hello((await c.next("challenge")) as never));
    await c.next("welcome");
    await new Promise((r) => setTimeout(r, 150));
    expect(pings).toBeGreaterThanOrEqual(2);
    expect(hub.status()).toHaveLength(1);
    // Info: (20261219 - Luphia) 停止處理收到的資料：不再回 pong
    (c.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    await new Promise((r) => setTimeout(r, 200));
    expect(hub.status()).toEqual([]);
  });
});
