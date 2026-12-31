/** Info: (20261219 - Luphia) 與真的 locutusd 互通：假的 OpenAI 後端 + 這裡的集線器。用法：pnpm --filter @aihub/gateway exec tsx scripts/locutus-interop.ts <locutusd 執行檔>（Borg：cargo build --release -p borg-locutus --bin locutusd） */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocutusHub, type ReceiptRecord } from "../src/locutus/hub";
import { HARDHAT1, testNode } from "../src/locutus/testnode";
import { attachLocutusLink } from "../src/locutus/ws";

const bin = process.argv[2]!;
const address = testNode(HARDHAT1).address;
const seen: string[] = [];
let aborted = 0;
// Info: (20261219 - Luphia) 假後端：模型名稱是 qwen4-35b-a3b-ultra；串流把一個中文字切在兩次寫入之間
let actualId="qwen4-35b-a3b-ultra";
const backend = createServer(async (req, res) => {
  if (req.url === "/health") {
    res.end(JSON.stringify({status:"ok",loaded:true,service:"strata",model:actualId}));
    return;
  }
  if(req.url === "/v1/models"){
    res.end(JSON.stringify({data:[{id:actualId,owned_by:"strata",status:{value:"loaded"},limit:{context:32768,output:32760},architecture:{input_modalities:["text"]}}]}));
    return;
  }
  // Info: (20270101 - Luphia) 探測與推理分流。測試模板未經驗證，不能因為能呼叫工具就宣告可強制選擇。
  if (req.url === "/props") {
    res.end(JSON.stringify({
      model_alias: actualId, is_sleeping: false, chat_template: "fixture",
      chat_template_caps: { supports_tools: true, supports_tool_calls: true, supports_parallel_tool_calls: true },
    }));
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  seen.push(`${req.url} model=${body.model} effort=${body.reasoning_effort ?? "-"}`);
  if (req.url === "/v1/messages") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "message", content: [{ type: "text", text: "嗨" }], usage: { input_tokens: 7, cache_read_input_tokens: 3, output_tokens: 2 } }));
    return;
  }
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "你好" } }], usage: { prompt_tokens: 11, completion_tokens: 5 } }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  req.socket.on("close", () => { if (!res.writableEnded) aborted++; });
  const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
  const cut = bytes.indexOf(Buffer.from("好")) + 1; // Info: (20261219 - Luphia) 切在「好」的中間
  res.write(bytes.subarray(0, cut));
  await new Promise((r) => setTimeout(r, 50));
  res.write(bytes.subarray(cut));
  if (body.slow) { for (let i = 0; i < 100 && !res.destroyed; i++) { res.write(`data: {"n":${i}}\n\n`); await new Promise((r) => setTimeout(r, 100)); } return; }
  res.end('data: {"choices":[],"usage":{"prompt_tokens":21,"completion_tokens":8}}\n\ndata: [DONE]\n\n');
});
await new Promise<void>((r) => backend.listen(18090, "127.0.0.1", r));

const receipts: ReceiptRecord[] = [];
let registered = false;
const mkHub = () => new LocutusHub({ name: "aihub.caloud.tw", findNode: async (a) => (registered && a === address ? { name: "real-node" } : null), saveReceipt: (r) => void receipts.push(r), log: (e) => console.log("  hub:", e.event, "reason" in e ? e.reason : "agent" in e ? `${e.agent} slots=${e.slots} models=${e.models}` : "") });
let hub = mkHub();
let server = createServer();
let detach = attachLocutusLink(server, hub);
await new Promise<void>((r) => server.listen(18082, "127.0.0.1", r));

const dir = mkdtempSync(join(tmpdir(), "locutus-"));
writeFileSync(join(dir, "locutus.key"), HARDHAT1.slice(2) + "\n", { mode: 0o600 });
writeFileSync(join(dir, "locutus.toml"), `
key_file = "locutus.key"
listen = []
model = "qwen4-35b-a3b"
model_sha256 = "${"cd".repeat(32)}"
backend_url = "http://127.0.0.1:18090/v1"
backend_model = "qwen4-35b-a3b-ultra"
reasoning_effort = "low"
meter_file = "meter.json"
timeout_s = 60
[platform]
url = "ws://127.0.0.1:18082/locutus/link"
hub = "aihub.caloud.tw"
slots = 2
formats = ["openai", "anthropic"]
context = 262144
`);
const node = spawn(bin, ["run", "--config", join(dir, "locutus.toml")], { stdio: ["ignore", "pipe", "pipe"] });
node.stdout.on("data", (d) => process.stdout.write(`  node: ${d}`));
node.stderr.on("data", (d) => process.stdout.write(`  node! ${d}`));
const until = async (what: string, pred: () => boolean, ms = 90_000) => { const t = Date.now(); while (!pred()) { if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); } };
const ok = (name: string, cond: boolean, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`); if (!cond) process.exitCode = 1; };

try {
  console.log("1. 未登錄時被拒絕，登錄後自動重連");
  await new Promise((r) => setTimeout(r, 2500));
  ok("未登錄不在名單", hub.status().length === 0);
  registered = true;
  await until("link", () => Boolean(hub.status()[0]?.reportedAt));
  const st = hub.status()[0]!;
  ok("Strata 回報與平台代號", st.address === address && st.slots === 2 && st.models[0]!.id === "qwen4-35b-a3b" && st.models[0]!.context === 32768 && st.models[0]!.formats.join() === "openai,anthropic", JSON.stringify(st.models));

  ok("收到實際後端能力",st.models[0]?.maxOutputTokens===32760 && st.models[0]?.engine==="healthy" && st.models[0]?.state==="ready");
  ok("未驗證的模板只回報明列的工具能力", st.models[0]?.tools === true && st.models[0].parallelToolCalls === true && !st.models[0].toolChoice && !st.models[0].responseFormat);
  console.log("2. 串流");
  const body = JSON.stringify({ model: "qwen4-35b-a3b", stream: true, messages: [{ role: "user", content: "嗨" }] });
  let res = await hub.dispatch({ model: "qwen4-35b-a3b", path: "chat/completions", body });
  const text = await new Response(res.body).text();
  ok("狀態與型別", res.status === 200 && res.contentType === "text/event-stream");
  ok("內容原樣（含被切開的中文字）", text === 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":21,"completion_tokens":8}}\n\ndata: [DONE]\n\n');
  let rc = await res.receipt;
  ok("收據有效、用量正確", rc?.valid === true && rc.receipt.prompt === 21 && rc.receipt.output === 8, JSON.stringify(rc?.receipt && { p: rc.receipt.prompt, o: rc.receipt.output }));
  ok("後端收到自己的模型名稱與預設思考等級", seen.at(-1) === "/v1/chat/completions model=qwen4-35b-a3b-ultra effort=low", seen.at(-1));

  console.log("3. 非串流、Anthropic 格式");
  res = await hub.dispatch({ model: "qwen4-35b-a3b", path: "chat/completions", body: JSON.stringify({ model: "qwen4-35b-a3b", reasoning_effort: "high", messages: [] }) });
  ok("非串流內容", JSON.parse(await new Response(res.body).text()).choices[0].message.content === "你好");
  rc = await res.receipt;
  ok("非串流收據", rc?.valid === true && rc.receipt.prompt === 11 && rc.receipt.output === 5);
  ok("請求指定的思考等級不被覆蓋", seen.at(-1)!.endsWith("effort=high"), seen.at(-1));
  res = await hub.dispatch({ model: "qwen4-35b-a3b", path: "messages", body: JSON.stringify({ model: "qwen4-35b-a3b", max_tokens: 5, messages: [] }) });
  await new Response(res.body).text();
  rc = await res.receipt;
  ok("messages 收據（輸入含快取）", rc?.valid === true && rc.receipt.prompt === 10 && rc.receipt.output === 2);

  ok("messages 使用相同後端代號",seen.at(-1)?.includes("model=qwen4-35b-a3b-ultra ")===true);
  console.log("4. 節點不供應的模型");
  const e = await hub.dispatch({ model: "other", path: "chat/completions", body: "{}" }).catch((x) => x);
  ok("no_node", e.reason === "no_node");

  console.log("5. 串流途中取消");
  const ac = new AbortController();
  res = await hub.dispatch({ model: "qwen4-35b-a3b", path: "chat/completions", body: JSON.stringify({ model: "qwen4-35b-a3b", stream: true, slow: true, messages: [] }), signal: ac.signal });
  const reader = res.body.getReader();
  await reader.read();
  ac.abort();
  ok("串流以取消結束", await reader.read().then(() => false, (x) => x.reason === "aborted"));
  ok("沒有收據", (await res.receipt) === null);
  await until("backend sees the abort", () => aborted === 1, 10_000).then(() => ok("節點停止讀取後端", true), () => ok("節點停止讀取後端", false));
  ok("進行中歸零", hub.status()[0]!.inFlight === 0);

  console.log("6. 並行兩個請求");
  const two = await Promise.all([0, 1].map(async () => { const r = await hub.dispatch({ model: "qwen4-35b-a3b", path: "chat/completions", body }); await new Response(r.body).text(); return (await r.receipt)?.valid; }));
  ok("兩個都有有效收據", two.every(Boolean));

  console.log("7. 集線器重啟後節點自動重連");
  detach(); await new Promise<void>((r) => server.close(() => r()));
  hub = mkHub(); server = createServer(); detach = attachLocutusLink(server, hub);
  await new Promise<void>((r) => server.listen(18082, "127.0.0.1", r));
  await until("relink", () => Boolean(hub.status()[0]?.reportedAt));
  res = await hub.dispatch({ model: "qwen4-35b-a3b", path: "chat/completions", body });
  await new Response(res.body).text();
  ok("重連後可派單", (await res.receipt)?.valid === true);
  ok("保存的收據全部有效", receipts.length === 6 && receipts.every((r) => r.valid && r.nodeAddress === address && r.modelSha256 === "cd".repeat(32)), `n=${receipts.length}`);
  actualId="another-model";
  await until("mismatch",()=>hub.status()[0]?.models[0]?.issue==="id_mismatch",16000);
  ok("模型識別不符仍保持連線，禁止派送",hub.status()[0]?.models[0]?.engine==="healthy" && !hub.availableModels(new Set([address])).size);
  actualId="qwen4-35b-a3b-ultra";
  await until("ready",()=>hub.availableModels(new Set([address])).has("qwen4-35b-a3b"),16000);
  ok("名稱恢復後自動接單",hub.status()[0]?.models[0]?.state==="ready");
} finally {
  node.kill();
  detach(); server.close(); backend.close();
}
