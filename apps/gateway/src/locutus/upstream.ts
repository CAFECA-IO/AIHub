/**
 * Info: (20261219 - Luphia) 把集線器當成一個 OpenAI 相容的上游：閘道的相容路徑照常準備請求、解析回應與計費，
 * 只有「送出去」這一步改成派給 Locutus 節點。另外是 Locutus 模型的請求限制（思考等級、輸出上限、上下文）。
 */
import { BadRequestError, sseData, type CompatRequest, type ModelInfo } from "@aihub/providers";
import { HubError, type DispatchRequest, type DispatchResponse } from "./hub";

export type LocutusDispatch = (req: DispatchRequest) => Promise<DispatchResponse>;

/**
 * Info: (20261219 - Luphia) 派給節點並包成 Response。沒有節點、節點都滿、節點在回應之前失敗時，回傳帶錯誤內容的 Response
 * （由相容路徑的上游錯誤處理轉成對外的錯誤）；呼叫端自己取消時丟出例外。
 */
export async function locutusFetch(dispatch: LocutusDispatch, req: DispatchRequest, o: { aggregate?: boolean; onFirstOutput?: () => void } = {}): Promise<Response> {
  let res: DispatchResponse;
  try {
    res = await dispatch(o.aggregate ? { ...req, body: streamingBody(req.body) } : req);
  } catch (e) {
    if (!(e instanceof HubError) || e.reason === "aborted") throw e;
    const type = e.reason === "no_node" ? "locutus_unavailable" : e.reason === "busy" ? "locutus_busy" : e.reason === "unlinked" ? "locutus_unlinked" : "locutus_node_error";
    // Info: (20261219 - Luphia) 節點回報的 4xx（不供應這個模型或格式）是平臺的設定問題，不是呼叫端的請求錯誤：一律以 503 表示暫時不可用
    const status = e.reason === "node" && e.status >= 500 && e.status !== 503 ? 502 : 503;
    return Response.json({ error: { type, message: e.message } }, { status, headers: e.reason === "busy" ? { "retry-after": "10" } : {} });
  }
  // Info: (20261219 - Luphia) 沒有讀取收據的人：避免未處理的拒絕（收據由集線器自己保存）
  void res.receipt.catch(() => {});
  if (o.aggregate && res.status === 200 && /event-stream/i.test(res.contentType)) return aggregateCompletion(res.body, o.onFirstOutput);
  return new Response(res.body, { status: res.status, headers: { "content-type": res.contentType } });
}

/**
 * Info: (20261219 - Luphia) 對節點一律用串流（Borg 的要求）：節點的取消要等後端送出下一段資料才生效，非串流請求只能等整個算完，
 * 逾時或節點收尾時 GPU 會被白白佔住。呼叫端要非串流回應時，由閘道把串流組回一個完整的回應。
 */
function streamingBody(body: string): string {
  const v = JSON.parse(body) as Record<string, unknown>;
  return JSON.stringify({ ...v, stream: true, stream_options: { ...(v.stream_options as object | undefined), include_usage: true } });
}

type Delta = { role?: string; content?: string | null; reasoning_content?: string | null; refusal?: string | null; tool_calls?: { index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }[] };
type Chunk = { id?: string; created?: number; model?: string; system_fingerprint?: string; choices?: { index?: number; delta?: Delta; finish_reason?: string | null }[]; usage?: unknown; error?: unknown };

/** Info: (20261219 - Luphia) 把 Chat Completions 的串流組成非串流的回應。串流中有錯誤事件，或沒有正常結束，回 502。 */
export async function aggregateCompletion(stream: ReadableStream<Uint8Array>, onFirstOutput?: () => void): Promise<Response> {
  const head: { id?: string; created?: number; model?: string; system_fingerprint?: string } = {};
  const choices = new Map<number, { content: string; reasoning: string; refusal: string; tools: Map<number, { id: string; type: string; name: string; args: string }>; finish: string | null }>();
  let usage: unknown;
  let done = false;
  for await (const data of sseData(stream)) {
    if (data === "[DONE]") {
      done = true;
      continue;
    }
    let c: Chunk;
    try {
      c = JSON.parse(data) as Chunk;
    } catch {
      continue;
    }
    if (c.error) return Response.json({ error: c.error }, { status: 502 });
    head.id ??= c.id;
    head.created ??= c.created;
    head.model ??= c.model;
    head.system_fingerprint ??= c.system_fingerprint;
    if (c.usage) usage = c.usage;
    for (const ch of c.choices ?? []) {
      const i = ch.index ?? 0;
      const acc = choices.get(i) ?? { content: "", reasoning: "", refusal: "", tools: new Map(), finish: null };
      choices.set(i, acc);
      const d = ch.delta ?? {};
      if (onFirstOutput && (d.content || d.reasoning_content || d.refusal || d.tool_calls?.length)) {
        onFirstOutput();
        onFirstOutput = undefined;
      }
      if (typeof d.content === "string") acc.content += d.content;
      if (typeof d.reasoning_content === "string") acc.reasoning += d.reasoning_content;
      if (typeof d.refusal === "string") acc.refusal += d.refusal;
      for (const tc of d.tool_calls ?? []) {
        const k = tc.index ?? acc.tools.size;
        const t = acc.tools.get(k) ?? { id: "", type: "function", name: "", args: "" };
        acc.tools.set(k, t);
        if (tc.id) t.id = tc.id;
        if (tc.type) t.type = tc.type;
        if (tc.function?.name) t.name += tc.function.name;
        if (tc.function?.arguments) t.args += tc.function.arguments;
      }
      if (ch.finish_reason) acc.finish = ch.finish_reason;
    }
  }
  const finished = [...choices.values()].some((c) => c.finish !== null);
  if (!done && !finished) return Response.json({ error: { type: "upstream_stream_interrupted", message: "The Locutus node's response ended before it was complete." } }, { status: 502 });
  return Response.json({
    id: head.id ?? "",
    object: "chat.completion",
    created: head.created ?? Math.floor(Date.now() / 1000),
    model: head.model ?? "",
    ...(head.system_fingerprint ? { system_fingerprint: head.system_fingerprint } : {}),
    choices: [...choices.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, c]) => {
        const tools = [...c.tools.entries()].sort(([a], [b]) => a - b).map(([, t]) => ({ id: t.id, type: t.type, function: { name: t.name, arguments: t.args } }));
        return {
          index,
          message: {
            role: "assistant",
            content: c.content || (tools.length ? null : ""),
            ...(c.reasoning ? { reasoning_content: c.reasoning } : {}),
            ...(c.refusal ? { refusal: c.refusal } : {}),
            ...(tools.length ? { tool_calls: tools } : {}),
          },
          finish_reason: c.finish ?? "stop",
        };
      }),
    ...(usage ? { usage } : {}),
  });
}

/** Info: (20261219 - Luphia) 沒指定 max_tokens 時的輸出上限：Qwen4 的思考 token 很多，A6000 上 16,384 token 約 4 分鐘（PLAN 18.5） */
export const LOCUTUS_DEFAULT_MAX_TOKENS = 16_384;
/** Info: (20261219 - Luphia) 請求沒指定時的思考等級 */
export const LOCUTUS_DEFAULT_EFFORT = "low";

export const TOOL_CHOICE_ERROR = "The Locutus model did not return the requested tool call. Check tool_choice, the declared functions and the output token limit.";

// Info: (20270101 - Luphia) 閘道只支援一個回答，禁止把收集器沒有檢驗的第二個回答或異常索引轉交用戶端。
export function validToolEvent(event: unknown): boolean {
  const chunk = event as Chunk | null;
  const choices = chunk?.choices;
  if (!choices) return !!chunk?.usage;
  if (!Array.isArray(choices) || choices.length > 1) return false;
  if (!choices.length) return true;
  const first = choices[0];
  if (!first || (first.index ?? 0) !== 0 || !first.delta || typeof first.delta !== "object") return false;
  const calls = first.delta.tool_calls;
  return calls == null || (Array.isArray(calls) && calls.every((call) =>
    typeof call?.index === "number" && Number.isSafeInteger(call.index) && call.index >= 0 && call.index < 65536 &&
    (call.type == null || call.type === "function") &&
    (call.id == null || typeof call.id === "string") &&
    (call.function?.name == null || typeof call.function.name === "string") &&
    (call.function?.arguments == null || typeof call.function.arguments === "string")
  ));
}

// Info: (20270101 - Luphia) 檢查實際回應，避免把輸出遭截斷、工具名稱錯誤或沒有工具的回答當成成功。
export function forcedToolCheck(body: Record<string, unknown>) {
  const choice = body.tool_choice as { function?: { name?: string } } | string | undefined;
  const named = typeof choice === "object" ? choice?.function?.name : undefined;
  if (!named && choice !== "required") return null;
  const allowed = new Set((body.tools as { function: { name: string } }[]).map((t) => t.function.name));
  return (message: Record<string, unknown> | undefined, finish?: string | null) => {
    const calls = message?.tool_calls;
    if (finish !== "tool_calls" || !Array.isArray(calls) || !calls.length || (body.parallel_tool_calls === false && calls.length > 1)) return false;
    const ids = new Set<string>();
    return calls.every((call) => {
      const fn = call?.function;
      if (call?.type !== "function" || !allowed.has(fn?.name) || (named && named !== fn.name) || typeof fn.arguments !== "string") return false;
      if (typeof call.id !== "string" || !call.id.trim() || ids.has(call.id)) return false;
      ids.add(call.id);
      try {
        const args = JSON.parse(fn.arguments);
        return args !== null && typeof args === "object" && !Array.isArray(args);
      } catch {
        return false;
      }
    });
  };
}
/** Info: (20261219 - Luphia) 這些等級降為 high：建議的思考上限會用掉整個上下文 */
const CAPPED_EFFORTS = new Set(["xhigh", "max"]);

/**
 * Info: (20261219 - Luphia) Locutus 模型的請求限制，套在已經準備好的相容請求上：
 * - 未指定思考等級時通常用 low。DeepSeek 的強制工具與結構化輸出預設直接回答，明示的思考等級優先。
 * - 沒指定輸出上限時用 16,384（仍受模型的 maxOutputTokens 限制）
 * - 估計的輸入超過上下文長度回 400；輸入加輸出超過時把輸出上限調降到放得下
 * 回傳被調整的參數名稱（寫進 x-aihub-adjusted）。
 */
export function applyLocutusPolicy(t: CompatRequest, model: ModelInfo): string[] {
  const adjusted: string[] = [];
  const effort = t.body.reasoning_effort;
  if (effort === undefined || effort === null) {
    const direct = model.upstreamId === "deepseek-v4.1-flash-1214" &&
      (t.body.tool_choice === "required" || typeof t.body.tool_choice === "object" || !!t.body.response_format);
    if (model.capabilities?.reasoning === true) t.body.reasoning_effort = direct ? "none" : LOCUTUS_DEFAULT_EFFORT;
  }
  // Info: (20261219 - Luphia) 節點的後端（Strata）把「不思考」寫成 none
  else if (typeof effort === "string" && effort.toLowerCase() === "off") t.body.reasoning_effort = "none";
  else if (typeof effort === "string" && CAPPED_EFFORTS.has(effort.toLowerCase())) {
    t.body.reasoning_effort = "high";
    adjusted.push("reasoning_effort");
  }

  let max = t.maxTokensExplicit ? t.maxTokens : Math.min(LOCUTUS_DEFAULT_MAX_TOKENS, model.maxOutputTokens ?? Infinity);
  if (model.contextWindow !== null) {
    const room = model.contextWindow - t.estimatedInputTokens;
    if (room < 1) throw new BadRequestError(`This request is too long for \`${model.id}\`: about ${t.estimatedInputTokens} input tokens, the context window is ${model.contextWindow}.`, "messages");
    if (max > room) {
      max = room;
      if (t.maxTokensExplicit) adjusted.push("max_tokens");
    }
  }
  t.maxTokens = max;
  t.body[t.maxTokensParam] = max;
  return adjusted;
}
