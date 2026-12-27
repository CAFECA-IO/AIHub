import { newApiKey } from "@aihub/auth";
import type { BeginRequest, FinishRequest } from "@aihub/db";
import { describe, expect, it } from "vitest";
import { staticCatalog } from "./catalog";
import { createApp, type ApiKeyInfo } from "./app";

const issued = newApiKey();
const MODEL = "anthropic/claude-sonnet-5-5"; // Info: (20261219 - Luphia) $2 / $10 每百萬 token

/** Info: (20261219 - Luphia) 記憶體內的帳本，行為對齊 @aihub/db 的 beginRequest／finishRequest */
function harness(o: { balanceMicro?: bigint; limitMicro?: bigint | null; apiKey?: string | null; upstream?: (req: Request) => Response | Promise<Response> } = {}) {
  let balance = o.balanceMicro ?? 10_000_000n;
  const begun: BeginRequest[] = [];
  const finished: FinishRequest[] = [];
  const upstreamCalls: { url: string; headers: Headers; body: any }[] = [];
  const record: ApiKeyInfo = { id: "k1", account: "0xabc", name: "t", keyPrefix: issued.prefix, limitMicro: o.limitMicro ?? null };

  const app = createApp({
    findApiKey: async (hash) => (hash === issued.hash ? record : null),
    getBalanceMicro: async () => balance,
    chat: {
      catalog: staticCatalog({ apiKey: o.apiKey === null ? undefined : (o.apiKey ?? "sk-ant-test"), baseUrl: "https://upstream.test" }),
      fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const req = new Request(input, init);
        upstreamCalls.push({ url: req.url, headers: req.headers, body: await req.clone().json() });
        return (o.upstream ?? (() => Response.json(MESSAGE)))(req);
      }) as typeof fetch,
      begin: async (r) => {
        if (balance < r.reserveMicro) return { ok: false, reason: "insufficient_balance", availableMicro: balance };
        if (r.keyLimitMicro !== null && r.keyLimitMicro < r.reserveMicro) return { ok: false, reason: "key_limit_exceeded", availableMicro: r.keyLimitMicro };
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

  const post = (body: unknown, auth = `Bearer ${issued.key}`) =>
    app.request("/v1/chat/completions", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { post, begun, finished, upstreamCalls, balance: () => balance };
}

const MESSAGE = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  content: [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "text", text: "你好！" },
  ],
  stop_reason: "end_turn",
  usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
};
const ask = (over: Record<string, unknown> = {}) => ({ model: MODEL, messages: [{ role: "user", content: "你好" }], max_tokens: 2000, ...over });
const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

const sse = (events: unknown[]) =>
  new Response(events.map((e) => `event: e\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const STREAM = [
  { type: "message_start", message: { id: "msg_s", usage: { input_tokens: 1000, output_tokens: 1 } } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "好" } },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 500 } },
  { type: "message_stop" },
];
const dataLines = (text: string) =>
  text
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => b.slice(6));

describe("POST /v1/chat/completions：請求檢查", () => {
  it("沒有金鑰回 401，且不碰帳本與上游", async () => {
    const h = harness();
    expect((await h.post(ask(), "Bearer nope")).status).toBe(401);
    expect(h.begun).toHaveLength(0);
    expect(h.upstreamCalls).toHaveLength(0);
  });

  it("不存在的模型回 404；JSON 壞掉與不支援的功能回 400", async () => {
    const h = harness();
    const unknown = await h.post(ask({ model: "openai/gpt-x" }));
    expect([unknown.status, await errorCode(unknown)]).toEqual([404, "model_not_found"]);
    expect((await h.post("{not json")).status).toBe(400);
    const n = await h.post(ask({ n: 2 }));
    expect(n.status).toBe(400);
    expect(((await n.json()) as { error: { param: string } }).error.param).toBe("n");
    expect(h.begun).toHaveLength(0);
  });

  it("沒有設定上游金鑰時回 503，不預扣", async () => {
    const h = harness({ apiKey: null });
    const res = await h.post(ask());
    expect([res.status, await errorCode(res)]).toEqual([503, "provider_unavailable"]);
    expect(h.begun).toHaveLength(0);
  });
});

describe("POST /v1/chat/completions：非串流", () => {
  it("轉發到上游並回傳 OpenAI 格式", async () => {
    const h = harness();
    const res = await h.post(ask({ temperature: 0.3 }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("req-1");
    const body = (await res.json()) as { id: string; model: string; choices: { message: { content: string }; finish_reason: string }[]; usage: { prompt_tokens: number; completion_tokens: number } };
    expect(body).toMatchObject({ id: "chatcmpl-req-1", model: MODEL, usage: { prompt_tokens: 1000, completion_tokens: 500 } });
    expect(body.choices[0]).toMatchObject({ message: { content: "你好！" }, finish_reason: "stop" });

    const call = h.upstreamCalls[0]!;
    expect(call.url).toBe("https://upstream.test/v1/messages");
    expect(call.headers.get("x-api-key")).toBe("sk-ant-test");
    expect(call.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(call.headers.get("authorization")).toBeNull(); // Info: (20261219 - Luphia) 使用者的 AIHub 金鑰不會送到上游
    expect(call.body).toEqual({ model: "claude-sonnet-5-5", max_tokens: 2000, messages: [{ role: "user", content: [{ type: "text", text: "你好" }] }] });
  });

  it("先預扣成本上限，結算後只扣實際成本", async () => {
    const h = harness({ balanceMicro: 1_000_000n });
    await h.post(ask());
    // Info: (20261219 - Luphia) 預扣：估計輸入（很小）× $2 + 2,000 × $10 ≈ $0.02
    expect(h.begun[0]!.reserveMicro).toBeGreaterThanOrEqual(20_000n);
    expect(h.begun[0]!.reserveMicro).toBeLessThan(21_000n);
    // Info: (20261219 - Luphia) 實際：1,000 × $2/M + 500 × $10/M = $0.007
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 7_000n, promptTokens: 1000, completionTokens: 500, upstreamId: "msg_1" });
    expect(h.balance()).toBe(1_000_000n - 7_000n);
  });

  it("額度不足回 402，不呼叫上游", async () => {
    const h = harness({ balanceMicro: 10_000n });
    const res = await h.post(ask());
    expect(res.status).toBe(402);
    const body = (await res.json()) as { error: { code: string; deposit: { info: string; quote: string } } };
    expect(body.error.code).toBe("insufficient_credits");
    // Info: (20261219 - Luphia) 告訴程式去哪裡儲值
    expect(body.error.deposit).toMatchObject({ info: "/v1/deposit", quote: "/v1/deposit/quote" });
    expect(h.upstreamCalls).toHaveLength(0);
    expect(h.balance()).toBe(10_000n);
  });

  it("金鑰達到花費上限回 403", async () => {
    const h = harness({ limitMicro: 100n });
    const res = await h.post(ask());
    expect([res.status, await errorCode(res)]).toEqual([403, "key_limit_exceeded"]);
    expect(h.upstreamCalls).toHaveLength(0);
  });

  it("沒指定 max_tokens 而額度不夠預設值時，自動調降到負擔得起的上限", async () => {
    // Info: (20261219 - Luphia) 預設 16,000 × $10/M = $0.16；額度只有 $0.05 → 約 5,000 個輸出 token
    const h = harness({ balanceMicro: 50_000n });
    const res = await h.post(ask({ max_tokens: undefined }));
    expect(res.status).toBe(200);
    const sent = h.upstreamCalls[0]!.body.max_tokens as number;
    expect(sent).toBeGreaterThan(4_900);
    expect(sent).toBeLessThanOrEqual(5_000);
    expect(h.begun[0]!.reserveMicro).toBeLessThanOrEqual(50_000n);
    expect(res.headers.get("x-aihub-adjusted")).toBe("max_tokens");
  });

  it("沒有調降時不帶 x-aihub-adjusted", async () => {
    const res = await harness().post(ask());
    expect(res.headers.get("x-aihub-adjusted")).toBeNull();
  });

  it("上游限流時轉發 Retry-After", async () => {
    const h = harness({ upstream: () => Response.json({ type: "error", error: { type: "rate_limit_error", message: "slow" } }, { status: 429, headers: { "retry-after": "17" } }) });
    const res = await h.post(ask());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("17");
  });

  it("Anthropic 帳戶餘額不足（400 credit balance）改回 503 upstream_quota_exhausted，不轉述原文", async () => {
    const h = harness({ upstream: () => Response.json({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, { status: 400 }) });
    const res = await h.post(ask());
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("upstream_quota_exhausted");
    expect(body.error.message).not.toContain("credit balance");
    expect(h.finished[0]!.costMicro).toBe(0n);
  });

  it("沒指定 max_tokens 且額度連下限都不夠時回 402", async () => {
    const h = harness({ balanceMicro: 5_000n });
    expect((await h.post(ask({ max_tokens: undefined }))).status).toBe(402);
  });

  it("上游拒絕請求（400）時轉述原因，全額退回預扣", async () => {
    const h = harness({ upstream: () => Response.json({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long" } }, { status: 400 }) });
    const res = await h.post(ask());
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe("prompt is too long");
    expect(h.finished[0]).toMatchObject({ status: "error", costMicro: 0n, errorCode: "invalid_request_error" });
    expect(h.balance()).toBe(10_000_000n);
  });

  it("上游認證失敗屬於 AIHub 的設定問題：回 502，不外洩上游訊息", async () => {
    const h = harness({ upstream: () => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key sk-ant-…" } }, { status: 401 }) });
    const res = await h.post(ask());
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("sk-ant");
    expect(h.balance()).toBe(10_000_000n);
  });

  it("上游限流回 429、過載回 503、連不上回 502，都不收費", async () => {
    const cases: [() => Response | Promise<Response>, number][] = [
      [() => Response.json({ error: { type: "rate_limit_error" } }, { status: 429 }), 429],
      [() => Response.json({ error: { type: "overloaded_error" } }, { status: 529 }), 503],
      [() => Promise.reject(new Error("ECONNRESET")), 502],
      [() => new Response("<html>bad gateway</html>", { status: 200 }), 502],
    ];
    for (const [upstream, status] of cases) {
      const h = harness({ upstream });
      expect((await h.post(ask())).status).toBe(status);
      expect(h.finished[0]!.costMicro).toBe(0n);
      expect(h.balance()).toBe(10_000_000n);
    }
  });
});

describe("POST /v1/chat/completions：串流", () => {
  it("輸出 OpenAI chunk，以 [DONE] 結尾，依上游回報的用量結算", async () => {
    const h = harness({ upstream: () => sse(STREAM) });
    const res = await h.post(ask({ stream: true, stream_options: { include_usage: true } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(h.upstreamCalls[0]!.body.stream).toBe(true);

    const lines = dataLines(await res.text());
    expect(lines.at(-1)).toBe("[DONE]");
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(chunks.map((c) => c.choices[0]?.delta.content).filter(Boolean).join("")).toBe("你好");
    expect(chunks.at(-2).choices[0].finish_reason).toBe("stop");
    expect(chunks.at(-1).usage).toMatchObject({ prompt_tokens: 1000, completion_tokens: 500 });
    expect(h.finished[0]).toMatchObject({ status: "ok", costMicro: 7_000n, upstreamId: "msg_s" });
  });

  it("上游在串流中回報錯誤：送出錯誤事件、不送 [DONE]，以已知用量結算", async () => {
    const h = harness({ upstream: () => sse([...STREAM.slice(0, 3), { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]) });
    const lines = dataLines(await (await h.post(ask({ stream: true }))).text());
    expect(lines).not.toContain("[DONE]");
    expect(JSON.parse(lines.at(-1)!).error.code).toBe("overloaded_error");
    // Info: (20261219 - Luphia) 輸入 1,000 token 已知；輸出以已送出的 6 位元組估為 3 個 token：1,000×2 + 3×10 = 2,030 pico → 進位
    expect(h.finished[0]).toMatchObject({ status: "error", errorCode: "overloaded_error", promptTokens: 1000, completionTokens: 3, costMicro: 2_030n });
  });
});

describe("POST /v1/chat/completions：工具呼叫", () => {
  const TOOLS = [{ type: "function", function: { name: "fs.read", parameters: { type: "object", properties: { path: { type: "string" } } } } }];
  const TOOL_MESSAGE = {
    id: "msg_t",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "toolu_1", name: "PLACEHOLDER", input: { path: "/a" } },
    ],
    stop_reason: "tool_use",
    usage: { input_tokens: 100, output_tokens: 20 },
  };

  it("工具定義轉給上游；回應的工具呼叫換回原名，思考簽章放在 reasoning_details；Sonnet 的 required 降級為 auto", async () => {
    let safe = "";
    const h = harness({
      upstream: async (r) => {
        safe = ((await r.json()) as { tools: { name: string }[] }).tools[0]!.name;
        return Response.json({ ...TOOL_MESSAGE, content: [TOOL_MESSAGE.content[0], { ...TOOL_MESSAGE.content[1], name: safe }] });
      },
    });
    const res = await h.post(ask({ tools: TOOLS, tool_choice: "required" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(safe).toMatch(/^fs_read_[0-9a-f]{8}$/);
    expect(h.upstreamCalls[0]!.body.tool_choice).toEqual({ type: "auto" });
    expect(body.choices[0].finish_reason).toBe("tool_calls");
    expect(body.choices[0].message).toMatchObject({
      content: null,
      tool_calls: [{ id: "toolu_1", type: "function", function: { name: "fs.read", arguments: '{"path":"/a"}' } }],
      reasoning_details: [{ type: "reasoning.text", signature: "sig", format: "anthropic-claude-v1" }],
    });
    expect(h.finished[0]!.status).toBe("ok");
  });

  it("串流的工具呼叫：名稱換回原名，結束原因為 tool_calls", async () => {
    const h = harness({
      upstream: async (r) => {
        const name = ((await r.json()) as { tools: { name: string }[] }).tools[0]!.name;
        return sse([
          { type: "message_start", message: { id: "m", usage: { input_tokens: 100 } } },
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_s", name, input: {} } },
          { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"/b"}' } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 10 } },
          { type: "message_stop" },
        ]);
      },
    });
    const res = await h.post(ask({ tools: TOOLS, stream: true }));
    const chunks = dataLines(await res.text()).filter((d) => d !== "[DONE]").map((d) => JSON.parse(d));
    const calls = chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? []);
    expect(calls[0]).toEqual({ index: 0, id: "toolu_s", type: "function", function: { name: "fs.read", arguments: "" } });
    expect(calls.map((c: any) => c.function.arguments).join("")).toBe('{"path":"/b"}');
    expect(chunks.at(-1).choices[0].finish_reason).toBe("tool_calls");
    expect(h.finished[0]!.status).toBe("ok");
  });
});

describe("上游錯誤的對應", () => {
  it("上游帳戶額度用完回 503 upstream_quota_exhausted，不沿用 insufficient_quota", async () => {
    const { mapUpstreamError } = await import("./chat");
    expect(mapUpstreamError(429, { error: { type: "insufficient_quota", code: "insufficient_quota", message: "You exceeded your current quota" } })).toMatchObject({ status: 503, code: "upstream_quota_exhausted" });
    expect(mapUpstreamError(429, { error: { type: "rate_limit_exceeded", message: "slow down" } })).toMatchObject({ status: 429, type: "rate_limit_error" });
  });
  it("Schema 驗證失敗保留錯誤碼與排查指引，不外洩生成內容", async () => {
    const { mapUpstreamError } = await import("./chat");
    for (const field of ["type", "code"]) {
      const m = mapUpstreamError(502, { error: { [field]: "structured_output_failed", message: "private output" } });
      expect(m).toMatchObject({ status: 502, code: "structured_output_failed" });
      expect(m.message).toContain("response_format.json_schema");
      expect(m.message).not.toContain("private output");
    }
  });
  it("上游 404 附上原文", async () => {
    const { mapUpstreamError } = await import("./chat");
    const m = mapUpstreamError(404, { error: { message: "models/gemini-x is not found" } });
    expect(m).toMatchObject({ status: 502, code: "upstream_model_not_found" });
    expect(m.message).toContain("models/gemini-x is not found");
  });
});

describe("結束原因（Chat Completions）", () => {
  it("Anthropic 非串流的空回應記為 empty；串流的正常文字記為 stop", async () => {
    const h = harness({ upstream: () => Response.json({ id: "m", content: [{ type: "thinking", thinking: "", signature: "S" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 12 } }) });
    await h.post(ask());
    expect(h.finished[0]!.finishReason).toBe("empty");
    const s = harness({ upstream: () => sse(STREAM) });
    await (await s.post(ask({ stream: true }))).text();
    expect(s.finished[0]!.finishReason).toBe("stop");
  });
});
