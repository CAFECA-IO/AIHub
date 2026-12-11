import { describe, expect, it } from "vitest";
import { newApiKey } from "@aihub/auth";
import { createApp, type ApiKeyInfo } from "./app";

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
    const body = (await res.json()) as { object: string; data: { id: string; pricing: { tiers: { input: number; output: number }[] } }[] };
    expect(body.object).toBe("list");
    const sonnet = body.data.find((m) => m.id === "anthropic/claude-sonnet-5-5")!;
    expect(sonnet.pricing.tiers[0]).toMatchObject({ input: 2, output: 10 });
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

  describe("API Key 驗證", () => {
    const issued = newApiKey();
    const record: ApiKeyInfo = { id: "k1", account: "0xabc", name: "測試", keyPrefix: issued.prefix, limitMicro: 25_000_000n };
    const used: string[] = [];
    const app = createApp({
      findApiKey: async (hash) => (hash === issued.hash ? record : null),
      onApiKeyUsed: (k) => used.push(k.id),
      getBilling: async () => ({
        status: "active",
        collateralMicro: 500_000_000n,
        tier: 2,
        limitMicro: 300_000_000n,
        owedMicro: 42_000_000n,
        availableMicro: 258_000_000n,
        cycleStartedAt: new Date("2027-01-01T00:00:00Z"),
        cycleEndsAt: new Date("2027-01-31T00:00:00Z"),
        invoice: null,
      }),
    });
    const get = (auth?: string) => app.request("/v1/key", { headers: auth ? { authorization: auth } : {} });

    it("沒有金鑰、格式錯誤、不存在的金鑰都回 401", async () => {
      for (const auth of [undefined, "Bearer nope", `Basic ${issued.key}`, `Bearer ${newApiKey().key}`]) {
        const res = await get(auth);
        expect(res.status).toBe(401);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_api_key");
      }
      expect(used).toEqual([]);
    });

    it("有效金鑰回傳金鑰資訊與計費狀態", async () => {
      const res = await get(`Bearer ${issued.key}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        data: {
          name: "測試",
          prefix: issued.prefix,
          account: "0xabc",
          limit_usd: 25,
          billing: { status: "active", collateral_usd: 500, tier: 2, cycle_limit_usd: 300, owed_usd: 42, available_usd: 258, cycle_ends_at: "2027-01-31T00:00:00.000Z", invoice: null },
        },
      });
      expect(used).toEqual(["k1"]);
    });
  });
});
