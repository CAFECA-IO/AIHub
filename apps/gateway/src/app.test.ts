import { describe, expect, it } from "vitest";
import { newApiKey, newInternalKey } from "@aihub/auth";
import type { BeginRequest } from "@aihub/db";
import { createApp, type ApiKeyInfo } from "./app";
import { staticCatalog } from "./catalog";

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
    const never = async () => {
      throw new Error("unused");
    };
    const res = await createApp({ chat: { catalog: staticCatalog({ apiKey: "k", baseUrl: "https://upstream.test" }), fetch, begin: never, finish: never } }).request("/v1/models");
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
      getBalanceMicro: async () => 95_000_000n,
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

    it("有效金鑰回傳金鑰資訊與餘額", async () => {
      const res = await get(`Bearer ${issued.key}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        data: { name: "測試", prefix: issued.prefix, account: "0xabc", limit_usd: 25, balance_usd: 95 },
      });
      expect(used).toEqual(["k1"]);
    });
  });

  describe("內部服務金鑰", () => {
    const issued = newInternalKey();
    const record: ApiKeyInfo = { id: "ik1", account: "internal", name: "Unimatrix", keyPrefix: issued.prefix, limitMicro: null, internal: { budgetMicro: 50_000_000n } };
    const begun: BeginRequest[] = [];
    let remaining: bigint | null = 30_000_000n;
    const used: ApiKeyInfo[] = [];
    const rejections: unknown[][] = [];
    const app = createApp({
      findApiKey: async (hash) => (hash === issued.hash ? record : null),
      onApiKeyUsed: (k) => used.push(k),
      recordRejection: async (...args) => { rejections.push(args); },
      getBalanceMicro: async (k) => (k.internal ? remaining : 0n),
      chat: {
        catalog: staticCatalog({ apiKey: "sk-ant", baseUrl: "https://upstream.test" }),
        fetch: (async () => Response.json({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } })) as unknown as typeof fetch,
        begin: async (r) => {
          begun.push(r);
          return r.reserveMicro > 1_000_000n ? { ok: false, reason: "budget_exceeded", availableMicro: 0n } : { ok: true, requestId: "r1" };
        },
        finish: async () => true,
      },
    });
    const ask = (max: number) =>
      app.request("/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${issued.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "anthropic/claude-sonnet-5-5", max_tokens: max, messages: [{ role: "user", content: "hi" }] }) });

    it("/v1/key 回傳預算而不是餘額", async () => {
      const res = await app.request("/v1/key", { headers: { authorization: `Bearer ${issued.key}` } });
      expect(await res.json()).toEqual({ data: { name: "Unimatrix", prefix: issued.prefix, internal: true, monthly_budget_usd: 50, budget_remaining_usd: 30 } });
      expect(used.at(-1)?.internal).toBeTruthy();
      remaining = null;
      const unlimited = await app.request("/v1/key", { headers: { authorization: `Bearer ${issued.key}` } });
      expect(((await unlimited.json()) as { data: { budget_remaining_usd: unknown } }).data.budget_remaining_usd).toBeNull();
    });

    it("把預算交給計費；預算不足回 403 budget_exceeded", async () => {
      expect((await ask(100)).status).toBe(200);
      expect(begun.at(-1)?.internal).toEqual({ budgetMicro: 50_000_000n });
      const res = await ask(120_000);
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("budget_exceeded");
      expect(rejections).toEqual([[record.id, res.headers.get("x-request-id"), 403]]);
      expect(body.error.message).toContain("monthly budget");
    });

    it("沒指定上限且預算不限時不調降預設值", async () => {
      remaining = null;
      await app.request("/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${issued.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "anthropic/claude-haiku-5-5", messages: [{ role: "user", content: "hi" }] }) });
      expect(begun.at(-1)?.reserveMicro).toBeGreaterThan(0n);
    });
  });
});

describe("內部端點 /internal/locutus/*", () => {
  const nodes = [{ address: "0xabc", name: "n", slots: 2, inFlight: 0 }];
  const make = (token: string | null) => {
    const dropped: string[] = [];
    const app = createApp({ locutusAdmin: { token, status: () => nodes, disconnect: (a) => (dropped.push(a), a === "0xabc") } });
    return { app, dropped };
  };
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });

  it("權杖正確才回應；錯的權杖看到的是 404", async () => {
    const { app } = make("secret-token");
    expect((await app.request("/internal/locutus/status")).status).toBe(404);
    expect((await app.request("/internal/locutus/status", { headers: auth("secret-tokeN") })).status).toBe(404);
    expect((await app.request("/internal/locutus/status", { headers: auth("x") })).status).toBe(404);
    const ok = await app.request("/internal/locutus/status", { headers: auth("secret-token") });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ nodes });
  });

  it("切斷節點", async () => {
    const { app, dropped } = make("secret-token");
    const post = (body: unknown, t = "secret-token") => app.request("/internal/locutus/disconnect", { method: "POST", headers: { ...auth(t), "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(await (await post({ address: "0xabc" })).json()).toEqual({ disconnected: true });
    expect(await (await post({ address: "0xdef" })).json()).toEqual({ disconnected: false });
    expect((await post({})).status).toBe(400);
    expect((await post({ address: "0xabc" }, "nope")).status).toBe(404);
    expect(dropped).toEqual(["0xabc", "0xdef"]);
  });

  it("主金鑰不可用時回 503；沒有設定時不註冊", async () => {
    expect((await make(null).app.request("/internal/locutus/status", { headers: auth("x") })).status).toBe(503);
    expect((await createApp().request("/internal/locutus/status")).status).toBe(404);
  });
});

describe("內部金鑰暫停", () => {
  it("拒絕兩種標頭與模型查詢，回傳可核對的請求 ID，恢復後沿用原金鑰", async () => {
    const issued = newInternalKey();
    const recorded: unknown[][] = [];
    let paused = true;
    const app = createApp({
      findApiKey: async (hash) => hash !== issued.hash ? null : paused ? { pausedKeyId: "k" } : {
        id: "k", account: "internal", name: "service", keyPrefix: issued.prefix, limitMicro: null, internal: { budgetMicro: null },
      },
      recordRejection: async (...args) => { recorded.push(args); },
    });
    const headers = { authorization: `Bearer ${issued.key}` };
    const first = await app.request("/v1/key", { headers });
    const second = await app.request("/v1/models", { headers: { "x-api-key": issued.key } });
    expect([first.status, second.status]).toEqual([401, 401]);
    expect(first.headers.get("x-request-id")).toBeTruthy();
    expect(recorded).toEqual([first, second].map((r) => ["k", r.headers.get("x-request-id"), 401]));
    paused = false;
    expect((await app.request("/v1/key", { headers })).status).toBe(200);
    expect((await app.request("/v1/key")).status).toBe(401);
    expect(recorded).toHaveLength(2);
  });
});
