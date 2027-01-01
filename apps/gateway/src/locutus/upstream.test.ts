import { newApiKey } from "@aihub/auth";
import { DEFAULT_CAPABILITIES, locutusSupply } from "@aihub/providers";
import { tier } from "@aihub/billing";
import type { BeginRequest, FinishRequest, LocutusTiming, ModelRow, ProviderRow } from "@aihub/db";
import { describe, expect, it } from "vitest";
import { createApp, type ApiKeyInfo } from "../app";
import { createCatalog, staticCatalog, type ResolvedModel } from "../catalog";
import { LocutusHub, type ReceiptRecord } from "./hub";
import { observeLocutus } from "./routing";
import { MODEL, testNode } from "./testnode";

const internal = newApiKey();
const user = newApiKey();
const FREE = tier({ input: "0", output: "0", cacheRead: "0", cacheWrite5m: "0", cacheWrite1h: "0" });
const QWEN: ResolvedModel = {
  model: { id: "locutus/qwen4-35b-a3b", provider: "locutus", upstreamId: MODEL.id, name: "Qwen4 35B A3B", contextWindow: 262_144, maxOutputTokens: 65_536, prices: [FREE], capabilities: { ...DEFAULT_CAPABILITIES, reasoning: true } },
  kind: "locutus",
  internalOnly: true,
  baseUrl: "hub:",
  apiKey: "locutus",
  maxTokensParam: "max_tokens",
};
const COMPLETION = { id: "strata-1", object: "chat.completion", model: MODEL.id, choices: [{ index: 0, message: { role: "assistant", content: "你好", reasoning_content: "想一下" }, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } };
type Frame = Record<string, any>;
/** Info: (20261219 - Luphia) 假節點怎麼回應一個派單；回傳 null 表示不回應（讓請求懸著） */
type Backend = (body: any, job: Frame) => { status?: number; type?: string; chunks: string[]; usage?: [number, number] } | { fail: [number, string] } | null;

async function harness(o: { tokenize?: (body: Frame) => Frame; backend?: Backend; node?: boolean; slots?: number; models?: (typeof MODEL)[]; dispatch?: boolean; target?: ResolvedModel } = {}) {
  const target = o.target ?? QWEN;
  const receipts: ReceiptRecord[] = [];
  const hub = new LocutusHub({ name: "aihub.test", findNode: async () => ({ name: "node-a" }), saveReceipt: (r) => void receipts.push(r) });
  const jobs: Array<{ frame: Frame; body: any }> = [];
  const cancels: string[] = [];
  const node = testNode();
  let session: ReturnType<LocutusHub["accept"]> | null = null;
  if (o.node !== false) {
    const sent: Frame[] = [];
    session = hub.accept({
      send: (text) => {
        const f = JSON.parse(text) as Frame;
        sent.push(f);
        if (f.t === "cancel") cancels.push(f.id);
        if (f.t === "tokenize" && o.tokenize) {
          const result = o.tokenize(JSON.parse(f.body));
          queueMicrotask(() => session!.message(JSON.stringify({ t: "tokenized", id: f.id, context: 262144, ...result })));
        }
        if (f.t !== "job") return;
        const body = JSON.parse(f.body);
        jobs.push({ frame: f, body });
        const fallback: Backend = () => ({ chunks: [JSON.stringify(COMPLETION)], usage: [30, 12] });
        const r = (o.backend ?? fallback)(body, f);
        if (!r) return;
        queueMicrotask(async () => {
          if ("fail" in r) return session!.message(JSON.stringify({ t: "fail", id: f.id, status: r.fail[0], message: r.fail[1] }));
          session!.message(JSON.stringify({ t: "head", id: f.id, status: r.status ?? 200, type: r.type ?? "application/json" }));
          for (const chunk of r.chunks) session!.message(JSON.stringify({ t: "data", id: f.id, chunk }));
          session!.message(JSON.stringify({ t: "end", id: f.id, receipt: await node.receipt(f.id, f.body, { model: target.model.upstreamId, prompt: r.usage?.[0] ?? 0, output: r.usage?.[1] ?? 0 }) }));
        });
      },
      close: () => {},
    });
    const models = o.models ?? [{ ...MODEL, id: target.model.upstreamId }];
    session.message(JSON.stringify({ ...await node.hello(sent[0] as never, { slots: o.slots ?? 2, models }), reports: !!o.tokenize, tokenize: !!o.tokenize }));
    for (let i = 0; i < 100 && hub.status().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    if (o.tokenize) session.message(JSON.stringify({ t: "report", models: models.map((m) => ({ ...m, state: "ready" })) }));
  }
  const begun: BeginRequest[] = [];
  const finished: FinishRequest[] = [];
  const logs: Record<string, unknown>[] = [];
  const keys: Record<string, ApiKeyInfo> = {
    [internal.hash]: { id: "ik1", account: "internal", name: "svc", keyPrefix: internal.prefix, limitMicro: null, internal: { budgetMicro: null } },
    [user.hash]: { id: "k1", account: "0xabc", name: "u", keyPrefix: user.prefix, limitMicro: null },
  };
  const app = createApp({
    findApiKey: async (hash) => keys[hash] ?? null,
    getBalanceMicro: async (k) => (k.internal ? null : 10_000_000n),
    chat: {
      catalog: staticCatalog({ apiKey: "sk-ant-test", baseUrl: "https://anthropic.test" }, [target], () => hub.availableModels(new Set([node.address]))),
      fetch: (async () => {
        throw new Error("a Locutus model must not be fetched over HTTP");
      }) as unknown as typeof fetch,
      locutusTokenize: o.tokenize ? (r) => hub.tokenize(r, [node.address]) : undefined,
      locutus: o.dispatch === false ? undefined : (r) => hub.dispatch(r),
      log: (entry) => { logs.push(entry); },
      begin: async (r) => (begun.push(r), { ok: true, requestId: `00000000-0000-4000-8000-00000000000${begun.length}` }),
      finish: async (f) => (finished.push(f), true),
    },
  });
  const post = (body: unknown, key = internal.key, path = "/v1/chat/completions", extra: Record<string, string> = {}, signal?: AbortSignal) => app.request(path, { method: "POST", signal, headers: { ...extra, authorization: `Bearer ${key}`, "x-api-key": key, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { app, hub, post, jobs, cancels, begun, finished, receipts, session, logs };
}
const ask = (over: Record<string, unknown> = {}) => ({ model: QWEN.model.id, messages: [{ role: "user", content: "hi" }], ...over });
const settled = async (h: { finished: FinishRequest[] }, n = 1) => {
  for (let i = 0; i < 200 && h.finished.length < n; i++) await new Promise((r) => setTimeout(r, 5));
  return h.finished[n - 1]!;
};

async function listed(app: Awaited<ReturnType<typeof harness>>["app"], headers: Record<string, string> = { authorization: `Bearer ${internal.key}` }) {
  const r = await app.request("/v1/models", { headers });
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toContain("no-store");
  return ((await r.json()) as { data: { id: string }[] }).data.map((m) => m.id);
}

describe("只有內部金鑰可以呼叫", () => {
  it("內部清單保留公開模型，依連線即時更新，兩種金鑰標頭皆可用", async () => {
    const h = await harness();
    const publicIds = await listed(h.app, {});
    expect(publicIds.length).toBeGreaterThan(0);
    expect(publicIds).not.toContain(QWEN.model.id);
    expect(await listed(h.app)).toEqual([...publicIds, QWEN.model.id]);
    expect(await listed(h.app, { "x-api-key": internal.key })).toContain(QWEN.model.id);
    for (const key of [user.key, newApiKey().key]) expect(await listed(h.app, { authorization: `Bearer ${key}` })).toEqual(publicIds);
    expect(h.hub.availableModels(new Set()).size).toBe(0);
    h.session!.closed();
    expect(await listed(h.app)).toEqual(publicIds);
    expect(h.jobs).toHaveLength(0);
  });

  it("缺少派單器、上游代號不同或只支援 Anthropic 時隱藏", async () => {
    const h = await harness({ models: [{ ...MODEL, formats: ["anthropic"] }, { ...MODEL, id: "other" }] });
    expect(await listed(h.app)).not.toContain(QWEN.model.id);
    expect(await listed((await harness({ dispatch: false })).app)).not.toContain(QWEN.model.id);
  });

  it("一般金鑰看到的是「模型不存在」，也不列在 /v1/models", async () => {
    const h = await harness();
    const res = await h.post(ask(), user.key);
    expect(res.status).toBe(404);
    expect((await res.json() as any).error.code).toBe("model_not_found");
    expect(h.jobs).toEqual([]);
    expect(h.begun).toEqual([]);
    const list = (await (await h.app.request("/v1/models")).json()) as any;
    expect(list.data.some((m: { id: string }) => m.id.startsWith("locutus/"))).toBe(false);
    expect(list.data.length).toBeGreaterThan(0);
  });

  it("/v1/messages：一般金鑰 404；內部金鑰被告知改用 chat/completions", async () => {
    const h = await harness();
    const body = { model: QWEN.model.id, max_tokens: 10, messages: [{ role: "user", content: "hi" }] };
    expect((await h.post(body, user.key, "/v1/messages")).status).toBe(404);
    expect((await h.post(body, user.key, "/v1/messages/count_tokens")).status).toBe(404);
    const res = await h.post(body, internal.key, "/v1/messages");
    expect(res.status).toBe(400);
    expect((await res.json() as any).error.message).toMatch(/chat\/completions/);
  });

  it("即時宣告取代資料庫模型，授權失效不沿用快取", async () => {
    let enabled = true;
    let offline = false;
    let busy = false;
    const catalog = createCatalog({
      load: async () => ({ providers: [{ kind: "locutus", enabled: true, id: "locutus" } as ProviderRow], models: [{ providerId: "locutus", enabled: true, id: "locutus/mock" } as ModelRow] }),
      live: async (includeBusy) => {
        if (offline) throw new Error("offline");
        return locutusSupply([{ address: "a", name: "node", accepting: !busy || !!includeBusy, linkedAt: 1, models: [MODEL] }], enabled);
      },
      onError: () => {},
      decrypt: () => "",
    });
    expect(await catalog.list()).toEqual([]);
    expect(await catalog.list(true)).toMatchObject([{ id: QWEN.model.id, maxOutputTokens: null, capabilities: { tools: false } }]);
    expect(await catalog.resolve(QWEN.model.id)).toMatchObject({ kind: "locutus", internalOnly: true });
    busy = true;
    expect(await catalog.list(true)).toEqual([]);
    expect(await catalog.resolve(QWEN.model.id)).toBeNull();
    expect(await catalog.resolve(QWEN.model.id, { includeBusyLocutus: true })).toMatchObject({ kind: "locutus" });
    enabled = false;
    expect(await catalog.resolve(QWEN.model.id, { includeBusyLocutus: true })).toBeNull();
    busy = false;
    expect(await catalog.list(true)).toEqual([]);
    expect(await catalog.resolve(QWEN.model.id)).toBeNull();
    enabled = true;
    offline = true;
    expect(await catalog.list(true)).toEqual([]);
    expect(await catalog.resolve(QWEN.model.id)).toBeNull();
  });
});

describe("經集線器呼叫節點", () => {
  it("非串流：請求派給節點，回應換回對外的模型名稱，用量照記、成本為 0", async () => {
    const h = await harness();
    const res = await h.post(ask());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ model: QWEN.model.id, choices: [{ message: { content: "你好", reasoning_content: "想一下" } }], usage: { prompt_tokens: 30, completion_tokens: 12 } });
    expect(h.jobs[0]!.frame.path).toBe("chat/completions");
    expect(h.jobs[0]!.body).toMatchObject({ model: MODEL.id, reasoning_effort: "low", max_tokens: 16_384, messages: [{ role: "user", content: "hi" }] });
    expect(h.begun[0]).toMatchObject({ provider: "locutus", modelId: QWEN.model.id, reserveMicro: 0n, internal: { budgetMicro: null } });
    expect(await settled(h)).toMatchObject({ status: "ok", costMicro: 0n, promptTokens: 30, completionTokens: 12, finishReason: "stop" });
    await new Promise((r) => setTimeout(r, 10));
    expect(h.receipts).toMatchObject([{ requestId: res.headers.get("x-request-id"), valid: true, promptTokens: 30, outputTokens: 12 }]);
    expect(res.headers.get("x-aihub-adjusted")).toBeNull();
  });

  it("串流：事件原樣轉回，結尾的用量用來結算", async () => {
    const events = [
      { id: "s1", model: MODEL.id, choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "嗯" } }] },
      { id: "s1", model: MODEL.id, choices: [{ index: 0, delta: { content: "你好" } }] },
      { id: "s1", model: MODEL.id, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { id: "s1", model: MODEL.id, choices: [], usage: { prompt_tokens: 21, completion_tokens: 8 } },
    ];
    const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: [...events.map((e) => `data: ${JSON.stringify(e)}\n\n`), "data: [DONE]\n\n"], usage: [21, 8] }) });
    const res = await h.post(ask({ stream: true, stream_options: { include_usage: true } }));
    expect(res.headers.get("content-type")).toMatch(/event-stream/);
    const lines = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
    expect(lines.at(-1)).toBe("[DONE]");
    const parsed = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(parsed.every((p) => p.model === QWEN.model.id)).toBe(true);
    expect(parsed.map((p) => p.choices[0]?.delta?.content).filter(Boolean)).toEqual(["你好"]);
    expect(parsed.at(-1).usage).toMatchObject({ prompt_tokens: 21, completion_tokens: 8 });
    expect(h.jobs[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(await settled(h)).toMatchObject({ status: "ok", costMicro: 0n, promptTokens: 21, completionTokens: 8, finishReason: "stop" });
  });

  it("思考等級：指定的照送，xhigh 降為 high 並以標頭告知；OpenRouter 的 reasoning.effort 也認得", async () => {
    const h = await harness();
    expect((await h.post(ask({ reasoning_effort: "high" }))).headers.get("x-aihub-adjusted")).toBeNull();
    expect((await h.post(ask({ reasoning_effort: "off" }))).status).toBe(200);
    expect((await h.post(ask({ reasoning_effort: "none" }))).status).toBe(200);
    expect((await h.post(ask({ reasoning_effort: "medium" }))).headers.get("x-aihub-adjusted")).toBeNull();
    expect((await h.post(ask({ reasoning_effort: "xhigh" }))).headers.get("x-aihub-adjusted")).toBe("reasoning_effort");
    expect((await h.post(ask({ reasoning: { effort: "xhigh" } }))).headers.get("x-aihub-adjusted")).toBe("reasoning_effort");
    // Info: (20261219 - Luphia) 後端（Strata）的等級是 none、low、medium、high：off 改寫成 none
    expect(h.jobs.map((j) => j.body.reasoning_effort)).toEqual(["high", "none", "none", "medium", "high", "high"]);
    expect(h.jobs[5]!.body.reasoning).toBeUndefined();
  });

  it("輸出上限：指定的不超過模型上限；輸入加輸出超過上下文時調降；輸入本身放不下回 400", async () => {
    const h = await harness();
    await h.post(ask({ max_tokens: 500 }));
    await h.post(ask({ max_completion_tokens: 999_999 }));
    // Info: (20261219 - Luphia) 約 250,000 個輸入 token（每 2 個位元組算 1 個）
    const long = "a".repeat(500_000);
    const clamped = await h.post(ask({ messages: [{ role: "user", content: long }], max_tokens: 60_000 }));
    expect(clamped.headers.get("x-aihub-adjusted")).toBe("max_tokens");
    const auto = await h.post(ask({ messages: [{ role: "user", content: long }] }));
    expect(auto.headers.get("x-aihub-adjusted")).toBeNull();
    expect(h.jobs.map((j) => j.body.max_tokens).slice(0, 2)).toEqual([500, 65_536]);
    expect(h.jobs[2]!.body.max_tokens).toBe(h.jobs[3]!.body.max_tokens);
    expect(h.jobs[2]!.body.max_tokens).toBeLessThan(16_384);
    expect(h.jobs[2]!.body.max_tokens).toBeGreaterThan(0);
    expect(h.jobs.every((j) => j.body.max_completion_tokens === undefined)).toBe(true);
    const tooLong = await h.post(ask({ messages: [{ role: "user", content: "a".repeat(600_000) }] }));
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json() as any).error.message).toMatch(/context window is 262144/);
    expect(h.jobs).toHaveLength(4);
  });

  it("工具呼叫與 response_format 照相容路徑的規則送給節點", async () => {
    const h = await harness();
    const tools = [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: {} } } }];
    const res = await h.post(ask({ tools, tool_choice: "required", response_format: { type: "json_schema", json_schema: { name: "x", schema: { type: "object" } } } }));
    expect(h.jobs[0]!.body).toMatchObject({ tools, tool_choice: "required", response_format: { type: "json_schema" } });
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("tool_choice_failed");
  });
});

describe("對節點一律用串流", () => {
  it("忽略空白、角色和不合理的引擎耗時，保留實際的首段與首個工具事件", () => {
    const t: LocutusTiming = { lane: "batch", inputTokens: 175000, source: "strata" };
    observeLocutus(t, { choices: [{ delta: { role: "assistant", content: " " } }] }, 100);
    expect(t.firstOutputMs).toBeUndefined();
    observeLocutus(t, { choices: [{ delta: { reasoning: "先計算" } }] }, 450);
    expect(t.firstVisibleMs).toBeUndefined();
    observeLocutus(t, { choices: [{ delta: { tool_calls: [{ index: 0 }] } }] }, 700);
    observeLocutus(t, { choices: [{ delta: { content: "收到" } }], timings: { predicted_ms: -1, prompt_ms: null, cache_n: 175001 } }, 800);
    expect(t).toMatchObject({ firstOutputMs: 450, firstVisibleMs: 700 });
    expect(t.decodeMs).toBeUndefined();
    expect(t.prefillMs).toBeUndefined();
    expect(t.cachedTokens).toBeUndefined();
    observeLocutus(t, { usage: { completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 6 } },
      timings: { predicted_ms: 100, prompt_ms: 0, cache_n: 175000 } }, 810);
    expect(t).toMatchObject({ decodeMs: 100, prefillMs: 0, cachedTokens: 175000 });
    expect(t.reasoningTokens).toBeUndefined();
  });

  const sse = (events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
  /** Info: (20261219 - Luphia) 把文字切成固定長度的片段：事件會被切在訊框中間 */
  const pieces = (text: string, size: number) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));
  const EVENTS = [
    { id: "s9", created: 1797000000, model: MODEL.id, choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "先想" } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: { reasoning_content: "一下" } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: { content: "查詢" } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: { content: "天氣" } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":' } }] } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"台北"}' } }] } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_2", type: "function", function: { name: "get_time", arguments: "{}" } }] } }] },
    { id: "s9", model: MODEL.id, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { id: "s9", model: MODEL.id, choices: [], usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 } },
    "[DONE]",
  ];

  // Info: (20270101 - Luphia) 以 l010 驗收條件覆蓋能力不足、分段工具、驗證失敗及失敗時的收費行為。
  const deepseek = { ...QWEN, model: { ...QWEN.model, id: "locutus/deepseek-v4.1-flash-1214", upstreamId: "deepseek-v4.1-flash-1214" } };
  const tools = ["get_weather", "get_time"].map((name) => ({ type: "function", function: { name, parameters: { type: "object" } } }));
  const named = { type: "function", function: { name: "get_weather" } };
  const strict = (field: object) => ({ type: "json_schema", json_schema: { name: "count", strict: true,
    schema: { type: "object", properties: { count: field }, required: ["count"], additionalProperties: false } } });

  it.each([false, true])("分詞與工作使用相同模板，串流 %s 記錄引擎分段時間與實際輸出", async (stream) => {
    const seen: Frame[] = [];
    const events = [...EVENTS.slice(0, 7),
      { ...EVENTS[7] as object, timings: { prompt_ms: 12.7, predicted_ms: 234.9, wrapup_ms: 8.5, cache_n: 4, predicted_per_second: 100.1 } },
      { choices: [], usage: { prompt_tokens: 40, completion_tokens: 25, completion_tokens_details: { reasoning_tokens: 6 } } },
      "[DONE]"];
    const h = await harness({
      target: deepseek, tokenize: (v) => { seen.push(v); return { count: 40 }; },
      backend: () => ({ type: "text/event-stream", chunks: pieces(sse(events), 27), usage: [40, 25] }),
    });
    const res = await h.post(ask({ model: deepseek.model.id, tools, stream }));
    await res.text();
    expect(res.status).toBe(200);
    expect(seen).toEqual([h.jobs[0]?.body]);
    expect(seen[0]).toMatchObject({ model: deepseek.model.upstreamId, stream: true, reasoning_effort: "low", tools });
    expect(res.headers.get("x-aihub-locutus-tokenizer")).toBe("strata");
    expect(res.headers.get("x-aihub-locutus-queue")).toBe("interactive");
    expect(res.headers.get("x-aihub-input-tokens")).toBe("40");
    expect(res.headers.get("x-aihub-queue-ms")).toMatch(/^\d+$/);
    const { locutusTiming: t } = await settled(h);
    expect(t).toMatchObject({ source: "strata", inputTokens: 40, lane: "interactive", queueMs: expect.any(Number),
      tokenizeMs: expect.any(Number), dispatchedMs: expect.any(Number), firstOutputMs: expect.any(Number),
      firstVisibleMs: expect.any(Number), prefillMs: 12.7, decodeMs: 234.9, cachedTokens: 4,
      wrapupMs: 8.5, reasoningTokens: 6, decodeTokensPerSecond: 100.1 });
    expect(t!.firstVisibleMs!).toBeGreaterThanOrEqual(t!.firstOutputMs!);
    expect(JSON.stringify(t)).not.toMatch(/查詢|想一下|get_weather|台北/);
  });

  it("開啟嚴格輸出後再分詞。高密度台帳 260521 tokens 留給輸出 1615，滿窗在預扣前拒絕", async () => {
    const seen: Frame[] = [];
    let count = 260521;
    const response_format = strict({ type: "integer" });
    const h = await harness({ target: deepseek, tokenize: (v) => { seen.push(v); return { count }; } });
    const post = () => h.post(ask({ model: deepseek.model.id, response_format }));
    const res = await post();
    expect(res.headers.get("x-aihub-adjusted")).toBe("max_tokens");
    expect(res.headers.get("x-aihub-max-tokens")).toBe("1615");
    expect(res.headers.get("x-aihub-locutus-queue")).toBe("batch");
    expect(h.jobs[0]?.body).toMatchObject({ ...seen[0], max_tokens: 1615, reasoning_effort: "none", response_format });
    count = 262135;
    expect((await post()).headers.get("x-aihub-max-tokens")).toBe("1");
    count++;
    const error = await post();
    expect(error.status).toBe(400);
    expect((await error.json() as any).error).toMatchObject({ code: "context_length_exceeded" });
    expect(h.begun).toHaveLength(2);
    expect(h.jobs).toHaveLength(2);
  });

  it("以計數覆蓋偏高的位元組估算，128K 恰能即時派送，超過時不能冒用即時優先權", async () => {
    let count = 131072;
    const h = await harness({ tokenize: () => ({ count }) });
    const post = (mode: string) => h.post(ask({ messages: [{ role: "user", content: "a".repeat(600_000) }] }),
      internal.key, "/v1/chat/completions", { "x-aihub-locutus-queue": mode });
    expect((await post("auto")).headers.get("x-aihub-locutus-queue")).toBe("interactive");
    expect((await post("batch")).headers.get("x-aihub-locutus-queue")).toBe("batch");
    count++;
    expect((await post("auto")).headers.get("x-aihub-locutus-queue")).toBe("batch");
    expect((await post("interactive")).status).toBe(400);
    expect((await post("unknown")).status).toBe(400);
    expect(h.jobs).toHaveLength(3);
  });

  it("即時等待逾時與排隊中取消不執行推理，釋放預扣並保存分流與等待時間", async () => {
    const h = await harness({ slots: 1, tokenize: () => ({ count: 12 }), backend: () => null });
    const running = h.post(ask());
    for (let i = 0; i < 100 && !h.jobs.length; i++) await new Promise((r) => setTimeout(r, 5));
    const quick = await h.post(ask(), internal.key, "/v1/chat/completions", { "x-aihub-locutus-max-wait-ms": "10" });
    expect(quick.status).toBe(503);
    expect(quick.headers.get("retry-after")).toBe("10");
    expect((await quick.json() as any).error.code).toBe("locutus_queue_timeout");
    expect(await settled(h)).toMatchObject({ status: "error", costMicro: 0n, promptTokens: 0,
      errorCode: "locutus_queue_timeout", locutusTiming: { lane: "interactive", queueMs: expect.any(Number) } });
    expect(h.finished[0]?.locutusTiming?.dispatchedMs).toBeUndefined();
    const ac = new AbortController();
    const queued = h.post(ask(), internal.key, "/v1/chat/completions", {}, ac.signal);
    for (let i = 0; i < 100 && h.hub.status()[0]?.inFlight !== 2; i++) await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    expect((await queued).status).toBe(499);
    expect(await settled(h, 2)).toMatchObject({ status: "aborted", costMicro: 0n });
    expect(h.jobs).toHaveLength(1);
    expect(h.cancels).toHaveLength(0);
    h.session!.closed();
    await running;
  });

  it("失敗的分詞不降級也不預扣，公開金鑰不能觸發分詞，後端錯誤內容不外洩", async () => {
    let calls = 0;
    const h = await harness({ tokenize: () => ({ t: "fail", status: ++calls === 1 ? 503 : 400, message: "private request here" }) });
    expect((await h.post(ask(), user.key)).status).toBe(404);
    expect(calls).toBe(0);
    const unavailable = await h.post(ask());
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("retry-after")).toBe("10");
    expect(await unavailable.text()).not.toContain("private request");
    const invalid = await h.post(ask());
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain("private request");
    expect(h.begun).toHaveLength(0);
    expect(h.jobs).toHaveLength(0);
  });

  it("未驗證節點不得默默移除嚴格輸出或降級強制選擇，非嚴格降級附標頭", async () => {
    const target: ResolvedModel = { ...QWEN, model: { ...QWEN.model, capabilities: { ...DEFAULT_CAPABILITIES, toolChoice: "auto", responseFormat: "none", parallelToolCalls: false } } };
    const h = await harness({ target });
    for (const options of [
      { response_format: strict({ type: "integer" }) }, { tools, tool_choice: "required" }, { tools, tool_choice: named },
      { tools, tool_choice: "any" }, { functions: tools.map((t) => t.function), function_call: { name: "get_time" } },
      { tools, parallel_tool_calls: true },
    ]) expect((await h.post(ask(options))).status).toBe(400);
    expect(h.jobs).toHaveLength(0);
    expect(h.begun).toHaveLength(0);
    const weak = strict({ type: "integer" });
    weak.json_schema.strict = false;
    expect((await h.post(ask({ response_format: weak }))).headers.get("x-aihub-adjusted")).toBe("response_format");
    const plain = await harness({ target: { ...QWEN, model: { ...QWEN.model, capabilities: undefined } } });
    expect((await plain.post(ask({ response_format: strict({}) }))).status).toBe(400);
    const limited = await harness({ target: { ...QWEN, model: { ...QWEN.model, capabilities: { ...DEFAULT_CAPABILITIES, toolChoice: "required" } } } });
    expect((await limited.post(ask({ tools, tool_choice: named }))).status).toBe(400);
  });

  it("拒絕不存在的指定工具、缺失 tools 及錯誤的 strict 類型，不占用節點", async () => {
    const h = await harness();
    for (const options of [
      { tool_choice: "required" }, { tools: [], tool_choice: named }, { tools, tool_choice: { name: "missing" } },
      { tools: [{ type: "function", function: {} }], tool_choice: "required" },
      { response_format: { type: "json_schema", json_schema: { strict: "true", name: "x", schema: {} } } },
      { tools, tool_choice: { ...named, type: "other" } },
      { tools: [tools[0], tools[0]], tool_choice: named },
      { tools, parallel_tool_calls: "false" },
    ]) expect((await h.post(ask(options))).status).toBe(400);
    expect(h.jobs).toHaveLength(0);
    expect(h.begun).toHaveLength(0);
  });

  it("DeepSeek 清單明列能力，嚴格輸出保留原始結構與顯式推理等級", async () => {
    const response_format = strict({ type: "integer", enum: [23] });
    const h = await harness({ target: deepseek, backend: () => ({ chunks: [JSON.stringify({ ...COMPLETION, choices: [{ message: { role: "assistant", content: '{"count":23}' }, finish_reason: "stop" }] })] }) });
    const listing = await h.app.request("/v1/models", { headers: { authorization: `Bearer ${internal.key}` } });
    const m = (await listing.json() as any).data.find((item: any) => item.id === deepseek.model.id);
    expect(m.capabilities).toEqual({ tools: true, parallel_tool_calls: true, tool_choice: "any", reasoning: true, response_format: "json_schema" });
    expect(m.supported_parameters).toEqual(expect.arrayContaining(["structured_outputs", "reasoning_effort", "parallel_tool_calls"]));
    for (const options of [{ response_format }, { response_format, reasoning: { effort: "medium" } }, {},
      { response_format, reasoning: { enabled: true } }, { include_reasoning: false }]) {
      const res = await h.post(ask({ model: deepseek.model.id, ...options }));
      expect(res.status).toBe(200);
    }
    expect(h.jobs[0]?.body.response_format).toEqual(response_format);
    expect(h.jobs[0]?.body.messages).toHaveLength(1);
    expect(h.jobs.map((j) => j.body.reasoning_effort)).toEqual(["none", "medium", "low", "low", "none"]);
  });

  it("語法錯誤保留 400，無解條件保留 502 與 SSE 錯誤碼，不洩漏產生內容", async () => {
    const h = await harness({ target: deepseek, backend: (body) => body.response_format.json_schema.schema.properties.count.type === "not_a_type"
      ? { status: 400, chunks: [JSON.stringify({ error: { type: "invalid_request_error", message: "invalid response_format schema" } })] }
      : { type: "text/event-stream", chunks: pieces(sse([{ error: { type: "server_error", code: "structured_output_failed", message: "private output" } }, "[DONE]"]), 19) } });
    const bad = await h.post(ask({ model: deepseek.model.id, response_format: strict({ type: "not_a_type" }) }));
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("invalid response_format schema");
    for (const stream of [false,true]) {
      const res = await h.post(ask({ model: deepseek.model.id, stream, response_format: strict({ type: "integer", minimum: 9, maximum: 3 }) }));
      expect(res.status).toBe(stream ? 200 : 502);
      const text = await res.text();
      expect(text).toContain("structured_output_failed");
      expect(text).toContain("conflicting constraints");
      expect(text).not.toMatch(/private output|\[DONE\]/);
    }
    expect(await settled(h, 3)).toMatchObject({ status: "error", errorCode: "structured_output_failed", costMicro: 0n });
  });

  it.each([false, true])("強制選擇只送合規的工具，支援分段參數及平行呼叫 stream=%s", async (stream) => {
    const h = await harness({ target: deepseek, backend: () => ({ type: "text/event-stream", chunks: pieces(sse(EVENTS), 23), usage: [40,25] }) });
    const res = await h.post(ask({ model: deepseek.model.id, stream, tools, tool_choice: "required", parallel_tool_calls: true }));
    expect(res.status).toBe(200);
    const actual = await res.text();
    expect(actual).toContain("get_weather");
    expect(actual).toContain("get_time");
    expect(h.jobs[0]?.body).toMatchObject({ tool_choice: "required", parallel_tool_calls: true, reasoning_effort: "none" });
    const rejected = await h.post(ask({ model: deepseek.model.id, stream, tools, tool_choice: named, reasoning_effort: "high" }));
    expect(h.jobs[1]?.body).toMatchObject({ tool_choice: named, reasoning_effort: "high" });
    expect(rejected.status).toBe(stream ? 200 : 502);
    const text = await rejected.text();
    expect(text).toContain("tool_choice_failed");
    expect(text).not.toMatch(/get_time|call_1|\[DONE\]/);
    expect(await settled(h,2)).toMatchObject({ status: "error", errorCode: "tool_choice_failed" });
  });

  it.each([false, true])("節點效能紀錄只包含時序和用量，不把心跳視為輸出 stream=%s", async (stream) => {
    const empty = [{ choices: [{ index: 0, delta: { role: "assistant", content: "" } }] }, EVENTS[7], EVENTS[8], "[DONE]"];
    let next = EVENTS as unknown[];
    const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: [": heartbeat\n\n", sse(next)] }) });
    await (await h.post(ask({ stream }))).text();
    const log = h.logs[0]!;
    expect(log.locutusFirstOutputMs).toEqual(expect.any(Number));
    expect(log.locutusFirstOutputMs).toBeLessThanOrEqual(log.latencyMs as number);
    const ms = log.latencyMs as number;
    expect(log.locutusEndToEndTokensPerSecond).toEqual(ms ? Math.round(25 * 100_000 / ms) / 100 : null);
    expect(JSON.stringify(log)).not.toMatch(/查詢|想一下|get_weather|台北/);
    next = empty;
    await (await h.post(ask({ stream }))).text();
    expect(h.logs[1]!.locutusFirstOutputMs).toBeNull();
  });

  it("指定工具不得夾帶額外回答、錯誤索引或重複的呼叫 ID", async () => {
    const call = { id: "call_1", index: 1, type: "function", function: { name: "get_weather", arguments: "{}" } };
    for (const extra of [
      [{ index: 0, delta: {} }, { index: 1, delta: { tool_calls: [call] } }],
      [{ index: 0, delta: { tool_calls: [{ ...call, index: -1 }] } }],
      [{ index: 0, delta: { tool_calls: [call] } }],
    ]) {
      const events = [...EVENTS.slice(0, 6), { choices: extra }, ...EVENTS.slice(7)];
      const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: [sse(events)] }) });
      const res = await h.post(ask({ stream: true, tools, tool_choice: named }));
      const text = await res.text();
      expect(text).toContain("tool_choice_failed");
      expect(text).not.toMatch(/call_1|天氣|\[DONE\]/);
      expect(await settled(h)).toMatchObject({ status: "error", errorCode: "tool_choice_failed" });
    }
  });

  it("指定單一工具可成功，純文字或不完整參數不視為完成", async () => {
    const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: [sse(EVENTS.filter((_, index) => index !== 6))] }) });
    const res = await h.post(ask({ tools, tool_choice: named, parallel_tool_calls: false }));
    expect(res.status).toBe(200);
    expect(h.jobs[0]!.body.tool_choice).toEqual(named);
    const plain = await harness();
    expect((await plain.post(ask({ tools, tool_choice: "required" }))).status).toBe(502);
    const partial = await harness({ backend: () => ({ type: "text/event-stream", chunks: [sse(EVENTS.filter((_, index) => index !== 5 && index !== 6))] }) });
    expect((await partial.post(ask({ tools, tool_choice: named }))).status).toBe(502);
  });

  it("呼叫端要非串流：送給節點的是串流請求，回應由閘道組回完整的一個", async () => {
    const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: pieces(sse(EVENTS), 37), usage: [40, 25] }) });
    const res = await h.post(ask({ tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object" } } }, { type: "function", function: { name: "get_time", parameters: { type: "object" } } }] }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/json/);
    expect(h.jobs[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      object: "chat.completion",
      model: QWEN.model.id,
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: { role: "assistant", content: "查詢天氣", reasoning_content: "先想一下", tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"台北"}' } }, { id: "call_2", function: { name: "get_time", arguments: "{}" } }] },
        },
      ],
      usage: { prompt_tokens: 40, completion_tokens: 25 },
    });
    expect(await settled(h)).toMatchObject({ status: "ok", promptTokens: 40, completionTokens: 25, finishReason: "tool_calls" });
    await new Promise((r) => setTimeout(r, 10));
    expect(h.receipts).toMatchObject([{ valid: true, promptTokens: 40, outputTokens: 25 }]);
  });

  it("呼叫端要串流：事件被切在訊框中間也能正確轉送", async () => {
    const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: pieces(sse(EVENTS), 23), usage: [40, 25] }) });
    const res = await h.post(ask({ stream: true }));
    const lines = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
    expect(lines.at(-1)).toBe("[DONE]");
    const parsed = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(parsed.map((p) => p.choices[0]?.delta?.content ?? "").join("")).toBe("查詢天氣");
    expect(parsed.map((p) => p.choices[0]?.delta?.reasoning_content ?? "").join("")).toBe("先想一下");
    expect(parsed.flatMap((p) => p.choices[0]?.delta?.tool_calls ?? []).map((t: any) => t.function?.arguments ?? "").join("")).toBe('{"city":"台北"}{}');
    expect(await settled(h)).toMatchObject({ status: "ok", promptTokens: 40, completionTokens: 25 });
  });

  it("只有文字、沒有工具呼叫的非串流回應", async () => {
    const h = await harness({ backend: () => ({ type: "text/event-stream", chunks: [sse([EVENTS[2], EVENTS[3], { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, EVENTS[8], "[DONE]"])], usage: [40, 25] }) });
    const body = (await (await h.post(ask())).json()) as any;
    expect(body.choices[0]).toEqual({ index: 0, message: { role: "assistant", content: "查詢天氣" }, finish_reason: "stop" });
  });

  it("非串流：節點的串流沒有正常結束或帶錯誤事件時回錯誤，不把半個回答當成完整的", async () => {
    const cut = await harness({ backend: () => ({ type: "text/event-stream", chunks: [sse(EVENTS.slice(0, 4))] }) });
    const r1 = await cut.post(ask());
    expect(r1.status).toBeGreaterThanOrEqual(500);
    expect(await settled(cut)).toMatchObject({ status: "error", costMicro: 0n });
    const bad = await harness({ backend: () => ({ type: "text/event-stream", chunks: [sse([EVENTS[2], { error: { type: "server_error", message: "out of memory" } }])] }) });
    const r2 = await bad.post(ask());
    expect(r2.status).toBeGreaterThanOrEqual(500);
    expect(await settled(bad)).toMatchObject({ status: "error" });
  });

  it("非串流：後端沒照做、回了一般的 JSON 時原樣使用", async () => {
    const h = await harness();
    const body = (await (await h.post(ask())).json()) as any;
    expect(body.choices[0].message.content).toBe("你好");
  });
});

describe("節點不可用", () => {
  it("沒有節點連線：503，請求記為失敗、不收費", async () => {
    const h = await harness({ node: false });
    const res = await h.post(ask());
    expect(res.status).toBe(503);
    expect((await res.json() as any).error).toMatchObject({ type: "upstream_error", code: "locutus_unavailable", message: `no Locutus node serving ${MODEL.id} is connected` });
    expect(await settled(h)).toMatchObject({ status: "error", costMicro: 0n, errorCode: "locutus_unavailable" });
  });

  it("節點都滿：503 並附 Retry-After", async () => {
    const h = await harness({ backend: () => null, slots: 1 });
    for (let i = 0; i < 4; i++) void h.post(ask());
    for (let i = 0; i < 200 && h.hub.status()[0]?.inFlight !== 4; i++) await new Promise((r) => setTimeout(r, 5));
    const res = await h.post(ask());
    expect(res.status).toBe(503);
    expect(await listed(h.app)).not.toContain(QWEN.model.id);
    expect(res.headers.get("retry-after")).toBe("10");
    expect((await res.json() as any).error.code).toBe("locutus_busy");
    h.session!.closed();
  });

  it("節點在回應之前失敗或斷線：503", async () => {
    const h = await harness({ backend: () => ({ fail: [404, "this node does not serve x"] }) });
    const res = await h.post(ask());
    expect(res.status).toBe(503);
    expect((await res.json() as any).error).toMatchObject({ code: "locutus_node_error", message: "this node does not serve x" });
    const h2 = await harness({ backend: () => null });
    const pending = h2.post(ask());
    for (let i = 0; i < 200 && h2.jobs.length < 1; i++) await new Promise((r) => setTimeout(r, 5));
    h2.session!.closed();
    expect((await (await pending).json() as any).error.code).toBe("locutus_unlinked");
  });

  it("後端回錯誤狀態：照上游錯誤的規則轉述", async () => {
    const h = await harness({ backend: () => ({ status: 400, chunks: [JSON.stringify({ error: { type: "invalid_request_error", message: "bad reasoning_effort" } })] }) });
    const res = await h.post(ask({ reasoning_effort: "weird" }));
    expect(res.status).toBe(400);
    expect((await res.json() as any).error.message).toBe("bad reasoning_effort");
  });

  it("沒有接上集線器的閘道：503 provider_unavailable", async () => {
    const h = await harness({ dispatch: false });
    const res = await h.post(ask());
    expect(res.status).toBe(503);
    expect((await res.json() as any).error.code).toBe("provider_unavailable");
  });

  it("串流途中節點斷線：已送出的內容保留，以錯誤事件結束", async () => {
    let drop = () => {};
    const h = await harness({
      backend: (_, job) => {
        queueMicrotask(() => {
          h.session!.message(JSON.stringify({ t: "head", id: job.id, status: 200, type: "text/event-stream" }));
          h.session!.message(JSON.stringify({ t: "data", id: job.id, chunk: `data: ${JSON.stringify({ id: "s", choices: [{ index: 0, delta: { content: "半" } }] })}\n\n` }));
          drop = () => h.session!.closed();
        });
        return null;
      },
    });
    const res = await h.post(ask({ stream: true }));
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("半");
    drop();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain("upstream_stream_interrupted");
    expect(rest).not.toContain("[DONE]");
    expect(await settled(h)).toMatchObject({ status: "error", errorCode: "upstream_stream_interrupted", costMicro: 0n });
  });

  it("串流途中呼叫端離開：通知節點停止，請求記為中止", async () => {
    const h = await harness({
      backend: (_, job) => {
        queueMicrotask(() => {
          h.session!.message(JSON.stringify({ t: "head", id: job.id, status: 200, type: "text/event-stream" }));
          h.session!.message(JSON.stringify({ t: "data", id: job.id, chunk: `data: ${JSON.stringify({ id: "s", choices: [{ index: 0, delta: { content: "半" } }] })}\n\n` }));
        });
        return null;
      },
    });
    const res = await h.post(ask({ stream: true }));
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(await settled(h)).toMatchObject({ status: "aborted", costMicro: 0n });
    expect(h.cancels).toEqual([h.jobs[0]!.frame.id]);
    expect(h.hub.status()[0]!.inFlight).toBe(0);
  });
});

describe("內部服務的分詞預檢", () => {
  it("逐一回傳實際長度、預留、可用輸出與分流，不預扣、不推理、不傳回 token ID", async () => {
    let count = 260521;
    const h = await harness({ tokenize: () => ({ count, tokens: [3, 4] }) });
    const check = () => h.post(ask(), internal.key, "/v1/tokenize");
    const res = await check();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ model: QWEN.model.id, count, tokenizer: "strata", max_model_len: 262144, reserved_tokens: 8,
      available_output_tokens: 1615, max_tokens: 1615, fits_input: true, queue: "batch" });
    count = 262150;
    expect(await (await check()).json()).toMatchObject({ count, fits_input: false, max_tokens: 0, available_output_tokens: 0 });
    expect(h.begun).toHaveLength(0);
    expect(h.jobs).toHaveLength(0);
    expect(h.receipts).toHaveLength(0);
    expect(h.hub.status()[0]).toMatchObject({ inFlight: 0, tokenizing: 0 });
  });

  it("無精確計數時拒絕預檢，舊節點的對話清楚標示估算來源", async () => {
    const h = await harness();
    expect((await h.post(ask(), internal.key, "/v1/tokenize")).status).toBe(503);
    expect((await h.post(ask(), user.key, "/v1/tokenize")).status).toBe(404);
    expect((await h.post(ask(), "invalid", "/v1/tokenize")).status).toBe(401);
    expect(h.begun).toHaveLength(0);
    const res = await h.post(ask());
    expect(res.status).toBe(200);
    expect(res.headers.get("x-aihub-locutus-tokenizer")).toBe("estimate");
    expect((await settled(h)).locutusTiming?.source).toBe("estimate");
  });

  it("不接受會使分詞模板和實際推理不一致的參數，或無效的等待上限", async () => {
    let calls = 0;
    const h = await harness({ tokenize: () => ({ count: ++calls }) });
    for (const path of ["/v1/chat/completions", "/v1/tokenize"]) {
      expect((await h.post(ask({ add_generation_prompt: false }), internal.key, path)).status).toBe(400);
      for (const val of ["-1", "600001", "1e2", "1.5"]) {
        expect((await h.post(ask(), internal.key, path, { "x-aihub-locutus-max-wait-ms": val })).status).toBe(400);
      }
    }
    expect(calls).toBe(0);
  });
});
