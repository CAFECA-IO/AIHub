import { newApiKey } from "@aihub/auth";
import { tier } from "@aihub/billing";
import type { BeginRequest, FinishRequest, ModelRow, ProviderRow } from "@aihub/db";
import { describe, expect, it } from "vitest";
import { createApp, type ApiKeyInfo } from "../app";
import { createCatalog, staticCatalog, type ResolvedModel } from "../catalog";
import { LocutusHub, type ReceiptRecord } from "./hub";
import { MODEL, testNode } from "./testnode";

const internal = newApiKey();
const user = newApiKey();
const FREE = tier({ input: "0", output: "0", cacheRead: "0", cacheWrite5m: "0", cacheWrite1h: "0" });
const QWEN: ResolvedModel = {
  model: { id: "locutus/qwen4-35b-a3b", provider: "locutus", upstreamId: MODEL.id, name: "Qwen4 35B A3B", contextWindow: 262_144, maxOutputTokens: 65_536, prices: [FREE] },
  kind: "locutus",
  internalOnly: true,
  baseUrl: "hub:",
  apiKey: "locutus",
  maxTokensParam: "max_tokens",
};
const COMPLETION = { id: "strata-1", object: "chat.completion", model: MODEL.id, choices: [{ index: 0, message: { role: "assistant", content: "你好", reasoning_content: "想一下" }, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } };
type Frame = Record<string, any>;
/** 假節點怎麼回應一個派單；回傳 null 表示不回應（讓請求懸著） */
type Backend = (body: any, job: Frame) => { status?: number; type?: string; chunks: string[]; usage?: [number, number] } | { fail: [number, string] } | null;

async function harness(o: { backend?: Backend; node?: boolean; slots?: number; dispatch?: boolean } = {}) {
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
          session!.message(JSON.stringify({ t: "end", id: f.id, receipt: await node.receipt(f.id, f.body, { prompt: r.usage?.[0] ?? 0, output: r.usage?.[1] ?? 0 }) }));
        });
      },
      close: () => {},
    });
    session.message(JSON.stringify(await node.hello(sent[0] as never, { slots: o.slots ?? 2 })));
    for (let i = 0; i < 100 && hub.status().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  }
  const begun: BeginRequest[] = [];
  const finished: FinishRequest[] = [];
  const keys: Record<string, ApiKeyInfo> = {
    [internal.hash]: { id: "ik1", account: "internal", name: "svc", keyPrefix: internal.prefix, limitMicro: null, internal: { budgetMicro: null } },
    [user.hash]: { id: "k1", account: "0xabc", name: "u", keyPrefix: user.prefix, limitMicro: null },
  };
  const app = createApp({
    findApiKey: async (hash) => keys[hash] ?? null,
    getBalanceMicro: async (k) => (k.internal ? null : 10_000_000n),
    chat: {
      catalog: staticCatalog({ apiKey: "sk-ant-test", baseUrl: "https://anthropic.test" }, [QWEN]),
      fetch: (async () => {
        throw new Error("a Locutus model must not be fetched over HTTP");
      }) as unknown as typeof fetch,
      locutus: o.dispatch === false ? undefined : (r) => hub.dispatch(r),
      begin: async (r) => (begun.push(r), { ok: true, requestId: `00000000-0000-4000-8000-00000000000${begun.length}` }),
      finish: async (f) => (finished.push(f), true),
    },
  });
  const post = (body: unknown, key = internal.key, path = "/v1/chat/completions") => app.request(path, { method: "POST", headers: { authorization: `Bearer ${key}`, "x-api-key": key, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { app, hub, post, jobs, cancels, begun, finished, receipts, session };
}
const ask = (over: Record<string, unknown> = {}) => ({ model: QWEN.model.id, messages: [{ role: "user", content: "hi" }], ...over });
const settled = async (h: { finished: FinishRequest[] }, n = 1) => {
  for (let i = 0; i < 200 && h.finished.length < n; i++) await new Promise((r) => setTimeout(r, 5));
  return h.finished[n - 1]!;
};

describe("只有內部金鑰可以呼叫", () => {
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

  it("資料庫的目錄：locutus 供應商不需要金鑰，模型標為僅限內部、不列出", async () => {
    const provider = { id: "locutus", name: "Locutus 節點", kind: "locutus", baseUrl: "hub:", maxTokensParam: "max_tokens", keyCipher: null, enabled: true } as ProviderRow;
    const row = { id: "locutus/qwen4-35b-a3b", providerId: "locutus", upstreamId: MODEL.id, name: "Qwen4", contextWindow: 262144, maxOutputTokens: 65536, prices: [{ minPromptTokens: 0, input: "0", output: "0", cacheRead: "0", cacheWrite5m: "0", cacheWrite1h: "0" }], enabled: true, capabilities: {} } as unknown as ModelRow;
    const catalog = createCatalog({ load: async () => ({ providers: [provider], models: [row] }), decrypt: () => "" });
    expect(await catalog.list()).toEqual([]);
    expect(await catalog.resolve("locutus/qwen4-35b-a3b")).toMatchObject({ kind: "locutus", internalOnly: true, apiKey: "locutus", model: { upstreamId: MODEL.id } });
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
    expect((await h.post(ask({ reasoning_effort: "xhigh" }))).headers.get("x-aihub-adjusted")).toBe("reasoning_effort");
    expect((await h.post(ask({ reasoning: { effort: "xhigh" } }))).headers.get("x-aihub-adjusted")).toBe("reasoning_effort");
    expect(h.jobs.map((j) => j.body.reasoning_effort)).toEqual(["high", "off", "high", "high"]);
    expect(h.jobs[3]!.body.reasoning).toBeUndefined();
  });

  it("輸出上限：指定的不超過模型上限；輸入加輸出超過上下文時調降；輸入本身放不下回 400", async () => {
    const h = await harness();
    await h.post(ask({ max_tokens: 500 }));
    await h.post(ask({ max_completion_tokens: 999_999 }));
    // 約 250,000 個輸入 token（每 2 個位元組算 1 個）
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
    await h.post(ask({ tools, tool_choice: "required", response_format: { type: "json_schema", json_schema: { name: "x", schema: { type: "object" } } } }));
    expect(h.jobs[0]!.body).toMatchObject({ tools, tool_choice: "required", response_format: { type: "json_schema" } });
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
    for (let i = 0; i < 200 && h.jobs.length < 4; i++) await new Promise((r) => setTimeout(r, 5));
    const res = await h.post(ask());
    expect(res.status).toBe(503);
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
