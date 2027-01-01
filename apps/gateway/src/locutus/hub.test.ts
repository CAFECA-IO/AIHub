import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { HubError, LocutusHub, type HubDeps, type HubEvent, type LinkSession, type ReceiptRecord } from "./hub";
import { helloMessage, parseHello, parseModels, receiptMessage } from "./proto";
import { HARDHAT0, HARDHAT1, MODEL, testNode } from "./testnode";

type Frame = Record<string, any>;

/** Info: (20261219 - Luphia) 記憶體內的連線：集線器送出的訊框收在 sent */
function link(hub: LocutusHub) {
  const sent: Frame[] = [];
  let closed = false;
  const waiters: Array<() => void> = [];
  const session: LinkSession = hub.accept({
    send: (t) => {
      sent.push(JSON.parse(t));
      waiters.splice(0).forEach((w) => w());
    },
    close: () => {
      closed = true;
      waiters.splice(0).forEach((w) => w());
    },
  });
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 200 && !pred(); i++) await new Promise<void>((r) => (waiters.push(r), setTimeout(r, 10)));
    if (!pred()) throw new Error(`timed out; sent ${JSON.stringify(sent)}`);
  };
  return {
    sent,
    session,
    isClosed: () => closed,
    say: (f: Frame) => session.message(JSON.stringify(f)),
    /** Info: (20261219 - Luphia) 等到某一類訊框出現 */
    frame: async (t: string, n = 1) => (await until(() => sent.filter((f) => f.t === t).length >= n), sent.filter((f) => f.t === t)[n - 1]!),
    untilClosed: () => until(() => closed),
  };
}

function setup(o: Partial<HubDeps> = {}) {
  const events: HubEvent[] = [];
  const receipts: ReceiptRecord[] = [];
  const registered = new Map<string, string>([[testNode(HARDHAT0).address, "node-a"]]);
  const hub = new LocutusHub({
    name: "aihub.test",
    findNode: async (a) => (registered.has(a) ? { name: registered.get(a)! } : null),
    saveReceipt: (r) => void receipts.push(r),
    log: (e) => events.push(e),
    ...o,
  });
  /** Info: (20261219 - Luphia) 連上並通過驗證 */
  const join = async (key: `0x${string}` = HARDHAT0, h: Parameters<ReturnType<typeof testNode>["hello"]>[1] = {}) => {
    const node = testNode(key);
    const l = link(hub);
    l.say(await node.hello(l.sent[0] as { hub: string; nonce: string }, h));
    await l.frame("welcome");
    return { node, ...l };
  };
  return { hub, events, receipts, registered, join };
}

const text = async (s: ReadableStream<Uint8Array>) => new TextDecoder().decode(await new Response(s).arrayBuffer());
const BODY = JSON.stringify({ model: MODEL.id, messages: [{ role: "user", content: "你好" }], stream: true });
const hubError = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected a HubError");
    },
    (e) => {
      if (!(e instanceof HubError)) throw e;
      return e;
    },
  );

describe("簽章文字", () => {
  it("hello 與 Borg 的固定向量相同（viem 簽、節點驗）", async () => {
    // Info: (20261219 - Luphia) crates/borg-locutus/tests/link.rs: hello_signature_matches_viem
    const account = privateKeyToAccount(HARDHAT0);
    const sig = await account.signMessage({ message: helloMessage("sinobee.ai", "00ff", account.address, 1793700000) });
    expect(sig).toBe("0xe09cd565ce33333abf11e4226d416831fbc0830a25dd0fcb03decb976529e6f04c4ed40842d89251bf2115925777fc7bd5318ccc4a4572449b61cb062aca55e41c");
  });

  it("收據的文字逐行固定，地址轉小寫", () => {
    expect(receiptMessage({ id: "j1", request: "aa", model: "m", model_sha256: "bb", prompt: 3, output: 4, address: "0xABCDEF0000000000000000000000000000000001" })).toBe(
      "borg-locutus-receipt/1\nid:j1\nrequest:aa\nmodel:m\nmodel_sha256:bb\nprompt:3\noutput:4\naddress:0xabcdef0000000000000000000000000000000001",
    );
  });

  it("hello 的欄位檢查", () => {
    const ok = { v: 1, address: "0x" + "1".repeat(40), ts: 1, sig: "0x" + "2".repeat(130), slots: 2, models: [{ id: "m", sha256: "s", formats: ["openai", "other"], context: 100 }] };
    expect(parseHello(ok)).toMatchObject({ slots: 2, agent: null, models: [{ id: "m", formats: ["openai"], context: 100 }] });
    expect(parseHello(ok)).not.toHaveProperty("models.0.vision");
    expect(parseHello({ ...ok, v: 2 })).toMatch(/version/);
    expect(parseHello({ ...ok, address: "0x12" })).toMatch(/address/);
    expect(parseHello({ ...ok, slots: 0 })).toMatch(/slots/);
    expect(parseHello({ ...ok, models: [] })).toMatch(/models/);
    expect(parseHello({ ...ok, models: [{ id: "m", sha256: "s", formats: ["grpc"] }] })).toMatch(/format/);
    expect(parseHello({ ...ok, models: [ok.models[0], ok.models[0]] })).toMatch(/twice/);
  });
});

describe("連線與驗證", () => {
  it("送出 challenge，登錄的節點通過後收到 welcome", async () => {
    const { hub, join, events } = setup();
    const n = await join();
    expect(n.sent[0]).toMatchObject({ t: "challenge", v: 1, hub: "aihub.test" });
    expect(n.sent[0]!.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(n.sent[1]).toEqual({ t: "welcome", label: "node-a" });
    expect(hub.status()).toMatchObject([{ address: n.node.address, name: "node-a", slots: 1, inFlight: 0, agent: "locutusd/test" }]);
    expect(hub.models()).toEqual([MODEL]);
    expect(events[0]).toMatchObject({ event: "locutus_linked", models: [MODEL.id] });
  });

  it("每條連線的 nonce 不同", () => {
    const { hub } = setup();
    expect(link(hub).sent[0]!.nonce).not.toBe(link(hub).sent[0]!.nonce);
  });

  const refused = async (make: (l: ReturnType<typeof link>, node: ReturnType<typeof testNode>) => Promise<Frame>, key: `0x${string}` = HARDHAT0, deps: Partial<HubDeps> = {}) => {
    const { hub, events } = setup(deps);
    const l = link(hub);
    l.say(await make(l, testNode(key)));
    const e = await l.frame("error");
    await l.untilClosed();
    expect(hub.status()).toEqual([]);
    expect(events.at(-1)!.event).toBe("locutus_refused");
    return e.message as string;
  };

  it("沒登錄的地址被拒絕", async () => {
    expect(await refused((l, n) => n.hello(l.sent[0] as never), HARDHAT1)).toMatch(/not registered/);
  });
  it("簽給別的集線器名稱的 hello 被拒絕", async () => {
    expect(await refused((l, n) => n.hello(l.sent[0] as never, { hub: "other.test" }))).toMatch(/signature/);
  });
  it("別條連線的 nonce 不能重用", async () => {
    expect(await refused((l, n) => n.hello({ hub: "aihub.test", nonce: "00".repeat(32) }))).toMatch(/signature/);
  });
  it("別人的簽章配上登錄的地址被拒絕", async () => {
    expect(await refused(async (l) => ({ ...(await testNode(HARDHAT1).hello(l.sent[0] as never)), address: testNode(HARDHAT0).address }))).toMatch(/signature/);
  });
  it("時間相差超過 120 秒被拒絕", async () => {
    expect(await refused((l, n) => n.hello(l.sent[0] as never, { ts: Math.floor(Date.now() / 1000) - 121 }))).toMatch(/120 s/);
  });
  it("第一個訊框不是 hello 被拒絕", async () => {
    expect(await refused(async () => ({ t: "job", id: "x" }))).toMatch(/expected hello/);
  });
  it("名單查不到（資料庫錯誤）時拒絕而不是放行", async () => {
    expect(await refused((l, n) => n.hello(l.sent[0] as never), HARDHAT0, { findNode: async () => Promise.reject(new Error("db down")) })).toMatch(/cannot check/);
  });
  it("時限內沒有 hello 就關閉", async () => {
    const { hub } = setup({ helloTimeoutMs: 20 });
    const l = link(hub);
    expect((await l.frame("error")).message).toBe("no hello");
    await l.untilClosed();
  });

  it("同一個地址的新連線取代舊連線，舊連線上的請求以斷線結束", async () => {
    const { hub, join } = setup();
    const a = await join();
    const pending = hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }));
    await a.frame("job");
    const b = await join();
    expect((await a.frame("error")).message).toMatch(/replaced/);
    expect(a.isClosed()).toBe(true);
    expect((await pending).reason).toBe("unlinked");
    expect(hub.status()).toHaveLength(1);
    // Info: (20261219 - Luphia) 舊連線之後才回報關閉，不能把新連線移除
    a.session.closed();
    expect(hub.status()).toHaveLength(1);
    expect(b.isClosed()).toBe(false);
  });

  it("後臺停用時可以切斷節點", async () => {
    const { hub, join } = setup();
    const a = await join();
    expect(hub.disconnect(a.node.address.toUpperCase().replace("0X", "0x"))).toBe(true);
    expect(a.isClosed()).toBe(true);
    expect(hub.status()).toEqual([]);
    expect(hub.disconnect(a.node.address)).toBe(false);
  });
});

describe("派單", () => {
  it("串流回應原樣送回，收據驗證後保存", async () => {
    const { hub, join, receipts } = setup();
    const n = await join();
    const p = hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY });
    const job = await n.frame("job");
    expect(job).toMatchObject({ t: "job", path: "chat/completions", body: BODY });
    n.say({ t: "head", id: job.id, status: 200, type: "text/event-stream" });
    const res = await p;
    expect(res).toMatchObject({ jobId: job.id, node: n.node.address, status: 200, contentType: "text/event-stream" });
    expect(hub.status()[0]!.inFlight).toBe(1);
    n.say({ t: "data", id: job.id, chunk: 'data: {"a":"你"}\n\n' });
    n.say({ t: "data", id: job.id, chunk: "data: [DONE]\n\n" });
    n.say({ t: "end", id: job.id, receipt: await n.node.receipt(job.id, BODY) });
    expect(await text(res.body)).toBe('data: {"a":"你"}\n\ndata: [DONE]\n\n');
    expect(await res.receipt).toMatchObject({ valid: true, receipt: { prompt: 12, output: 34 } });
    expect(hub.status()[0]!.inFlight).toBe(0);
    await new Promise((r) => setTimeout(r, 5));
    expect(receipts).toMatchObject([{ jobId: job.id, nodeAddress: n.node.address, promptTokens: 12, outputTokens: 34, valid: true, invalidReason: null, modelSha256: MODEL.sha256 }]);
  });

  it("後端的錯誤狀態照樣交給呼叫端", async () => {
    const { hub, join } = setup();
    const n = await join();
    const p = hub.dispatch({ model: MODEL.id, path: "messages", body: BODY });
    const job = await n.frame("job");
    n.say({ t: "head", id: job.id, status: 429, type: "application/json" });
    n.say({ t: "data", id: job.id, chunk: '{"error":"slow down"}' });
    n.say({ t: "end", id: job.id, receipt: await n.node.receipt(job.id, BODY, { prompt: 0, output: 0 }) });
    const res = await p;
    expect(res.status).toBe(429);
    expect(await text(res.body)).toBe('{"error":"slow down"}');
  });

  it("沒有節點、沒有節點供應這個模型或格式時回 503 no_node", async () => {
    const { hub, join } = setup();
    expect(await hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }))).toMatchObject({ status: 503, reason: "no_node" });
    await join(HARDHAT0, { models: [{ ...MODEL, formats: ["openai"] }] });
    expect((await hubError(hub.dispatch({ model: "other", path: "chat/completions", body: BODY }))).message).toBe("no Locutus node serving other is connected");
    expect(await hubError(hub.dispatch({ model: MODEL.id, path: "messages", body: BODY }))).toMatchObject({ reason: "no_node" });
  });

  it("進行中達到 slots + 3 就不再派，回 503 busy", async () => {
    const { hub, join } = setup();
    const n = await join(HARDHAT0, { slots: 1 });
    const held = Array.from({ length: 4 }, () => hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY })));
    await n.frame("job", 1);
    expect(n.sent.filter((f) => f.t === "job")).toHaveLength(1);
    const enabled = new Set([n.node.address]);
    expect(hub.availableModels(enabled).size).toBe(0);
    expect(await hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }))).toMatchObject({ status: 503, reason: "busy" });
    // Info: (20261219 - Luphia) 一個結束後又能派
    n.say({ t: "fail", id: n.sent.find((f) => f.t === "job")!.id, status: 503, message: "node busy" });
    expect(hub.availableModels(enabled).has(MODEL.id)).toBe(true);
    expect(await held[0]).toMatchObject({ status: 503, reason: "node", message: "node busy" });
    void hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }).catch(() => {});
    await n.frame("job", 2);
    expect(n.sent.filter((f) => f.t === "job")).toHaveLength(2);
    n.session.closed();
    expect((await held[1]!).reason).toBe("unlinked");
  });

  it("槽位不同時先用空槽，全部滿載才排入較短的佇列", async () => {
    const { hub, join, registered } = setup();
    registered.set(testNode(HARDHAT1).address, "node-b");
    const a = await join(HARDHAT0, { slots: 1 });
    const b = await join(HARDHAT1, { slots: 3 });
    const send = () => void hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }).catch(() => {});
    for (let i = 0; i < 4; i++) send();
    expect(hub.status().map((s) => s.inFlight)).toEqual([1, 3]);
    send();
    send();
    expect(hub.status().map((s) => s.inFlight)).toEqual([2, 4]);
    a.session.closed();
    b.session.closed();
  });

  it("派給進行中最少的節點", async () => {
    const { hub, join, registered } = setup();
    registered.set(testNode(HARDHAT1).address, "node-b");
    const a = await join(HARDHAT0, { slots: 4 });
    const b = await join(HARDHAT1, { slots: 4 });
    for (let i = 0; i < 4; i++) void hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }).catch(() => {});
    await a.frame("job", 2);
    await b.frame("job", 2);
    expect(hub.status().map((s) => s.inFlight)).toEqual([2, 2]);
    const enabled = new Set(registered.keys());
    expect([...hub.availableModels(enabled)]).toEqual([MODEL.id]);
    a.session.closed();
    expect([...hub.availableModels(enabled)]).toEqual([MODEL.id]);
    b.session.closed();
    expect(hub.availableModels(enabled).size).toBe(0);
  });

  it("送出開頭之前節點回報失敗：以它的狀態拒絕", async () => {
    const { hub, join } = setup();
    const n = await join();
    const p = hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY }));
    const job = await n.frame("job");
    n.say({ t: "fail", id: job.id, status: 404, message: "this node does not serve x" });
    expect(await p).toMatchObject({ status: 404, reason: "node", message: "this node does not serve x" });
    expect(hub.status()[0]!.inFlight).toBe(0);
  });

  it("串流途中節點斷線：已送出的內容保留，串流以錯誤結束，沒有收據", async () => {
    const { hub, join } = setup();
    const n = await join();
    const p = hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY });
    const job = await n.frame("job");
    n.say({ t: "head", id: job.id, status: 200, type: "text/event-stream" });
    n.say({ t: "data", id: job.id, chunk: "data: 1\n\n" });
    const res = await p;
    const reader = res.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
    n.session.closed();
    await expect(reader.read()).rejects.toMatchObject({ reason: "unlinked" });
    expect(await res.receipt).toBeNull();
    expect(hub.status()).toEqual([]);
  });

  it("呼叫端在開頭之前取消：送 cancel，之後的訊框忽略", async () => {
    const { hub, join } = setup();
    const n = await join();
    const ac = new AbortController();
    const p = hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY, signal: ac.signal }));
    const job = await n.frame("job");
    ac.abort();
    expect(await p).toMatchObject({ status: 499, reason: "aborted" });
    expect(await n.frame("cancel")).toEqual({ t: "cancel", id: job.id });
    expect(hub.status()[0]!.inFlight).toBe(0);
    n.say({ t: "head", id: job.id, status: 200, type: "text/event-stream" });
    n.say({ t: "end", id: job.id, receipt: await n.node.receipt(job.id, BODY) });
    expect(hub.status()[0]!.invalidReceipts).toBe(0);
  });

  it("已經取消的請求不派出去", async () => {
    const { hub, join } = setup();
    const n = await join();
    const ac = new AbortController();
    ac.abort();
    expect(await hubError(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY, signal: ac.signal }))).toMatchObject({ reason: "aborted" });
    expect(n.sent.some((f) => f.t === "job")).toBe(false);
  });

  it("串流途中取消（signal 或呼叫端停止讀取）：送 cancel", async () => {
    const { hub, join } = setup();
    const n = await join(HARDHAT0, { slots: 2 });
    const ac = new AbortController();
    const p1 = hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY, signal: ac.signal });
    const p2 = hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY });
    const j1 = await n.frame("job", 1);
    const j2 = await n.frame("job", 2);
    n.say({ t: "head", id: j1.id, status: 200, type: "text/event-stream" });
    n.say({ t: "head", id: j2.id, status: 200, type: "text/event-stream" });
    const [r1, r2] = [await p1, await p2];
    const reader = r1.body.getReader();
    ac.abort();
    await expect(reader.read()).rejects.toMatchObject({ reason: "aborted" });
    await r2.body.cancel();
    expect((await n.frame("cancel", 2)).id).toBe(j2.id);
    expect(n.sent.filter((f) => f.t === "cancel").map((f) => f.id)).toEqual([j1.id, j2.id]);
    expect(await r1.receipt).toBeNull();
    expect(await r2.receipt).toBeNull();
    expect(hub.status()[0]!.inFlight).toBe(0);
  });
});

describe("收據", () => {
  const run = async (make: (n: Awaited<ReturnType<ReturnType<typeof setup>["join"]>>, id: string) => Promise<unknown>) => {
    const s = setup();
    const n = await s.join();
    const p = s.hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY });
    const job = await n.frame("job");
    n.say({ t: "head", id: job.id, status: 200, type: "application/json" });
    n.say({ t: "end", id: job.id, receipt: await make(n, job.id) });
    const res = await p;
    expect(await text(res.body)).toBe("");
    const receipt = await res.receipt;
    await new Promise((r) => setTimeout(r, 5));
    return { receipt, saved: s.receipts, invalid: s.hub.status()[0]!.invalidReceipts, events: s.events };
  };

  it("請求雜湊不是派出去的原文：標示無效並保存", async () => {
    const r = await run((n, id) => n.node.receipt(id, BODY + " "));
    expect(r.receipt).toMatchObject({ valid: false });
    expect(r.saved).toMatchObject([{ valid: false, invalidReason: "request hash does not match what was sent" }]);
    expect(r.invalid).toBe(1);
    expect(r.events.at(-1)).toMatchObject({ event: "locutus_receipt_invalid" });
  });
  it("簽章之後改了 token 數：無效", async () => {
    const r = await run(async (n, id) => ({ ...(await n.node.receipt(id, BODY)), output: 9999 }));
    expect(r.saved).toMatchObject([{ valid: false, invalidReason: "signature does not match the node", outputTokens: 9999 }]);
  });
  it("別的節點簽的收據：無效", async () => {
    const r = await run((_, id) => testNode(HARDHAT1).receipt(id, BODY));
    expect(r.saved[0]!.invalidReason).toBe("receipt names another address");
  });
  it("別的請求的收據、別的模型、與 hello 不同的模型雜湊：無效", async () => {
    expect((await run((n) => n.node.receipt("other", BODY))).saved[0]!.invalidReason).toBe("receipt is for another job");
    expect((await run((n, id) => n.node.receipt(id, BODY, { model: "m2" }))).saved[0]!.invalidReason).toBe("receipt names another model");
    expect((await run((n, id) => n.node.receipt(id, BODY, { model_sha256: "00" }))).saved[0]!.invalidReason).toMatch(/sha256/);
  });
  it("格式不對的收據不保存，記一次", async () => {
    const r = await run(async () => ({ id: 1 }));
    expect(r.receipt).toBeNull();
    expect(r.saved).toEqual([]);
    expect(r.invalid).toBe(1);
  });
  it("收據寫不進資料庫不影響請求", async () => {
    const s = setup({ saveReceipt: () => Promise.reject(new Error("db down")) });
    const n = await s.join();
    const p = s.hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY });
    const job = await n.frame("job");
    n.say({ t: "head", id: job.id, status: 200, type: "application/json" });
    n.say({ t: "end", id: job.id, receipt: await n.node.receipt(job.id, BODY) });
    expect(await (await p).receipt).toMatchObject({ valid: true });
  });
});

it("定期回報須就緒且未過期，卸載即移除", async () => {
  let now = Date.now();
  const { hub } = setup({ now: () => now });
  const client = link(hub),
    node = testNode();
  const enabled = new Set([node.address]);
  client.say({ ...(await node.hello(client.sent[0] as { hub: string; nonce: string })), reports: true });
  await client.frame("welcome");
  expect(hub.availableModels(enabled).size).toBe(0);
  client.say({ t: "report", models: [{ ...MODEL, state: "loading", startup: "weights_verify" }] });
  expect(hub.recentEvents()[0]?.message).toContain("校驗模型權重");
  expect(hub.availableModels(enabled).size).toBe(0);
  await expect(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY })).rejects.toMatchObject({ reason: "no_node" });
  for (const state of ["loading", "unhealthy", "unloaded", "ready"]) {
    client.say({ t: "report", models: [{ ...MODEL, state, tools: true, maxOutputTokens: 4096 }] });
    expect(hub.availableModels(enabled).size).toBe(state === "ready" ? 1 : 0);
  }
  expect(hub.status()[0]?.models[0]).toMatchObject({ tools: true, maxOutputTokens: 4096 });
  now += 26000;
  expect(hub.availableModels(enabled).size).toBe(0);
  await expect(hub.dispatch({ model: MODEL.id, path: "chat/completions", body: BODY })).rejects.toMatchObject({ reason: "no_node" });
  client.say({ t: "report", models: [] });
  expect(hub.status()[0]?.models).toEqual([]);
  expect(hub.recentEvents()[0]?.message).toBe("已停止接單");
});

it("派送限於授權集合，卸載不改變已派工作的收據驗證", async () => {
  const { hub } = setup();
  const client = link(hub),
    node = testNode();
  client.say({ ...(await node.hello(client.sent[0] as { hub: string; nonce: string })), reports: true });
  await client.frame("welcome");
  client.say({ t: "report", models: [{ ...MODEL, state: "ready" }] });
  const req = { model: MODEL.id, path: "chat/completions" as const, body: BODY };
  await expect(hub.dispatch(req, [])).rejects.toMatchObject({ reason: "no_node" });
  const work = hub.dispatch(req, [node.address]);
  const { id } = await client.frame("job");
  client.say({ t: "report", models: [{ ...MODEL, sha256: "cd".repeat(32), state: "loading" }] });
  client.say({ t: "head", id, status: 200, type: "application/json" });
  client.say({ t: "end", id, receipt: await node.receipt(id, BODY) });
  expect(await (await work).receipt).toMatchObject({ valid: true });
});

it("錯誤代號不當成模型卸載，也不接受引擎異常的派單", async()=>{
 const {hub}=setup();
 const client=link(hub), node=testNode();
 client.say({...await node.hello(client.sent[0] as {hub:string;nonce:string}),reports:true});
 await client.frame("welcome");
 client.say({t:"report",models:[{...MODEL,state:"unhealthy",engine:"healthy",issue:"id_mismatch"}]});
 expect(hub.recentEvents()[0]?.message).toContain("模型識別不符");
 expect(hub.status()[0]?.models[0]).toMatchObject({engine:"healthy",issue:"id_mismatch"});
 client.say({t:"report",models:[{...MODEL,state:"ready",engine:"unhealthy"}]});
 await expect(hub.dispatch({model:MODEL.id,path:"chat/completions",body:BODY})).rejects.toMatchObject({reason:"no_node"});
 client.say({t:"report",models:[{...MODEL,state:"ready",engine:"healthy"}]});
 expect(hub.availableModels(new Set([node.address])).has(MODEL.id)).toBe(true);
 client.say({t:"report",models:[{...MODEL,state:"ready",issue:"toString"}]});
 expect(client.isClosed()).toBe(true);
});

it("僅保留節點回報的白名單能力，不以保留歷史推定推理輸出", () => {
  const row = { id: "qwen", formats: ["openai"], sha256: "a".repeat(64), state: "ready", context: 8192, preserveReasoning: true };
  expect(parseModels([{ ...row, chat_template: "private", reasoning: "true" }], true)).toEqual([row]);
  const full = { ...row, reasoning: true, tools: true, parallelToolCalls: true, toolChoice: "any", responseFormat: "json_object" };
  expect(parseModels([full], true)).toEqual([full]);
});

it("啟動回報僅接受載入中的已知階段與數字版本", () => {
  const row = { ...MODEL, state: "loading", startup: "engine_check", engineVersion: "0.1.94" };
  expect(parseModels([row], true)).toMatchObject([{ startup: "engine_check", engineVersion: "0.1.94" }]);
  expect(parseModels([{ ...row, state: "ready" }], true)).toBe("invalid startup phase");
  expect(parseModels([{ ...row, startup: "toString" }], true)).toBe("invalid startup phase");
});

describe("分流與單槽派送", () => {
  const req = { model: MODEL.id, path: "chat/completions" as const, body: BODY };
  const timing = (lane: "interactive" | "batch") => ({ lane, source: "estimate" as const, inputTokens: lane === "batch" ? 170000 : 42 });

  it("即時請求先用空槽，等候人數相同時避開正在執行的長文", async () => {
    let now = Date.now();
    const { hub, join, registered } = setup({ now: () => now });
    registered.set(testNode(HARDHAT1).address, "node-b");
    const a = await join();
    const b = await join(HARDHAT1);
    const fast = timing("interactive");
    const next = timing("interactive");
    const results = [
      hubError(hub.dispatch({ ...req, timing: timing("batch") })),
      hubError(hub.dispatch({ ...req, timing: fast, maxWaitMs: 0 })),
      hubError(hub.dispatch({ ...req, timing: next, started: now - 37 })),
    ];
    expect(fast).toMatchObject({ queueMs: 0 });
    expect(hub.status().map((n) => n.inFlight)).toEqual([1, 2]);
    expect(hub.status()[1]!.queue.interactive).toMatchObject({ waiting: 1, awaitingOutput: 1 });
    now += 204;
    b.say({ t: "fail", id: (await b.frame("job")).id });
    await b.frame("job", 2);
    expect(next).toMatchObject({ queueMs: 204, dispatchedMs: 241 });
    expect(hub.status()[1]!.queue.interactive).toMatchObject({ waiting: 0, running: 1 });
    a.session.closed();
    b.session.closed();
    await Promise.all(results);
  });

  it("同類依序派送，批次最多等待三筆即時工作，最後一個等候位留給即時請求", async () => {
    let now = Date.now();
    const { hub, join } = setup({ now: () => now });
    const n = await join();
    const send = (label: string, lane: "batch" | "interactive") => hubError(hub.dispatch({ ...req, body: label, timing: timing(lane) }));
    const held = [send("running", "batch"), send("big1", "batch"), send("big2", "batch")];
    expect((await send("big3", "batch")).reason).toBe("busy");
    held.push(send("small1", "interactive"));
    const jobs = () => n.sent.filter((f) => f.t === "job");
    now += 150;
    expect(hub.status()[0]?.queue).toMatchObject({
      interactive: { running: 0, waiting: 1, oldestWaitMs: 150 },
      batch: { running: 1, waiting: 2, oldestWaitMs: 150 },
    });
    expect(jobs()).toHaveLength(1);
    const advance = () => n.say({ t: "fail", id: jobs().at(-1)!.id, status: 503 });
    for (let i = 2; i <= 4; i++) {
      advance();
      held.push(send("small" + i, "interactive"));
    }
    for (let i = 0; i < 4; i++) advance();
    expect(jobs().map((j) => j.body)).toEqual(["running", "small1", "small2", "small3", "big1", "small4", "big2"]);
    expect(hub.status()[0]?.inFlight).toBe(0);
    await Promise.all(held);
    n.session.closed();
  });

  it("取消排隊、等待零毫秒或逾時都不派單，排隊耗時與推理時間分開", async () => {
    const { hub, join } = setup();
    const n = await join();
    const active = hubError(hub.dispatch(req));
    const cancel = new AbortController();
    const item = timing("interactive");
    const waiting = hubError(hub.dispatch({ ...req, signal: cancel.signal, timing: item }));
    cancel.abort();
    expect((await waiting).reason).toBe("aborted");
    expect(item).toMatchObject({ queueMs: expect.any(Number) });
    for (const maxWaitMs of [0, 5]) {
      expect((await hubError(hub.dispatch({ ...req, maxWaitMs }))).reason).toBe("queue_timeout");
    }
    expect(n.sent.filter((f) => f.t === "job")).toHaveLength(1);
    expect(n.sent.some((f) => f.t === "cancel")).toBe(false);
    expect(hub.status()[0]?.inFlight).toBe(1);
    n.session.closed();
    await active;
  });

  it("排隊後授權被撤銷，不能因為有空槽就派送", async () => {
    const { hub, join } = setup({ canDispatch: async () => false });
    const n = await join();
    const active = hubError(hub.dispatch(req));
    const pending = hubError(hub.dispatch(req));
    n.say({ t: "fail", id: (await n.frame("job")).id });
    expect((await pending).reason).toBe("no_node");
    expect(n.sent.filter((f) => f.t === "job")).toHaveLength(1);
    await active;
    n.session.closed();
  });

  async function modern() {
    const { hub } = setup();
    const client = link(hub), node = testNode();
    expect(client.sent[0]).toMatchObject({ tokenize: true });
    client.say({ ...await node.hello(client.sent[0] as { hub: string; nonce: string }), reports: true, tokenize: true });
    await client.frame("welcome");
    client.say({ t: "report", models: [{ ...MODEL, state: "ready" }] });
    return { hub, client, allowed: [node.address] };
  }

  it("等待時模型卸載，舊工作結束也不得派出下一筆", async () => {
    const { hub, client } = await modern();
    const running = hubError(hub.dispatch(req));
    const pending = hubError(hub.dispatch({ ...req, timing: timing("batch") }));
    client.say({ t: "report", models: [] });
    client.say({ t: "fail", id: (await client.frame("job")).id, status: 503 });
    expect((await pending).reason).toBe("no_node");
    expect(client.sent.filter((f) => f.t === "job")).toHaveLength(1);
    expect(hub.status()[0]!.inFlight).toBe(0);
    await running;
    client.session.closed();
  });

  it("只對授權且就緒的節點分詞，不佔推理槽。模型版本變更後不能沿用舊計數", async () => {
    const { hub, client, allowed } = await modern();
    await expect(hub.tokenize(req, [])).rejects.toMatchObject({ reason: "no_node" });
    const count = hub.tokenize(req, allowed);
    const f = await client.frame("tokenize");
    expect(hub.status()[0]).toMatchObject({ tokenizer: true, tokenizing: 1, inFlight: 0 });
    expect(JSON.stringify(hub.status())).not.toContain("你好");
    client.say({ t: "tokenized", id: f.id, count: 260521, context: 262144 });
    const counted = await count;
    expect(counted?.tokens).toBe(260521);
    expect(hub.status()[0]?.tokenizing).toBe(0);
    client.say({ t: "report", models: [{ ...MODEL, sha256: "ff".repeat(32), state: "ready" }] });
    await expect(hub.dispatch({ ...req, counted })).rejects.toMatchObject({ reason: "no_node" });
    client.session.closed();
  });

  it("分詞逾量、格式異常、取消或斷線不使用估算，不留下未結工作", async () => {
    const { hub, client, allowed } = await modern();
    const cancel = new AbortController();
    const one = hubError(hub.tokenize({ ...req, signal: cancel.signal }, allowed));
    const two = hubError(hub.tokenize(req, allowed));
    expect((await hubError(hub.tokenize(req, allowed))).reason).toBe("tokenizer");
    cancel.abort();
    expect((await one).reason).toBe("aborted");
    client.say({ t: "tokenized", id: (await client.frame("tokenize", 2)).id, count: -3, context: 262144 });
    expect((await two).reason).toBe("tokenizer");
    const third = hubError(hub.tokenize(req, allowed));
    client.say({ t: "tokenized", id: (await client.frame("tokenize", 3)).id, count: 30, context: 32768 });
    expect((await third).reason).toBe("tokenizer");
    const fourth = hubError(hub.tokenize(req, allowed));
    client.session.closed();
    expect((await fourth).reason).toBe("tokenizer");
    expect(hub.status()).toEqual([]);
  });

  it("l013 取消已派送工作後，等到節點確實釋放才接下一筆", async () => {
    const { hub, client } = await modern();
    const stop = new AbortController();
    const active = hubError(hub.dispatch({ ...req, signal: stop.signal, timing: timing("batch") }));
    const task = await client.frame("job");
    const next = hubError(hub.dispatch(req));
    stop.abort();
    expect((await active).reason).toBe("aborted");
    expect(hub.status()[0]?.queue.batch.cancelling).toBe(1);
    expect(client.sent.filter((f) => f.t === "job")).toHaveLength(1);
    client.say({ t: "cancelled", id: task.id });
    await client.frame("job", 2);
    client.session.closed();
    await next;
  });

  it("l012 未協商分詞時不發出新訊框", async () => {
    const { hub, join } = setup();
    const n = await join();
    expect(await hub.tokenize(req, [n.node.address])).toBeNull();
    expect(n.sent.some((f) => f.t === "tokenize")).toBe(false);
    n.session.closed();
  });
});
