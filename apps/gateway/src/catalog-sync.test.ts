import { describe, expect, it } from "vitest";
import type { ModelProbe, ModelRow, ProviderRow, SyncedModel, SyncSummary } from "@aihub/db";
import { createCatalogSync } from "./catalog-sync";

const now = new Date();
const provider = (id: string, kind: string, baseUrl: string): ProviderRow => ({
  id, name: id, kind, baseUrl, maxTokensParam: "max_completion_tokens", keyCipher: "cipher", keyLast4: "test", enabled: true, sort: 0,
  checkedAt: null, checkOk: null, checkMessage: null, syncedAt: null, syncOk: null, syncMessage: null, syncSource: null, createdAt: now, updatedAt: now,
});
const prices = [{ minPromptTokens: 0, input: "1", output: "2", cacheRead: "0.1", cacheWrite5m: "1", cacheWrite1h: "1" }];
const model = (id: string, over: Partial<ModelRow> = {}): ModelRow => ({
  id, providerId: id.split("/")[0]!, upstreamId: id.split("/")[1]!, name: id, contextWindow: null, maxOutputTokens: null, prices, enabled: true, sort: 0, note: null,
  capabilities: {}, lifecycle: "active", deprecatedAt: null, retiresAt: null, upstreamSeenAt: null, missingSince: null, referencePrices: null, specSources: {},
  probe: null, probedAt: null, createdAt: now, updatedAt: now, ...over,
});

function setup(providers: ProviderRow[], models: ModelRow[], respond: (url: URL, body: Record<string, unknown> | null) => Response) {
  const applied: Record<string, SyncedModel[]> = {};
  const synced: Record<string, { ok: boolean; message: string; source: string | null }> = {};
  const probes: { id: string; probe: ModelProbe; spec?: { capabilities: Record<string, unknown>; sources: Record<string, string> } }[] = [];
  const unavailable: string[] = [];
  const requests: { path: string; body: Record<string, unknown> | null }[] = [];
  const empty: SyncSummary = { added: [], updated: [], deprecated: [], retired: [], missing: [], restored: [], priceNotices: [], missingSkipped: false };
  const sync = createCatalogSync({
    load: async () => ({ providers, models }),
    decrypt: () => "sk-test",
    apply: async (id, list) => ((applied[id] = list), empty),
    recordSync: async (id, ok, message, source) => void (synced[id] = { ok, message, source }),
    saveProbe: async (m, probe, spec) => void probes.push({ id: m.id, probe, spec }),
    markUnavailable: async (m) => (unavailable.push(m.id), true),
    send: (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      requests.push({ path: url.pathname, body });
      return respond(url, body);
    }) as typeof fetch,
  });
  return { sync, applied, synced, probes, unavailable, requests };
}

describe("catalog sync", () => {
  it("resolves specs from the upstream list and probes priced models through the gateway's own request paths", async () => {
    const openai = provider("openai", "openai", "https://o.test/v1");
    const t = setup([openai], [model("openai/gpt-6-luna"), model("openai/gpt-6-free", { prices: [] })], (url, body) => {
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "gpt-6-luna" }, { id: "gpt-6-free" }, { id: "text-embedding-9" }] });
      if (body?.response_format && (body.response_format as { type: string }).type === "json_schema") return Response.json({ error: { message: "json_schema unsupported" } }, { status: 400 });
      return Response.json({ ok: true });
    });
    const [result] = await t.sync.sync();
    expect(result).toMatchObject({ provider: "openai", ok: true, probed: ["openai/gpt-6-luna"] });
    expect(t.applied.openai!.map((m) => [m.upstreamId, m.name, m.capabilities])).toEqual([
      ["gpt-6-luna", "GPT-6 Luna", { reasoning: true }],
      ["gpt-6-free", "GPT-6 Free", { reasoning: true }],
    ]);
    expect(t.synced.openai).toMatchObject({ ok: true, source: "GET /models", message: "上游 2 個模型" });
    // Info: (20270102 - Luphia) OpenAI 帶工具走 Responses API，與正式請求相同
    expect(t.requests.filter((r) => r.path !== "/v1/models").map((r) => r.path)).toEqual(["/v1/chat/completions", "/v1/responses", "/v1/responses", "/v1/chat/completions", "/v1/chat/completions"]);
    expect(t.probes[0]).toMatchObject({
      id: "openai/gpt-6-luna",
      probe: { ok: true, tests: { ping: 200, tools: 200, forced: 200, schema: 400, json: 200 }, message: "實測完成：工具呼叫（可指定工具）、只支援 json_object" },
      spec: { capabilities: { reasoning: true, responseFormat: "json_object" }, sources: { tools: "probe", toolChoice: "probe", responseFormat: "probe", reasoning: "builtin" } },
    });
  });

  it("detects models that cannot force tools and keeps settings when the probe is inconclusive", async () => {
    const anthropic = provider("anthropic", "anthropic", "https://a.test");
    let limited = false;
    const t = setup([anthropic], [model("anthropic/claude-opus-5-5")], (url, body) => {
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", max_input_tokens: 1_000_000, max_tokens: 128_000 }] });
      if (limited) return Response.json({}, { status: 429 });
      const choice = (body?.tool_choice as { type?: string } | undefined)?.type;
      return choice === "tool" || choice === "any" ? Response.json({ error: { message: "tool_choice not supported" } }, { status: 400 }) : Response.json({ ok: true });
    });
    await t.sync.sync();
    expect(t.probes[0]?.probe.capabilities).toEqual({ tools: true, toolChoice: "auto", responseFormat: "json_schema" });
    expect(t.probes[0]?.spec?.capabilities).toEqual({ toolChoice: "auto", reasoning: true });
    limited = true;
    const r = await t.sync.probe("anthropic/claude-opus-5-5");
    expect(r).toMatchObject({ ok: false, message: "實測中斷：基本對話 回應 HTTP 429，能力維持原設定" });
    expect(t.probes[1]?.spec).toBeUndefined();
  });

  it("marks a model unavailable when the probe gets model-not-found, and reports list failures", async () => {
    const google = provider("google", "openai", "https://g.test/v1beta/openai");
    const t = setup([google], [model("google/gemini-4-argon", { lifecycle: "unavailable" })], (url) => {
      if (url.pathname === "/v1beta/models") return Response.json({ models: [{ name: "models/gemini-4-argon", supportedGenerationMethods: ["generateContent"] }] });
      return Response.json([{ error: { message: "This model models/gemini-4-argon is no longer available to new users." } }], { status: 404 });
    });
    await t.sync.sync();
    expect(t.probes[0]?.probe).toMatchObject({ ok: false, message: "上游回報模型不存在（HTTP 404）" });
    expect(t.unavailable).toEqual(["google/gemini-4-argon"]);

    // Info: (20270102 - Luphia) 路徑錯誤之類的 404 不是「模型不存在」
    const wrongPath = setup([google], [model("google/gemini-3.8-flash")], (url) =>
      url.pathname === "/v1beta/models" ? Response.json({ models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }] }) : Response.json({ error: { message: "Unknown path" } }, { status: 404 }));
    await wrongPath.sync.sync();
    expect(wrongPath.probes[0]?.probe.message).toBe("實測中斷：基本對話 回應 HTTP 404，能力維持原設定");
    expect(wrongPath.unavailable).toEqual([]);

    const denied = setup([google], [], () => Response.json({}, { status: 401 }));
    expect(await denied.sync.sync()).toEqual([{ provider: "google", ok: false, message: "金鑰被上游拒絕（HTTP 401）" }]);
    expect(denied.synced.google).toMatchObject({ ok: false, message: "金鑰被上游拒絕（HTTP 401）" });
  });
});
