import type { ModelCapabilities } from "./capabilities";

/** Info: (20261226 - Luphia) 啟動階段只用於顯示，不可視為就緒。 */
export const locutusStages = {
  weights_download: "下載模型權重",
  weights_verify: "校驗模型權重",
  engine_check: "檢查引擎",
  engine_download: "下載引擎",
  model_prepare: "準備模型檔案",
  model_loading: "載入模型",
} as const;

export interface LocutusReport extends Partial<ModelCapabilities> {
  id: string;
  sha256: string;
  formats: string[];
  vision?: boolean;
  startup?: keyof typeof locutusStages;
  engineVersion?: string;
  /** Info: (20261226 - Luphia) 模板可保留前輪推理內容，與產生新推理內容分開判定。 */
  preserveReasoning?: boolean;
  context: number | null;
  maxOutputTokens?: number;
  engine?: "healthy" | "unhealthy";
  issue?: keyof typeof locutusIssues;
  state?: "ready" | "loading" | "unloaded" | "unhealthy" | "expired";
}

export const locutusIssues = {
  id_mismatch: "模型識別不符",
  probe_failed: "後端檢查失敗",
  empty_list: "模型清單為空",
  invalid_response: "模型回應格式異常",
  not_ready: "引擎尚未載入模型",
  model_failed: "模型運行異常",
} as const;

/** Info: (20261220 - Luphia) 舊版沒有獨立引擎狀態。失效後不沿用最後一次健康結果。 */
export function locutusDiagnostics(m: LocutusReport) {
  const stale = m.state === "expired";
  if (m.state === "loading" && m.startup && !m.issue) return { engine: "啟動中", load: locutusStages[m.startup] };
  const engine = stale ? "回報逾時" : m.engine === "healthy" ? "正常" : m.engine === "unhealthy" ? "異常" : "未回報";
  const load = stale
    ? "未知"
    : m.issue
      ? locutusIssues[m.issue]
      : m.state === "unloaded"
        ? m.engine
          ? "已卸載"
          : "未確認載入（舊版回報）"
        : m.state === "loading"
          ? "載入中"
          : m.state === "unhealthy"
            ? "健康檢查失敗"
            : m.state === "ready"
              ? "已載入"
              : "僅連線宣告";
  return { engine, load };
}

export function locutusReady(m: LocutusReport) {
  return !m.startup && !m.issue && m.engine !== "unhealthy" && (!m.state || m.state === "ready");
}

// Info: (20270101 - Luphia) 與 borg-locutus-link/1 一致。inFlight 包含已開始以及等待中的請求。
export const LOCUTUS_QUEUE_LIMIT = 3;

interface Capacity {
  slots?: number;
  inFlight?: number;
  queue?: LocutusQueue;
  tokenizer?: boolean;
  tokenizing?: number;
  accepting: boolean;
}

export function locutusCapacity(nodes: readonly Capacity[]) {
  let active = 0, queued = 0, slots = 0;
  let idle = false;
  for (const n of nodes) {
    const count = n.inFlight ?? 0;
    const available = n.slots ?? 0;
    const waiting = n.queue ? n.queue.interactive.waiting + n.queue.batch.waiting : Math.max(0, count - available);
    active += count - waiting;
    slots += available;
    queued += waiting;
    if (n.accepting && count < available) idle = true;
  }
  const limit = nodes.length * LOCUTUS_QUEUE_LIMIT;
  const accepting = nodes.some((n) => n.accepting);
  const label = !accepting
    ? queued && queued >= limit ? `佇列已滿（${queued} 筆）` : "暫不可用"
    : idle || !slots ? "可接單" : queued ? `已有 ${queued} 筆排隊` : "滿載，新請求需排隊";
  return { active, queued, slots, limit, label, idle };
}

interface Source extends Capacity {
  address: string;
  name: string;
  linkedAt: number;
  models: LocutusReport[];
}

/** Info: (20261219 - Luphia) 同名模型以最早連線且就緒的版本為準，不因佇列滿載而改派不同雜湊。 */
export function locutusSupply(nodes: Source[], enabled: boolean) {
  const groups = new Map<string, { node: Source; model: LocutusReport }[]>();
  for (const node of [...nodes].sort((a, b) => a.linkedAt - b.linkedAt)) {
    for (const model of node.models) {
      const group = groups.get(model.id) ?? [];
      group.push({ node, model });
      groups.set(model.id, group);
    }
  }
  return [...groups].map(([id, sources]) => {
    const test = /^(mock|test|fake)([._:-]|$)/i.test(id);
    const valid = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(id);
    const ready = sources.filter(({ model: m }) => locutusReady(m) && m.formats.includes("openai") && /^[a-f0-9]{64}$/i.test(m.sha256));
    const hash = ready[0]?.model.sha256;
    const same = ready.filter((x) => x.model.sha256 === hash);
    const eligible = enabled && valid && !test ? same : [];
    const allowed = eligible.filter((x) => x.node.accepting);
    const capacity = locutusCapacity(eligible.map((x) => x.node));
    const specs = (same.length ? same : sources).map((x) => x.model);
    const limit = (key: "context" | "maxOutputTokens") => (specs.every((m) => m[key]) ? Math.min(...specs.map((m) => m[key]!)) : null);
    const all = (key: "tools" | "parallelToolCalls" | "reasoning") => specs.every((m) => m[key] === true);
    const capabilities: ModelCapabilities = {
      tools: all("tools"),
      parallelToolCalls: all("tools") && all("parallelToolCalls"),
      reasoning: all("reasoning"),
      toolChoice: !all("tools") ? "auto" : specs.every((m) => m.toolChoice === "any") ? "any" : specs.every((m) => m.toolChoice === "required" || m.toolChoice === "any") ? "required" : "auto",
      responseFormat: specs.every((m) => m.responseFormat === "json_schema")
        ? "json_schema"
        : specs.every((m) => m.responseFormat === "json_schema" || m.responseFormat === "json_object")
          ? "json_object"
          : "none",
    };
    const context = limit("context"),
      maxOutputTokens = limit("maxOutputTokens");
    const revision = JSON.stringify([hash, context, maxOutputTokens, capabilities]);
    return { id, test, valid, sources, hash, conflict: ready.length > same.length, allowed: allowed.map((x) => x.node.address), capacity, context, maxOutputTokens, capabilities, revision };
  });
}

// Info: (20270102 - Luphia) 以含聊天模板的輸入長度分流。即時等待上限不包含已派送後的推理。
export const LOCUTUS_INTERACTIVE_LIMIT = 128 * 1024;
export const LOCUTUS_INTERACTIVE_WAIT_MS = 10_000;
export const LOCUTUS_BATCH_WAIT_MS = 600_000;
export type LocutusLane = "interactive" | "batch";
export type LocutusQueue = Record<LocutusLane, {
  running: number;
  waiting: number;
  oldestWaitMs: number;
  cancelling: number;
  awaitingOutput: number;
  reasoning: number;
  responding: number;
  longestRunMs: number;
}>;

export function locutusLane(inputTokens: number, batch = false): LocutusLane {
  return batch || inputTokens > LOCUTUS_INTERACTIVE_LIMIT ? "batch" : "interactive";
}
