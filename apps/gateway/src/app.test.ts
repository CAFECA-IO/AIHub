import { describe, expect, it } from "vitest";
import { createApp } from "./app";

describe("gateway", () => {
  it("GET /healthz", async () => {
    const res = await createApp().request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("GET /readyz 在資料庫無法連線時回 503", async () => {
    const ok = await createApp({ pingDb: async () => {} }).request("/readyz");
    expect(ok.status).toBe(200);
    const down = await createApp({
      pingDb: async () => {
        throw new Error("down");
      },
    }).request("/readyz");
    expect(down.status).toBe(503);
  });

  it("GET /v1/models 回傳 OpenAI 相容的清單格式", async () => {
    const res = await createApp().request("/v1/models");
    expect(await res.json()).toEqual({ object: "list", data: [] });
  });

  it("/debug/sse 預設關閉", async () => {
    expect((await createApp().request("/debug/sse")).status).toBe(404);
  });

  it("/debug/sse 送出指定筆數的事件後結束", async () => {
    const res = await createApp({ enableDebugSse: true }).request("/debug/sse?count=3&interval=0");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body.match(/event: tick/g)).toHaveLength(3);
    expect(body).toContain("data: [DONE]");
  });
});
