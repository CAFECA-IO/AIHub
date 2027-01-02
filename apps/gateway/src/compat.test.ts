import { newApiKey } from "@aihub/auth";
import { tier } from "@aihub/billing";
import type { BeginRequest, FinishRequest, ModelRow, ProviderRow } from "@aihub/db";
import { describe, expect, it, vi } from "vitest";
import { createApp, type ApiKeyInfo } from "./app";
import { createCatalog, staticCatalog, type ResolvedModel } from "./catalog";
import type { KnowledgeEntry } from "./knowledge";

const issued = newApiKey();
const GPT: ResolvedModel = {
  // Info: (20261219 - Luphia) $2 / $10，快取命中 $0.10；提示 ≥ 200,000 token 時 $4 / $20
  model: { id: "openai/gpt-test", provider: "openai", upstreamId: "gpt-test", name: "GPT Test", contextWindow: null, maxOutputTokens: null, prices: [tier({ input: "2", output: "10", cacheRead: "0.10", cacheWrite5m: "2.50", cacheWrite1h: "5" }), tier({ minPromptTokens: 200_000, input: "4", output: "20", cacheRead: "0.20", cacheWrite5m: "5", cacheWrite1h: "10" })] },
  kind: "openai",
  baseUrl: "https://openai.test/v1/",
  apiKey: "sk-upstream",
  maxTokensParam: "max_completion_tokens",
};
/** Info: (20261219 - Luphia) 同樣是 OpenAI 相容格式，但不是 OpenAI：帶工具時仍走 Chat Completions */
const GROK: ResolvedModel = { ...GPT, model: { ...GPT.model, id: "xai/grok-test", provider: "xai", upstreamId: "grok-test" }, baseUrl: "https://x.test/v1" };
const COMPLETION = { id: "chatcmpl-up", object: "chat.completion", model: "gpt-test-2026", choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, prompt_tokens_details: { cached_tokens: 400 } } };

function harness(o: { catalog?: ReturnType<typeof createCatalog>; balanceMicro?: bigint; upstream?: (req: Request) => Response | Promise<Response>; entry?: ResolvedModel; capture?: boolean } = {}) {
  const saved: KnowledgeEntry[] = [];
  let balance = o.balanceMicro ?? 10_000_000n;
  const begun: BeginRequest[] = [];
  const finished: FinishRequest[] = [];
  const calls: { url: string; headers: Headers; body: any }[] = [];
  const record: ApiKeyInfo = { id: "k1", account: "0xabc", name: "t", keyPrefix: issued.prefix, limitMicro: null, captureKnowledge: o.capture ?? false };
  const app = createApp({
    findApiKey: async (hash) => (hash === issued.hash ? record : null),
    getBalanceMicro: async () => balance,
    chat: {
      catalog: o.catalog ?? staticCatalog({ apiKey: "sk-ant-test", baseUrl: "https://anthropic.test" }, [o.entry ?? GPT]),
      fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const req = new Request(input, init);
        calls.push({ url: req.url, headers: req.headers, body: await req.clone().json() });
        return (o.upstream ?? (() => Response.json(COMPLETION)))(req);
      }) as typeof fetch,
      begin: async (r) => {
        if (balance < r.reserveMicro) return { ok: false, reason: "insufficient_balance", availableMicro: balance };
        begun.push(r);
        balance -= r.reserveMicro;
        return { ok: true, requestId: `req-${begun.length}` };
      },
      finish: async (f) => {
        finished.push(f);
        balance += begun[finished.length - 1]!.reserveMicro - f.costMicro;
        return true;
      },
      saveKnowledge: async (e) => {
        saved.push(e);
      },
    },
  });
  const post = (body: unknown, path = "/v1/chat/completions") => app.request(path, { method: "POST", headers: { authorization: `Bearer ${issued.key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { app, post, begun, finished, calls, saved, balance: () => balance };
}
const ask = (over: Record<string, unknown> = {}) => ({ model: "openai/gpt-test", messages: [{ role: "user", content: "hi" }], max_tokens: 2000, ...over });
const sse = (events: unknown[], done = true) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : ""), { headers: { "content-type": "text/event-stream" } });
const dataLines = (text: string) => text.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));

describe("OpenAI 相容上游", () => {
  it("非串流：原樣轉發、換回模型名稱、依上游用量結算", async () => {
    const h = harness({ entry: GROK });
    const tools = [{ type: "function", function: { name: "f", parameters: {} } }];
    const res = await h.post(ask({ model: "xai/grok-test", tools, temperature: 0.5 }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as typeof COMPLETION;
    expect(body.model).toBe("xai/grok-test");
    expect(body.choices[0]!.message.content).toBe("hello");
    expect(body.usage.total_tokens).toBe(1500);

    expect(h.calls[0]!.url).toBe("https://x.test/v1/chat/completions");
    expect(h.calls[0]!.headers.get("authorization")).toBe("Bearer sk-upstream");
    expect(h.calls[0]!.body).toMatchObject({ model: "grok-test", max_completion_tokens: 2000, tools, temperature: 0.5 });
    expect(h.calls[0]!.body).not.toHaveProperty("max_tokens");
    // Info: (20261219 - Luphia) 600 × $2 + 400 × $0.10 + 500 × $10（每百萬）= 1200 + 40 + 5000 micro-USD
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 6240n, promptTokens: 1000, completionTokens: 500, cacheReadTokens: 400, upstreamId: "chatcmpl-up" });
    expect(h.begun[0]).toMatchObject({ modelId: "xai/grok-test", provider: "xai" });
    expect(h.balance()).toBe(10_000_000n - 6240n);
  });

  it("沒指定上限時補上預設值，額度不足時自動調降", async () => {
    const h = harness();
    await h.post(ask({ max_tokens: undefined }));
    expect(h.calls[0]!.body.max_completion_tokens).toBe(16_000);
    // Info: (20261219 - Luphia) 餘額 $0.05：負擔不起 16,000 個輸出 token（$0.16），調降到負擔得起的上限
    const poor = harness({ balanceMicro: 50_000n });
    expect((await poor.post(ask({ max_tokens: undefined }))).status).toBe(200);
    const cap = poor.calls[0]!.body.max_completion_tokens;
    expect(cap).toBeGreaterThan(1024);
    expect(cap).toBeLessThan(5_000);
  });

  it("長提示改用較高的價格級距", async () => {
    const h = harness({ upstream: () => Response.json({ ...COMPLETION, usage: { prompt_tokens: 200_000, completion_tokens: 100, total_tokens: 200_100 } }) });
    await h.post(ask());
    expect(h.finished[0]!.costMicro).toBe(800_000n + 2_000n);
  });

  it("餘額不足回 402，不呼叫上游", async () => {
    const h = harness({ balanceMicro: 100n });
    expect((await h.post(ask())).status).toBe(402);
    expect(h.calls.length).toBe(0);
  });

  it("會另外計價的選項回 400", async () => {
    const h = harness();
    expect((await h.post(ask({ service_tier: "priority" }))).status).toBe(400);
    expect((await h.post(ask({ tools: [{ type: "web_search" }] }))).status).toBe(400);
    expect(h.calls.length).toBe(0);
  });

  it("上游錯誤不收費，且不外洩上游的認證錯誤", async () => {
    const h = harness({ upstream: () => Response.json({ error: { message: "Incorrect API key provided: sk-upstream", type: "invalid_request_error", code: "invalid_api_key" } }, { status: 401 }) });
    const res = await h.post(ask());
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("sk-upstream");
    expect(h.finished[0]).toMatchObject({ status: "error", costMicro: 0n });
    expect(h.balance()).toBe(10_000_000n);

    const bad = harness({ upstream: () => Response.json({ error: { message: "bad temperature", type: "invalid_request_error" } }, { status: 400 }) });
    const r2 = await bad.post(ask());
    expect(r2.status).toBe(400);
    expect(((await r2.json()) as { error: { message: string } }).error.message).toBe("bad temperature");
  });

  it("200 但沒有用量：不收費回 502", async () => {
    const h = harness({ upstream: () => Response.json({ id: "x", choices: [] }) });
    expect((await h.post(ask())).status).toBe(502);
    expect(h.finished[0]).toMatchObject({ status: "error", costMicro: 0n, errorCode: "upstream_invalid_response" });
  });

  it("串流：轉發內容、向上游要用量、呼叫端沒要就不附用量", async () => {
    const events = [
      { id: "c1", model: "gpt-test", choices: [{ index: 0, delta: { role: "assistant", content: "he" }, finish_reason: null }], usage: null },
      { id: "c1", model: "gpt-test", choices: [{ index: 0, delta: { content: "llo" }, finish_reason: null }], usage: null },
      { id: "c1", model: "gpt-test", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: null },
      { id: "c1", model: "gpt-test", choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } },
    ];
    const h = harness({ upstream: () => sse(events) });
    const res = await h.post(ask({ stream: true }));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const lines = dataLines(await res.text());
    expect(h.calls[0]!.body.stream_options).toEqual({ include_usage: true });
    expect(lines.at(-1)).toBe("[DONE]");
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(chunks.length).toBe(3);
    expect(chunks.map((ch) => ch.choices[0].delta.content ?? "").join("")).toBe("hello");
    expect(chunks.every((ch) => ch.model === "openai/gpt-test" && !("usage" in ch))).toBe(true);
    // Info: (20261219 - Luphia) 10 × $2 + 3 × $10（每百萬）= 20 + 30 micro-USD
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 50n, promptTokens: 10, completionTokens: 3, upstreamId: "c1" });

    const h2 = harness({ upstream: () => sse(events) });
    const lines2 = dataLines(await (await h2.post(ask({ stream: true, stream_options: { include_usage: true } }))).text());
    expect(JSON.parse(lines2.at(-2)!).usage.total_tokens).toBe(13);
  });

  it("串流沒有回報用量：以估算值入帳並註記", async () => {
    const h = harness({ upstream: () => sse([{ id: "c1", choices: [{ index: 0, delta: { content: "abcdefgh" }, finish_reason: "stop" }] }]) });
    await (await h.post(ask({ stream: true }))).text();
    expect(h.finished[0]).toMatchObject({ status: "ok", errorCode: "usage_estimated", completionTokens: 4 });
    expect(h.finished[0]!.costMicro).toBeGreaterThan(0n);
  });

  it("串流中斷：已產生的內容照樣計費，並通知呼叫端", async () => {
    const h = harness({ upstream: () => sse([{ id: "c1", choices: [{ index: 0, delta: { content: "abcdefgh" }, finish_reason: null }] }], false) });
    const text = await (await h.post(ask({ stream: true }))).text();
    expect(text).toContain("upstream_stream_interrupted");
    expect(text).not.toContain("[DONE]");
    expect(h.finished[0]).toMatchObject({ status: "error", errorCode: "upstream_stream_interrupted", completionTokens: 4 });
  });

  it("/v1/models 列出兩種上游的模型；/v1/messages 只接受 Anthropic 的模型", async () => {
    const h = harness();
    const list = (await (await h.app.request("/v1/models")).json()) as { data: { id: string; owned_by: string; context_length: number | null }[] };
    expect(list.data.find((m) => m.id === "openai/gpt-test")).toMatchObject({ owned_by: "openai", context_length: null });
    expect(list.data.some((m) => m.id === "anthropic/claude-sonnet-5-5")).toBe(true);
    const res = await h.app.request("/v1/messages", { method: "POST", headers: { "x-api-key": issued.key, "content-type": "application/json" }, body: JSON.stringify({ model: "openai/gpt-test", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }) });
    expect(res.status).toBe(400);
    expect(h.calls.length).toBe(0);
  });
});

describe("知識經驗", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  it("沒有開啟時不保存", async () => {
    const h = harness();
    await h.post(ask());
    await flush();
    expect(h.saved).toEqual([]);
  });
  it("非串流：保存請求與回覆", async () => {
    const h = harness({ capture: true, entry: GROK });
    await h.post(ask({ model: "xai/grok-test", messages: [{ role: "user", content: "ping" }], tools: [{ type: "function", function: { name: "f", parameters: {} } }] }));
    await flush();
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]).toMatchObject({ requestId: "req-1", modelId: "xai/grok-test", format: "chat", preview: "ping", promptTokens: 1000, completionTokens: 500 });
    expect(h.saved[0]!.record).toMatchObject({ format: "chat", model: "xai/grok-test", messages: [{ role: "user", content: "ping" }, { role: "assistant", content: "hello" }], tools: [{ type: "function" }] });
  });
  it("串流：組回完整回覆", async () => {
    const h = harness({ capture: true, upstream: () => sse([{ id: "c", choices: [{ index: 0, delta: { content: "he" } }] }, { id: "c", choices: [{ index: 0, delta: { content: "llo" }, finish_reason: "stop" }] }, { id: "c", choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }]) });
    await (await h.post(ask({ stream: true }))).text();
    await flush();
    expect(h.saved[0]!.record.messages).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
  });
  it("失敗與中斷的呼叫不保存", async () => {
    const h = harness({ capture: true, upstream: () => Response.json({ error: { message: "x" } }, { status: 500 }) });
    await h.post(ask());
    const h2 = harness({ capture: true, upstream: () => sse([{ id: "c", choices: [{ index: 0, delta: { content: "he" } }] }], false) });
    await (await h2.post(ask({ stream: true }))).text();
    await flush();
    expect(h.saved).toEqual([]);
    expect(h2.saved).toEqual([]);
  });
});

describe("createCatalog", () => {
  const base = { maxTokensParam: "max_tokens", keyLast4: null, sort: 0, checkedAt: null, checkOk: null, checkMessage: null, syncedAt: null, syncOk: null, syncMessage: null, syncSource: null, createdAt: new Date(), updatedAt: new Date() };
  const prices = [{ minPromptTokens: 0, input: "1", output: "2", cacheRead: "0.1", cacheWrite5m: "1", cacheWrite1h: "1" }];
  const mrow = (id: string, providerId: string, over: Partial<ModelRow> = {}): ModelRow => ({ id, providerId, upstreamId: id.split("/")[1]!, name: id, contextWindow: null, maxOutputTokens: null, prices, enabled: true, sort: 0, note: null, capabilities: {}, lifecycle: "active", deprecatedAt: null, retiresAt: null, upstreamSeenAt: null, missingSince: null, referencePrices: null, specSources: {}, probe: null, probedAt: null, createdAt: new Date(), updatedAt: new Date(), ...over });
  const providers: ProviderRow[] = [
    { ...base, id: "anthropic", name: "Anthropic", kind: "anthropic", baseUrl: "https://a.test", keyCipher: null, enabled: true },
    { ...base, id: "openai", name: "OpenAI", kind: "openai", baseUrl: "https://o.test/v1", keyCipher: "enc:sk-o", enabled: true },
    { ...base, id: "xai", name: "xAI", kind: "openai", baseUrl: "https://x.test/v1", keyCipher: "enc:sk-x", enabled: false },
    { ...base, id: "google", name: "Gemini", kind: "openai", baseUrl: "https://g.test", keyCipher: null, enabled: true },
    { ...base, id: "deepseek", name: "DeepSeek", kind: "openai", baseUrl: "https://d.test", keyCipher: "broken", enabled: true },
  ];
  const models = [
    mrow("anthropic/claude-x", "anthropic"),
    mrow("openai/gpt-a", "openai"),
    mrow("openai/gpt-off", "openai", { enabled: false }),
    mrow("openai/gpt-badprice", "openai", { prices: [{ ...prices[0]!, input: "abc" }] }),
    mrow("xai/grok", "xai"),
    mrow("google/gemini", "google"),
    mrow("deepseek/flash", "deepseek"),
  ];
  const make = (o: { loads?: { n: number }; fail?: { on: boolean }; now?: { t: number } } = {}) =>
    createCatalog({
      load: async () => {
        if (o.loads) o.loads.n += 1;
        if (o.fail?.on) throw new Error("db down");
        return { providers, models };
      },
      decrypt: (c) => {
        if (!c.startsWith("enc:")) throw new Error("bad");
        return c.slice(4);
      },
      env: { anthropic: { apiKey: "sk-env" } },
      now: () => o.now?.t ?? 0,
      onError: () => {},
    });

  it("隔離同時阻擋清單與直接派送，定期重測只處理已開放模型", async () => {
    const p = providers[1]!, m = models[1]!;
    const { revisionOf } = await import("@aihub/db");
    const state = { target: m.id, revision: revisionOf(p, m), failures: 3, isolated: true, reason: "503", latencyMs: 110, checkedAt: new Date(0), successAt: null, leaseUntil: null };
    let now = 299999;
    const catalog = createCatalog({
      now: () => now, decrypt: () => "test", claim: async () => true,
      load: async () => ({ providers: [p], models: [m, models[2]!], health: [state] }),
      observe: async (_, __, result) => {
        state.isolated = Boolean(result.reason);
        return true;
      },
    });
    const send = vi.fn(async () => Response.json(COMPLETION));
    vi.stubGlobal("fetch", send);
    try {
      expect(await catalog.list(true)).toEqual([]);
      expect(await catalog.resolve(m.id)).toBeNull();
      await catalog.scan();
      expect(send).not.toHaveBeenCalled();
      now++;
      await catalog.scan();
      expect(send).toHaveBeenCalledTimes(1);
      expect((await catalog.resolve(m.id))?.model.id).toBe(m.id);
      expect((await catalog.list()).map(v => v.id)).toEqual([m.id]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("供應商復原時輪替驗證模型，不因第一個模型持續故障而封鎖其他模型", async () => {
    const p = providers[1]!, first = models[1]!, second = mrow("openai/gpt-b", p.id);
    const { revisionOf } = await import("@aihub/db");
    const auth = { target: p.id, revision: revisionOf(p), failures: 1, isolated: true, reason: "401", checkedAt: new Date(0), successAt: null, leaseUntil: null, latencyMs: 10 };
    const health = [auth];
    const catalog = createCatalog({
      decrypt: () => "test", claim: async () => true,
      load: async () => ({ providers: [p], models: [first, second], health }),
      observe: async (_, m, result) => {
        if (result.reason) health.push({ ...auth, target: m.id, revision: revisionOf(p, m), reason: result.reason, checkedAt: new Date(), isolated: false });
        else auth.isolated = false;
        return true;
      },
    });
    const send = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(Response.json(COMPLETION));
    vi.stubGlobal("fetch", send);
    try {
      await catalog.scan();
      expect(await catalog.list()).toEqual([]);
      await catalog.scan();
      expect(send.mock.calls.map(args => JSON.parse(args[1].body).model)).toEqual(["gpt-a", "gpt-b"]);
      expect(await catalog.list()).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["/v1/messages", "/v1/messages/count_tokens", "/v1/chat/completions"])("供應商認證失敗同時隱藏所有模型與別名 %s", async path => {
    const p = providers[0]!;
    const { revisionOf } = await import("@aihub/db");
    let isolated = false;
    const catalog = createCatalog({
      load: async () => ({ providers: [p], models: [models[0]!, mrow("anthropic/claude-y", p.id)],
        health: [{ target: p.id, revision: revisionOf(p), isolated, reason: null, checkedAt: null, successAt: null, leaseUntil: null, failures: 0, latencyMs: null }] }),
      env: { anthropic: { apiKey: "test" } }, decrypt: () => "test",
      observe: async (_, __, result) => isolated = result.providerAuth,
    });
    const h = harness({ catalog, upstream: () => Response.json({ error: { type: "authentication_error" } }, { status: 401 }) });
    expect(await catalog.list()).toHaveLength(2);
    await h.post(ask({ model: "anthropic/claude-x" }), path);
    expect(h.calls).toHaveLength(1);
    expect(await catalog.list()).toEqual([]);
    expect(await catalog.list(true)).toEqual([]);
    expect(await catalog.resolve("claude-y", { anthropicAlias: true })).toBeNull();
  });

  it("上游明確拒絕 Argon 後公開及內部清單同步移除，並保留其他 Gemini 模型", async () => {
    const id = "google/gemini-4-argon";
    const disabled: string[] = [];
    const catalog = createCatalog({
      load: async () => ({ providers: providers.filter((p) => p.id === "google"), models: [mrow(id, "google"), mrow("google/gemini-3.8-flash", "google")] }),
      env: { google: { apiKey: "test" } },
      decrypt: () => "test",
      markUnavailable: async (m) => { disabled.push(m.id); return true; },
    });
    const error = { message: "This model models/gemini-4-argon is no longer available to new users." };
    const h = harness({ catalog, upstream: () => Response.json([{ error }], { status: 404 }) });
    const e = (await catalog.resolve(id))!;
    for (const status of [401, 403, 429, 503]) await e.checkAvailability!(status, { error });
    await e.checkAvailability!(404, { error: { message: "Unknown path" } });
    await e.checkAvailability!(404, { error: { message: "Model another has been retired" } });
    expect(disabled).toEqual([]);
    expect((await h.post(ask({ model: id }))).status).toBe(502);
    expect(disabled).toEqual([id]);
    expect((await h.post(ask({ model: id }))).status).toBe(404);
    expect(h.calls).toHaveLength(1);
    for (const internal of [false, true]) expect((await catalog.list(internal)).map((m) => m.id)).toEqual(["google/gemini-3.8-flash"]);
  });
  it("未定報價或上游已退役、下架的模型不派送，退役與下架的模型回報原因", async () => {
    const retiresAt = new Date("2027-03-01T00:00:00Z");
    const catalog = createCatalog({
      load: async () => ({
        providers: providers.filter((p) => p.id === "google"),
        models: [
          mrow("google/a", "google", { lifecycle: "retired", retiresAt }),
          mrow("google/b", "google", { lifecycle: "missing", missingSince: retiresAt }),
          mrow("google/c", "google", { prices: [] }),
          mrow("google/d", "google", { lifecycle: "deprecated", retiresAt }),
          mrow("google/e", "google", { lifecycle: "retired", enabled: false }),
        ],
      }),
      env: { google: { apiKey: "test" } },
      decrypt: () => "test",
    });
    expect((await catalog.list()).map((m) => [m.id, m.retiresAt])).toEqual([["google/d", "2027-03-01T00:00:00.000Z"]]);
    expect(await catalog.resolve("google/a")).toBeNull();
    expect(await catalog.notice!("google/a")).toBe("was retired by the upstream provider on 2027-03-01");
    expect(await catalog.notice!("google/b")).toBe("is no longer offered by the upstream provider (removed from its model list on 2027-03-01)");
    expect(await catalog.notice!("google/c")).toBeNull();
    expect(await catalog.notice!("google/e")).toBeNull();
    const h = harness({ catalog, upstream: () => Response.json({}) });
    const res = await h.post(ask({ model: "google/a" }));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe("The model `google/a` was retired by the upstream provider on 2027-03-01. See GET /v1/models for the models you can use.");
  });
  it("只列出可呼叫的模型：供應商與模型都啟用且有金鑰", async () => {
    const ids = (await make().list()).map((m) => m.id);
    expect(ids).toEqual(["anthropic/claude-x", "openai/gpt-a"]);
  });
  it("金鑰來源：資料庫優先，Anthropic 可用環境變數；解不開或沒設定時沒有金鑰", async () => {
    const c = make();
    expect((await c.resolve("anthropic/claude-x"))?.apiKey).toBe("sk-env");
    expect(await c.resolve("openai/gpt-a")).toMatchObject({ apiKey: "sk-o", kind: "openai", baseUrl: "https://o.test/v1" });
    expect((await c.resolve("google/gemini"))!.apiKey).toBeUndefined();
    expect((await c.resolve("deepseek/flash"))!.apiKey).toBeUndefined();
  });
  it("停用的供應商或模型、價格有誤的模型都找不到", async () => {
    const c = make();
    expect(await c.resolve("xai/grok")).toBeNull();
    expect(await c.resolve("openai/gpt-off")).toBeNull();
    expect(await c.resolve("openai/gpt-badprice")).toBeNull();
    expect(await c.resolve(undefined)).toBeNull();
  });
  it("上游代號只在 Anthropic 原生端點可用", async () => {
    const c = make();
    expect(await c.resolve("claude-x")).toBeNull();
    expect((await c.resolve("claude-x", { anthropicAlias: true }))?.model.id).toBe("anthropic/claude-x");
    expect(await c.resolve("gpt-a", { anthropicAlias: true })).toBeNull();
  });
  it("快取期間不重讀；讀取失敗時沿用舊資料", async () => {
    const loads = { n: 0 };
    const fail = { on: false };
    const now = { t: 0 };
    const c = make({ loads, fail, now });
    await c.list();
    await c.list();
    expect(loads.n).toBe(1);
    now.t = 20_000;
    fail.on = true;
    expect((await c.list()).length).toBe(2);
    expect(loads.n).toBe(2);
  });
});

describe("OpenAI 的模型帶工具：改走 Responses API", () => {
  const tools = [{ type: "function", function: { name: "get_time", parameters: { type: "object", properties: { tz: { type: "string" } } } } }];
  const RESULT = {
    id: "resp_1",
    status: "completed",
    output: [
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ENC" },
      { type: "function_call", id: "fc_1", call_id: "call_a", name: "get_time", arguments: '{"tz":"UTC"}' },
    ],
    usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 500 },
  };

  it("Responses 也回報上游模型不存在", async () => {
    const checkAvailability = vi.fn(async () => {});
    const error = { error: { code: "model_not_found" } };
    const h = harness({ entry: { ...GPT, checkAvailability }, upstream: () => Response.json(error, { status: 404 }) });
    await h.post(ask({ tools }));
    expect(h.calls[0]?.url).toContain("/responses");
    expect(checkAvailability).toHaveBeenCalledWith(404, error, expect.any(Number));
  });

  it("非串流：送到 /responses，回應轉成 Chat Completions，依用量結算", async () => {
    const h = harness({ upstream: () => Response.json(RESULT) });
    const res = await h.post(ask({ tools, tool_choice: "required" }));
    expect(res.status).toBe(200);
    expect(h.calls[0]!.url).toBe("https://openai.test/v1/responses");
    expect(h.calls[0]!.body).toMatchObject({ model: "gpt-test", store: false, include: ["reasoning.encrypted_content"], max_output_tokens: 2000, tool_choice: "required", tools: [{ type: "function", name: "get_time", strict: false }] });
    const body = (await res.json()) as any;
    expect(body.choices[0].finish_reason).toBe("tool_calls");
    expect(body.choices[0].message.tool_calls).toEqual([{ id: "call_a", type: "function", function: { name: "get_time", arguments: '{"tz":"UTC"}' } }]);
    expect(body.choices[0].message.reasoning_details).toEqual([{ type: "reasoning.encrypted", data: "ENC", id: "rs_1", format: "openai-responses-v1", index: 0 }]);
    expect(body.usage).toEqual({ prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, prompt_tokens_details: { cached_tokens: 400 } });
    // Info: (20261219 - Luphia) 600 × $2 + 400 × $0.10 + 500 × $10（每百萬）
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 6240n, upstreamId: "resp_1" });
  });

  it("串流：工具呼叫、思考內容與結束原因", async () => {
    const ev = (o: unknown) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;
    const h = harness({
      upstream: () =>
        new Response(
          [
            { type: "response.created", response: { id: "resp_s" } },
            { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1" } },
            { type: "response.output_item.done", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ENC" } },
            { type: "response.output_item.added", output_index: 1, item: { type: "function_call", id: "fc_1", call_id: "call_s", name: "get_time", arguments: "" } },
            { type: "response.function_call_arguments.delta", output_index: 1, delta: '{"tz":' },
            { type: "response.function_call_arguments.delta", output_index: 1, delta: '"UTC"}' },
            { type: "response.completed", response: { id: "resp_s", status: "completed", usage: { input_tokens: 100, output_tokens: 20 } } },
          ]
            .map(ev)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const res = await h.post(ask({ tools, stream: true, stream_options: { include_usage: true } }));
    const chunks = dataLines(await res.text()).filter((d) => d !== "[DONE]").map((d) => JSON.parse(d));
    const deltas = chunks.filter((c) => c.choices.length).map((c) => c.choices[0].delta);
    expect(deltas[1]).toEqual({ reasoning_details: [{ type: "reasoning.encrypted", data: "ENC", id: "rs_1", format: "openai-responses-v1", index: 0 }] });
    expect(deltas[2]).toEqual({ tool_calls: [{ index: 0, id: "call_s", type: "function", function: { name: "get_time", arguments: "" } }] });
    expect(deltas.slice(3, 5).map((d: any) => d.tool_calls[0].function.arguments).join("")).toBe('{"tz":"UTC"}');
    expect(chunks.filter((c) => c.choices.length).at(-1).choices[0].finish_reason).toBe("tool_calls");
    expect(chunks.at(-1).usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 20 });
    expect(h.finished[0]).toMatchObject({ status: "ok", upstreamId: "resp_s" });
  });

  it("沒有工具時仍走 Chat Completions", async () => {
    const h = harness();
    await h.post(ask());
    expect(h.calls[0]!.url).toBe("https://openai.test/v1/chat/completions");
  });
});

describe("結束原因（OpenAI 相容與 Responses）", () => {
  it("非串流：Chat Completions 的空內容記為 empty；Responses 的工具呼叫記為 tool_calls", async () => {
    const h = harness({ entry: GROK, upstream: () => Response.json({ ...COMPLETION, choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "stop" }] }) });
    await h.post(ask({ model: "xai/grok-test" }));
    expect(h.finished[0]!.finishReason).toBe("empty");
    const r = harness({ upstream: () => Response.json({ id: "r", status: "completed", output: [{ type: "function_call", call_id: "c", name: "f", arguments: "{}" }], usage: { input_tokens: 1, output_tokens: 1 } }) });
    await r.post(ask({ tools: [{ type: "function", function: { name: "f" } }] }));
    expect(r.finished[0]!.finishReason).toBe("tool_calls");
  });
  it("串流：被截斷記為 length", async () => {
    const h = harness({ entry: GROK, upstream: () => sse([{ id: "c", choices: [{ index: 0, delta: { content: "he" } }] }, { id: "c", choices: [{ index: 0, delta: {}, finish_reason: "length" }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }]) });
    await (await h.post(ask({ model: "xai/grok-test", stream: true }))).text();
    expect(h.finished[0]!.finishReason).toBe("length");
  });
});
