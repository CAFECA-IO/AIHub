import { newApiKey } from "@aihub/auth";
import type { BeginRequest, FinishRequest } from "@aihub/db";
import { describe, expect, it } from "vitest";
import { staticCatalog } from "./catalog";
import { createApp, type ApiKeyInfo } from "./app";

const issued = newApiKey();

function harness(o: { balanceMicro?: bigint; upstream?: (req: Request) => Response | Promise<Response> } = {}) {
  let balance = o.balanceMicro ?? 10_000_000n;
  const begun: BeginRequest[] = [];
  const finished: FinishRequest[] = [];
  const upstreamCalls: { url: string; headers: Headers; body: any }[] = [];
  const record: ApiKeyInfo = { id: "k1", account: "0xabc", name: "t", keyPrefix: issued.prefix, limitMicro: null };
  const app = createApp({
    findApiKey: async (hash) => (hash === issued.hash ? record : null),
    getBalanceMicro: async () => balance,
    chat: {
      catalog: staticCatalog({ apiKey: "sk-ant-test", baseUrl: "https://upstream.test" }),
      fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const req = new Request(input, init);
        upstreamCalls.push({ url: req.url, headers: req.headers, body: await req.clone().json() });
        return (o.upstream ?? (() => new Response(MESSAGE_TEXT, { headers: { "content-type": "application/json" } })))(req);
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
    },
  });
  const post = (body: unknown, headers: Record<string, string> = { "x-api-key": issued.key }, path = "/v1/messages") =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { post, begun, finished, upstreamCalls, balance: () => balance };
}

// Info: (20261219 - Luphia) 刻意保留不尋常的空白與欄位順序，用來確認回應是「原樣」轉回而不是重新組過
const MESSAGE_TEXT = `{"id":"msg_n1",  "type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[{"type":"thinking","thinking":"","signature":"c2ln"},{"type":"tool_use","id":"toolu_1","name":"get_weather","input":{"city":"台北"}}],"stop_reason":"tool_use","usage":{"input_tokens":200,"cache_read_input_tokens":1000,"cache_creation_input_tokens":400,"cache_creation":{"ephemeral_5m_input_tokens":400,"ephemeral_1h_input_tokens":0},"output_tokens":300}}`;

const TOOLS = [{ name: "get_weather", description: "查天氣", input_schema: { type: "object", properties: { city: { type: "string" } } } }];
const ask = (over: Record<string, unknown> = {}) => ({ model: "claude-sonnet-5-5", max_tokens: 2000, messages: [{ role: "user", content: "台北天氣？" }], ...over });
const errType = async (res: Response) => ((await res.json()) as { type: string; error: { type: string } }).error.type;

describe("POST /v1/messages", () => {
  it("接受 x-api-key 與 Bearer；沒有金鑰時回 Anthropic 格式的 401", async () => {
    const h = harness();
    expect((await h.post(ask())).status).toBe(200);
    expect((await h.post(ask(), { authorization: `Bearer ${issued.key}` })).status).toBe(200);
    const res = await h.post(ask(), {});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ type: "error", error: { type: "authentication_error", message: "Invalid or missing API key." } });
  });

  it("請求原樣直通（工具、思考、快取設定），只換模型代號與金鑰", async () => {
    const h = harness();
    const body = ask({
      model: "anthropic/claude-sonnet-5-5",
      system: [{ type: "text", text: "規則", cache_control: { type: "ephemeral" } }],
      tools: TOOLS,
      tool_choice: { type: "auto" },
      thinking: { type: "adaptive", display: "summarized" },
      messages: [
        { role: "user", content: "台北天氣？" },
        { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "c2ln" }, { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "台北" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "晴" }] },
      ],
    });
    await h.post(body, { "x-api-key": issued.key, "anthropic-version": "2023-06-01", "anthropic-beta": "some-beta-2026" });
    const call = h.upstreamCalls[0]!;
    expect(call.url).toBe("https://upstream.test/v1/messages");
    expect(call.body).toEqual({ ...body, model: "claude-sonnet-5-5" });
    expect(call.headers.get("x-api-key")).toBe("sk-ant-test");
    expect(call.headers.get("anthropic-beta")).toBe("some-beta-2026");
  });

  it("回應原樣轉回，並依快取讀寫的單價結算", async () => {
    const h = harness();
    const res = await h.post(ask({ tools: TOOLS }));
    expect(await res.text()).toBe(MESSAGE_TEXT);
    expect(res.headers.get("x-request-id")).toBe("req-1");
    // Info: (20261219 - Luphia) Sonnet：200×$2 + 1,000×$0.10 + 400×$2.50 + 300×$10（每百萬）= 400 + 100 + 1,000 + 3,000 micro-USD
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 4_500n, promptTokens: 1600, completionTokens: 300, cacheReadTokens: 1000, cacheWriteTokens: 400, upstreamId: "msg_n1" });
    expect(h.balance()).toBe(10_000_000n - 4_500n);
  });

  it("擋下未計價的選項與伺服器端工具，不預扣也不呼叫上游", async () => {
    const h = harness();
    for (const body of [ask({ speed: "fast" }), ask({ inference_geo: "us" }), ask({ tools: [{ type: "web_search_20260209", name: "web_search" }] }), ask({ max_tokens: undefined })]) {
      const res = await h.post(body);
      expect([res.status, await errType(res)]).toEqual([400, "invalid_request_error"]);
    }
    const unknown = await h.post(ask({ model: "claude-2" }));
    expect([unknown.status, await errType(unknown)]).toEqual([404, "not_found_error"]);
    expect(h.begun).toHaveLength(0);
    expect(h.upstreamCalls).toHaveLength(0);
  });

  it("使用提示快取的請求以較高的快取寫入單價預扣", async () => {
    const plain = harness();
    const cached = harness();
    const text = "x".repeat(40_000);
    await plain.post(ask({ system: text }));
    await cached.post(ask({ system: [{ type: "text", text, cache_control: { type: "ephemeral", ttl: "1h" } }] }));
    expect(cached.begun[0]!.reserveMicro).toBeGreaterThan(plain.begun[0]!.reserveMicro);
  });

  it("額度不足回 402 billing_error", async () => {
    const h = harness({ balanceMicro: 100n });
    const res = await h.post(ask());
    expect(res.status).toBe(402);
    const body = (await res.json()) as { error: { type: string; deposit: { info: string } } };
    expect(body.error.type).toBe("billing_error");
    expect(body.error.deposit.info).toBe("/v1/deposit");
    expect(h.upstreamCalls).toHaveLength(0);
  });

  it("上游的請求錯誤原樣轉述且不收費；認證錯誤不外洩", async () => {
    const bad = harness({ upstream: () => Response.json({ type: "error", error: { type: "invalid_request_error", message: "messages.1: thinking blocks must be passed back" } }, { status: 400 }) });
    const res = await bad.post(ask());
    expect(await res.json()).toEqual({ type: "error", error: { type: "invalid_request_error", message: "messages.1: thinking blocks must be passed back" } });
    expect(bad.balance()).toBe(10_000_000n);

    const auth = harness({ upstream: () => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key sk-ant-…" } }, { status: 401 }) });
    const r2 = await auth.post(ask());
    expect(r2.status).toBe(502);
    expect(JSON.stringify(await r2.json())).not.toContain("sk-ant");

    const overloaded = harness({ upstream: () => Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529 }) });
    expect((await overloaded.post(ask())).status).toBe(529);
    expect(overloaded.finished[0]!.costMicro).toBe(0n);
  });

  it("串流：位元組原樣轉給呼叫端，依結尾回報的用量結算", async () => {
    const raw = [
      { type: "message_start", message: { id: "msg_s", usage: { input_tokens: 1000, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "c2ln" } },
      { type: "ping" },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_weather", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"city":"台北"}' } },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 500 } },
      { type: "message_stop" },
    ]
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join("");
    const h = harness({ upstream: () => new Response(raw, { headers: { "content-type": "text/event-stream" } }) });
    const res = await h.post(ask({ stream: true, tools: TOOLS }));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toBe(raw);
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 7_000n, promptTokens: 1000, completionTokens: 500, upstreamId: "msg_s" });
  });

  it("串流中上游回報錯誤：以已知用量結算，狀態為失敗", async () => {
    const raw = [
      { type: "message_start", message: { id: "msg_e", usage: { input_tokens: 1000, output_tokens: 1 } } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "abcdef" } },
      { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
    ]
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join("");
    const h = harness({ upstream: () => new Response(raw, { headers: { "content-type": "text/event-stream" } }) });
    expect(await (await h.post(ask({ stream: true }))).text()).toBe(raw);
    // Info: (20261219 - Luphia) 輸入 1,000×$2 + 輸出估 3 個 token×$10 = 2,030 micro-USD
    expect(h.finished[0]).toMatchObject({ status: "error", errorCode: "overloaded_error", costMicro: 2_030n });
  });
});

describe("上游錯誤（Messages）", () => {
  it("上游帳戶餘額不足回 503 api_error，不轉述原文，不收費", async () => {
    for (const [status, error] of [
      [400, { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." }],
      [402, { type: "billing_error", message: "billing problem" }],
    ] as const) {
      const h = harness({ upstream: () => Response.json({ type: "error", error }, { status }) });
      const res = await h.post(ask());
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { type: string; message: string } };
      expect(body.error.type).toBe("api_error");
      expect(body.error.message).not.toContain(error.message);
      expect(h.finished[0]!.costMicro).toBe(0n);
      expect(h.finished[0]!.errorCode).toBe("upstream_quota_exhausted");
    }
  });

  it("一般的 400 仍原樣轉述", async () => {
    const h = harness({ upstream: () => Response.json({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long" } }, { status: 400 }) });
    const res = await h.post(ask());
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe("prompt is too long");
  });

  it("過載時回 529 並轉發 Retry-After", async () => {
    const h = harness({ upstream: () => Response.json({ type: "error", error: { type: "overloaded_error", message: "busy" } }, { status: 529, headers: { "retry-after": "5" } }) });
    const res = await h.post(ask());
    expect(res.status).toBe(529);
    expect(res.headers.get("retry-after")).toBe("5");
  });
});

describe("POST /v1/messages/count_tokens", () => {
  it("只轉發與提示有關的欄位，不計費", async () => {
    const h = harness({ upstream: () => Response.json({ input_tokens: 42 }) });
    const res = await h.post(ask({ max_tokens: 100, stream: true, tools: TOOLS, metadata: { user_id: "u" } }), { "x-api-key": issued.key }, "/v1/messages/count_tokens");
    expect(await res.json()).toEqual({ input_tokens: 42 });
    const call = h.upstreamCalls[0]!;
    expect(call.url).toBe("https://upstream.test/v1/messages/count_tokens");
    expect(Object.keys(call.body).sort()).toEqual(["messages", "model", "tools"]);
    expect(h.begun).toHaveLength(0);
  });

  it("同樣需要金鑰，也同樣擋下不支援的欄位", async () => {
    const h = harness();
    expect((await h.post(ask(), {}, "/v1/messages/count_tokens")).status).toBe(401);
    expect((await h.post(ask({ speed: "fast" }), { "x-api-key": issued.key }, "/v1/messages/count_tokens")).status).toBe(400);
  });
});

describe("2026-12-13 異常回報的修正", () => {
  const tools = [{ name: "emit", description: "x", input_schema: { type: "object", properties: {} } }];
  it("Opus 不接受強制呼叫工具：tool_choice 改成 auto，標頭列出調整", async () => {
    const h = harness();
    const res = await h.post({ model: "anthropic/claude-opus-5-5", max_tokens: 2000, system: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }], tools, tool_choice: { type: "tool", name: "emit", disable_parallel_tool_use: true }, messages: [{ role: "user", content: "hi" }] });
    expect(res.status).toBe(200);
    expect(h.upstreamCalls[0]!.body.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(res.headers.get("x-aihub-adjusted")).toBe("tool_choice");
    expect(res.headers.get("x-request-id")).toBe("req-1");
  });
  it("Haiku 可以強制：原樣轉發", async () => {
    const h = harness();
    const res = await h.post({ model: "claude-haiku-5-5", max_tokens: 100, tools, tool_choice: { type: "tool", name: "emit" }, messages: [{ role: "user", content: "hi" }] });
    expect(h.upstreamCalls[0]!.body.tool_choice).toEqual({ type: "tool", name: "emit" });
    expect(res.headers.get("x-aihub-adjusted")).toBeNull();
  });
  it("預扣前就結束的錯誤回應也帶 x-request-id", async () => {
    const h = harness();
    const unauth = await h.post({ model: "claude-haiku-5-5", max_tokens: 1, messages: [] }, { "x-api-key": "nope" });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const bad = await h.post({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "x" }] });
    expect(bad.status).toBe(400);
    expect(bad.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const poor = harness({ balanceMicro: 0n });
    const r402 = await poor.post({ model: "claude-haiku-5-5", max_tokens: 100, messages: [{ role: "user", content: "x" }] });
    expect(r402.status).toBe(402);
    expect(r402.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("結束原因記到請求紀錄", () => {
  it("非串流：只有思考、沒有文字的 end_turn 記為 empty", async () => {
    const h = harness({ upstream: () => Response.json({ id: "m", content: [{ type: "thinking", thinking: "", signature: "S" }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 12 } }) });
    await h.post({ model: "claude-opus-5-5", max_tokens: 8000, messages: [{ role: "user", content: "x" }] });
    expect(h.finished[0]).toMatchObject({ status: "ok", finishReason: "empty" });
  });
  it("非串流：正常文字記為 stop，被截斷記為 length", async () => {
    const ok = harness({ upstream: () => Response.json({ id: "m", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }) });
    await ok.post({ model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user", content: "x" }] });
    expect(ok.finished[0]!.finishReason).toBe("stop");
    const cut = harness({ upstream: () => Response.json({ id: "m", content: [{ type: "text", text: "hi" }], stop_reason: "max_tokens", usage: { input_tokens: 1, output_tokens: 10 } }) });
    await cut.post({ model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user", content: "x" }] });
    expect(cut.finished[0]!.finishReason).toBe("length");
  });
  it("串流：上限被思考用完記為 length_empty", async () => {
    const ev = (o: unknown) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;
    const h = harness({
      upstream: () =>
        new Response(
          [
            { type: "message_start", message: { id: "m", usage: { input_tokens: 10 } } },
            { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } },
            { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 100 } },
            { type: "message_stop" },
          ]
            .map(ev)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const res = await h.post({ model: "claude-opus-5-5", max_tokens: 100, stream: true, messages: [{ role: "user", content: "x" }] });
    await res.text();
    expect(h.finished[0]).toMatchObject({ status: "ok", finishReason: "length_empty" });
  });
});
