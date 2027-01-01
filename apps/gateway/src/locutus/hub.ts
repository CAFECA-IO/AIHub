/**
 * Info: (20261219 - Luphia) Locutus 集線器：`borg-locutus-link/1` 的平台端（Borg `docs/spec/locutus-platform-link.md`）。
 *
 * 節點主動連進來並保持連線；集線器驗證它的 hello（地址要在登錄名單），之後把 OpenAI／Anthropic 格式的
 * 請求原文派給它，回應原樣串流回來，結束時節點附上簽章的收據。
 *
 * 這個檔案不碰網路：連線以 `LinkSocket` 表示，WebSocket 的接法在 `ws.ts`，測試可以直接餵訊框。
 */
import type { LocutusTiming } from "@aihub/db";
import { HubError } from "./errors";
import { fingerprint, Tokenizer, type TokenCount } from "./tokenizer";
import { locutusDiagnostics, locutusReady, locutusSupply, type LocutusLane, type LocutusQueue } from "@aihub/providers";
import { randomBytes, randomUUID } from "node:crypto";
import { verifyMessage } from "viem";
import {
  MAX_SKEW_S,
  QUEUE,
  formatOf,
  helloMessage,
  parseHello,
  parseModels,
  parseReceipt,
  receiptMessage,
  requestHash,
  type Hello,
  type LinkPath,
  type NodeModel,
  type Receipt,
} from "./proto";

/** Info: (20261219 - Luphia) 一條節點連線的傳送端 */
export interface LinkSocket {
  send(text: string): void;
  close(): void;
}

/** Info: (20261219 - Luphia) 集線器把連線上收到的事件交給這個物件 */
export interface LinkSession {
  /** Info: (20261219 - Luphia) 收到一個文字訊框 */
  message(text: string): void;
  /** Info: (20261219 - Luphia) 連線已關閉 */
  closed(): void;
}

export interface RegisteredNode {
  /** Info: (20261219 - Luphia) 後臺登錄的名稱 */
  name: string;
}

export interface ReceiptRecord {
  jobId: string;
  requestId: string | null;
  nodeAddress: string;
  requestHash: string;
  model: string;
  modelSha256: string;
  promptTokens: number;
  outputTokens: number;
  signature: string;
  valid: boolean;
  invalidReason: string | null;
}

export type HubEvent =
  | { event: "locutus_linked"; address: string; name: string; agent: string | null; slots: number; models: string[] }
  | { event: "locutus_unlinked"; address: string; reason: string }
  | { event: "locutus_refused"; address: string | null; reason: string }
  | { event: "locutus_receipt_invalid"; address: string; jobId: string; reason: string };

export interface HubDeps {
  /** Info: (20261219 - Luphia) 集線器的公開名稱（challenge 的 hub）。節點只簽給它設定的名稱，兩邊必須一致。 */
  name: string;
  /** Info: (20261219 - Luphia) 已登錄且啟用的節點；沒有回傳 null */
  findNode: (address: string) => Promise<RegisteredNode | null>;
  /** Info: (20261219 - Luphia) 驗證 EIP-191 簽章；預設用 viem */
  verify?: (address: string, message: string, signature: string) => Promise<boolean>;
  /** Info: (20261219 - Luphia) 收據（有效與無效的都會呼叫）；失敗不影響請求 */
  saveReceipt?: (r: ReceiptRecord) => Promise<void> | void;
  /** Info: (20261219 - Luphia) 節點通過驗證時呼叫（記錄最後連線時間）；失敗不影響連線 */
  onLinked?: (address: string, agent: string | null) => Promise<void> | void;
  log?: (e: HubEvent) => void;
  /** Info: (20261219 - Luphia) 毫秒 */
  now?: () => number;
  /** Info: (20261219 - Luphia) 等 hello 的時限，預設 15 秒 */
  helloTimeoutMs?: number;
  /** Info: (20270102 - Luphia) 出隊前確認節點授權、供應商與模型版本仍有效。 */
  canDispatch?: (address: string, model: string, revision?: string) => Promise<boolean>;
}

export { HubError } from "./errors";

export interface DispatchRequest {
  /** Info: (20261219 - Luphia) 節點宣告的模型 id（也必須是 body.model） */
  model: string;
  path: LinkPath;
  revision?: string;
  timing?: LocutusTiming;
  started?: number;
  maxWaitMs?: number;
  counted?: TokenCount | null;
  /** Info: (20261219 - Luphia) 請求的 JSON 原文；收據的請求雜湊以這段文字計算 */
  body: string;
  /** Info: (20261219 - Luphia) 閘道的請求編號；寫進收據紀錄，方便和請求紀錄對照 */
  requestId?: string;
  /** Info: (20261219 - Luphia) 呼叫端取消（用戶斷線、逾時）時通知節點停止 */
  signal?: AbortSignal;
}

export interface DispatchResponse {
  jobId: string;
  /** Info: (20261219 - Luphia) 處理這個請求的節點 */
  node: string;
  /** Info: (20261219 - Luphia) 節點後端的 HTTP 狀態與 content-type */
  status: number;
  contentType: string;
  /** Info: (20261219 - Luphia) 回應內容，依節點送來的順序；節點中途斷線或回報失敗時以錯誤結束 */
  body: ReadableStream<Uint8Array>;
  /** Info: (20261219 - Luphia) 回應結束後的收據；被取消、斷線或收據格式不對時為 null。valid 為 false 表示簽章或內容不符。 */
  receipt: Promise<{ receipt: Receipt; valid: boolean } | null>;
}

export interface NodeStatus {
  address: string;
  name: string;
  agent: string | null;
  slots: number;
  inFlight: number;
  queue: LocutusQueue;
  tokenizer: boolean;
  tokenizing: number;
  accepting: boolean;
  models: NodeModel[];
  linkedAt: number;
  reportedAt: number | null;
  /** Info: (20261219 - Luphia) 這條連線上收到的無效收據數 */
  invalidReceipts: number;
}

interface Job {
  request: DispatchRequest;
  queuedAt: number;
  sentAt: number | null;
  cancelled: boolean;
  queued: boolean;
  lane: LocutusLane;
  timer?: ReturnType<typeof setTimeout>;
  sha256: string;
  id: string;
  requestId: string | null;
  model: string;
  requestHash: string;
  /** Info: (20261219 - Luphia) 送出 head 之前 */
  pending: { resolve: (r: DispatchResponse) => void; reject: (e: HubError) => void } | null;
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  receipt: DispatchResponse["receipt"];
  settleReceipt: (r: { receipt: Receipt; valid: boolean } | null) => void;
  detach: () => void;
}

interface Node {
  address: string;
  name: string;
  hello: Hello;
  socket: LinkSocket;
  jobs: Map<string, Job>;
  tokenizer: Tokenizer;
  picking: boolean;
  interactiveStreak: number;
  linkedAt: number;
  reportedAt: number | null;
  invalidReceipts: number;
}

const REPORT_TTL_MS = 25_000;
const hasCapacity = (n: Node) => n.jobs.size < n.hello.slots + QUEUE;
// Info: (20270102 - Luphia) 先找空槽。全部滿載且等候人數相同時，讓即時請求避開正在跑長文的節點。
function compareLoad(a: Node, b: Node, lane?: LocutusLane) {
  const delay = (n: Node) => Math.max(0, n.jobs.size - n.hello.slots + 1);
  const activeBatches = (n: Node) => [...n.jobs.values()].filter((j) => j.sentAt !== null && j.lane === "batch").length;
  return delay(a) - delay(b) ||
    (lane === "interactive" && delay(a) > 0 ? activeBatches(a) - activeBatches(b) : 0) ||
    a.jobs.size - b.jobs.size;
}
const queueTimeout = () => new HubError(503, "Locutus queue wait limit reached. Retry later or use the batch queue.", "queue_timeout");

function queueState(n: Node, now: number): LocutusQueue {
  const lane = () => ({ running: 0, waiting: 0, oldestWaitMs: 0, cancelling: 0, awaitingOutput: 0, reasoning: 0, responding: 0, longestRunMs: 0 });
  const state = { interactive: lane(), batch: lane() };
  for (const job of n.jobs.values()) {
    const row = state[job.lane];
    if (job.sentAt === null) {
      row.waiting++;
      row.oldestWaitMs = Math.max(row.oldestWaitMs, now - job.queuedAt);
    } else if (job.cancelled) row.cancelling++;
    else {
      row.running++;
      row.longestRunMs = Math.max(row.longestRunMs, now - job.sentAt);
      if (job.request.timing?.firstVisibleMs !== undefined) row.responding++;
      else if (job.request.timing?.firstOutputMs !== undefined) row.reasoning++;
      else row.awaitingOutput++;
    }
  }
  return state;
}

const encoder = new TextEncoder();
const frame = (v: Record<string, unknown>) => JSON.stringify(v);

export class LocutusHub {
  private readonly events: { at: number; address: string; message: string }[] = [];
  private record(node: Node, message: string) {
    this.events.unshift({ at: this.now(), address: node.address, message });
    this.events.length = Math.min(20, this.events.length);
  }
  recentEvents() {
    return this.events.slice();
  }
  private readonly nodes = new Map<string, Node>();
  private readonly verify: NonNullable<HubDeps["verify"]>;
  private readonly now: () => number;

  constructor(private readonly deps: HubDeps) {
    this.verify =
      deps.verify ?? ((address, message, signature) => verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` }).catch(() => false));
    this.now = deps.now ?? Date.now;
  }

  /** Info: (20261219 - Luphia) 已連線的節點 */
  status(): NodeStatus[] {
    return [...this.nodes.values()].map((n) => ({
      address: n.address,
      name: n.name,
      agent: n.hello.agent,
      slots: n.hello.slots,
      inFlight: n.jobs.size,
      queue: queueState(n, this.now()),
      tokenizer: n.hello.tokenize === true,
      tokenizing: n.tokenizer.pending,
      accepting: hasCapacity(n),
      reportedAt: n.reportedAt,
      models:
        n.hello.reports && (n.reportedAt === null || this.now() - n.reportedAt > REPORT_TTL_MS)
          ? n.hello.models.map((m) => ({ ...m, state: n.reportedAt !== null ? ("expired" as const) : ("loading" as const) }))
          : n.hello.models,
      linkedAt: n.linkedAt,
      invalidReceipts: n.invalidReceipts,
    }));
  }

  /** Info: (20261219 - Luphia) 只計入仍獲授權且能接下相容請求的節點，依上游代號去重。 */
  availableModels(enabled: ReadonlySet<string>): Set<string> {
    return new Set(
      locutusSupply(
        this.status().filter((n) => enabled.has(n.address)),
        true,
      )
        .filter((m) => m.allowed.length)
        .map((m) => m.id),
    );
  }

  /** Info: (20261219 - Luphia) 已連線節點宣告的模型（同一個 id 只列一次，取第一個節點的宣告） */
  models(): NodeModel[] {
    const out = new Map<string, NodeModel>();
    for (const n of this.nodes.values()) for (const m of n.hello.models) if (!out.has(m.id)) out.set(m.id, m);
    return [...out.values()];
  }

  /** Info: (20261219 - Luphia) 切斷一個節點（後臺停用時）；進行中的請求以斷線處理 */
  disconnect(address: string, reason = "removed by the platform"): boolean {
    const node = this.nodes.get(address.toLowerCase());
    if (!node) return false;
    this.drop(node, reason, true);
    return true;
  }

  /** Info: (20261219 - Luphia) 接受一條新連線：送出 challenge，等節點的 hello */
  accept(socket: LinkSocket): LinkSession {
    const nonce = randomBytes(32).toString("hex");
    let node: Node | null = null;
    let state: "challenge" | "verifying" | "linked" | "closed" = "challenge";
    const refuse = (address: string | null, reason: string) => {
      if (state === "closed") return;
      state = "closed";
      clearTimeout(timer);
      this.deps.log?.({ event: "locutus_refused", address, reason });
      try {
        socket.send(frame({ t: "error", message: reason }));
      } catch {
        // Info: (20261219 - Luphia) 連線已經斷了
      }
      socket.close();
    };
    const timer = setTimeout(() => refuse(null, "no hello"), this.deps.helloTimeoutMs ?? 15_000);
    timer.unref?.();
    socket.send(frame({ t: "challenge", v: 1, reports: true, tokenize: true, nonce, hub: this.deps.name }));

    const hello = async (v: Record<string, unknown>) => {
      state = "verifying";
      clearTimeout(timer);
      const h = parseHello(v);
      if (typeof h === "string") return refuse(null, h);
      const fail = (reason: string) => refuse(h.address, reason);
      if (Math.abs(this.now() / 1000 - h.ts) > MAX_SKEW_S) return fail("ts is more than 120 s from the hub's clock");
      if (!(await this.verify(h.address, helloMessage(this.deps.name, nonce, h.address, h.ts), h.sig))) return fail("signature does not match the address");
      let registered: RegisteredNode | null;
      try {
        registered = await this.deps.findNode(h.address);
      } catch {
        return fail("the hub cannot check its node list right now");
      }
      if (!registered) return fail("this address is not registered with the platform");
      if ((state as string) === "closed") return; // Info: (20261219 - Luphia) 驗證期間連線已關
      // Info: (20261219 - Luphia) 同一個地址的新連線取代舊連線
      const old = this.nodes.get(h.address);
      if (old) this.drop(old, "replaced by a new link from the same address", true);
      node = { address: h.address, name: registered.name, hello: h, socket, jobs: new Map(), tokenizer: new Tokenizer(socket), picking: false, interactiveStreak: 0, linkedAt: this.now(), reportedAt: null, invalidReceipts: 0 };
      this.nodes.set(h.address, node);
      this.record(node, h.reports ? "已連線，等待模型回報" : "已連線，僅提供連線宣告");
      state = "linked";
      socket.send(frame({ t: "welcome", label: registered.name }));
      this.deps.log?.({ event: "locutus_linked", address: h.address, name: registered.name, agent: h.agent, slots: h.slots, models: h.models.map((m) => m.id) });
      void Promise.resolve(this.deps.onLinked?.(h.address, h.agent)).catch(() => {});
    };

    return {
      message: (text) => {
        if (state === "closed" || state === "verifying") return;
        let v: unknown;
        try {
          v = JSON.parse(text);
        } catch {
          return;
        }
        if (typeof v !== "object" || v === null) return;
        const o = v as Record<string, unknown>;
        if (state === "challenge") {
          if (o.t === "hello") void hello(o).catch(() => refuse(null, "hello could not be checked"));
          else refuse(null, "expected hello");
          return;
        }
        if (node && this.nodes.get(node.address) === node) this.onFrame(node, o);
      },
      closed: () => {
        clearTimeout(timer);
        const was = state;
        state = "closed";
        if (was === "linked" && node && this.nodes.get(node.address) === node) this.drop(node, "link closed", false);
      },
    };
  }

  private model(n: Node, req: DispatchRequest): NodeModel | undefined {
    if (n.hello.reports && (n.reportedAt === null || this.now() - n.reportedAt > REPORT_TTL_MS)) return;
    const model = n.hello.models.find((m) => m.id === req.model && locutusReady(m) && m.formats.includes(formatOf(req.path)));
    if (!model) return;
    if (req.counted && (!n.hello.tokenize || fingerprint(model) !== req.counted.fingerprint)) return;
    if (req.counted === null && n.hello.tokenize) return;
    return model;
  }

  /** Info: (20270102 - Luphia) 僅舊節點可用時明確標示估算。已協商的分詞錯誤不能降級。 */
  async tokenize(req: DispatchRequest, allowed: readonly string[]): Promise<TokenCount | null> {
    const candidates = [...this.nodes.values()].filter((n) => allowed.includes(n.address) && this.model(n, req));
    if (!candidates.length) throw new HubError(503, "Locutus model availability changed", "no_node");
    const exact = candidates.filter((n) => n.hello.tokenize);
    if (!exact.length) return null;
    const node = exact.filter((n) => n.tokenizer.pending < 2)
      .sort((a, b) => compareLoad(a, b) || a.tokenizer.pending - b.tokenizer.pending)[0];
    if (!node) throw new HubError(503, "All Locutus tokenizers are busy. Retry later.", "tokenizer");
    const result = await node.tokenizer.count(req, this.model(node, req)!);
    if (this.nodes.get(node.address) !== node || !this.model(node, { ...req, counted: result })) {
      throw new HubError(503, "Locutus model changed during tokenization", "no_node");
    }
    return result;
  }

  /** Info: (20270102 - Luphia) 先找空槽。等待中的原文留在閘道，確定可執行才交給節點。 */
  dispatch(req: DispatchRequest, allowed?: readonly string[]): Promise<DispatchResponse> {
    if (req.signal?.aborted) return Promise.reject(new HubError(499, "the request was cancelled", "aborted"));
    const lane = req.timing?.lane ?? "interactive";
    const candidates = [...this.nodes.values()].filter((n) => (!allowed || allowed.includes(n.address)) && this.model(n, req));
    if (!candidates.length) return Promise.reject(new HubError(503, "no Locutus node serving " + req.model + " is connected", "no_node"));
    const node = candidates.filter((n) => hasCapacity(n) &&
      (lane !== "batch" || queueState(n, this.now()).batch.waiting < QUEUE - 1)).sort((a, b) => compareLoad(a, b, lane))[0];
    if (!node) return Promise.reject(new HubError(503, "every Locutus node serving " + req.model + " is busy", "busy"));
    const id = randomUUID();
    const queued = node.jobs.size >= node.hello.slots;
    if (req.timing) req.timing.nodeAddress = node.address;
    if (queued && req.maxWaitMs === 0) {
      if (req.timing) req.timing.queueMs = 0;
      return Promise.reject(queueTimeout());
    }
    return new Promise<DispatchResponse>((resolve, reject) => {
      const { signal } = req;
      const hash = requestHash(req.body);
      let settleReceipt!: Job["settleReceipt"];
      const receipt = new Promise<{ receipt: Receipt; valid: boolean } | null>((r) => (settleReceipt = r));
      const onAbort = () => this.cancel(node, job);
      const job: Job = {
        id, request: { ...req }, lane, queued, queuedAt: this.now(), sentAt: null, cancelled: false,
        sha256: this.model(node, req)!.sha256,
        requestId: req.requestId ?? null,
        model: req.model,
        requestHash: hash,
        pending: { resolve, reject },
        controller: null,
        receipt,
        settleReceipt,
        detach: () => {
          clearTimeout(job.timer);
          signal?.removeEventListener("abort", onAbort);
        },
      };
      node.jobs.set(id, job);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (queued && req.maxWaitMs !== undefined) {
        job.timer = setTimeout(() => {
          if (node.jobs.has(id) && job.sentAt === null) this.release(node, job, queueTimeout());
        }, req.maxWaitMs);
      }
      void this.pump(node);
    });
  }

  // Info: (20270102 - Luphia) 同一類依到達順序。批次等待期間最多連續派三筆即時請求。
  private async pump(node: Node) {
    if (node.picking) return;
    node.picking = true;
    try {
      while (this.nodes.get(node.address) === node) {
        const waiting = [...node.jobs.values()].filter((j) => j.sentAt === null);
        if (node.jobs.size - waiting.length >= node.hello.slots || !waiting.length) return;
        const batch = waiting.find((j) => j.lane === "batch");
        const short = waiting.find((j) => j.lane === "interactive");
        const job = batch && (!short || node.interactiveStreak >= 3) ? batch : short!;
        const req = job.request;
        let authorized = true;
        if (job.queued && this.deps.canDispatch) {
          try {
            authorized = await this.deps.canDispatch(node.address, job.model, req.revision);
          } catch {
            authorized = false;
          }
          if (!node.jobs.has(job.id)) continue;
        }
        if (!authorized || this.model(node, req)?.sha256 !== job.sha256) {
          this.release(node, job, new HubError(503, "Locutus model no longer available", "no_node"));
          continue;
        }
        const now = this.now();
        const waited = job.queued ? Math.max(0, now - job.queuedAt) : 0;
        if (job.queued && req.maxWaitMs !== undefined && waited >= req.maxWaitMs) {
          this.release(node, job, queueTimeout());
          continue;
        }
        clearTimeout(job.timer);
        job.sentAt = now;
        if (req.timing) {
          req.timing.queueMs = waited;
          req.timing.dispatchedMs = Math.max(0, now - (req.started ?? job.queuedAt));
        }
        node.interactiveStreak = batch && job !== batch ? node.interactiveStreak + 1 : 0;
        try {
          node.socket.send(frame({ t: "job", id: job.id, path: req.path, body: req.body }));
          req.body = "";
        } catch {
          this.release(node, job, new HubError(503, "the Locutus node went away", "unlinked"));
        }
      }
    } finally {
      node.picking = false;
    }
  }

  private release(node: Node, job: Job, error: HubError | null) {
    node.jobs.delete(job.id);
    this.finish(job, error);
    void this.pump(node);
  }

  private cancel(node: Node, job: Job) {
    if (!node.jobs.has(job.id) || job.cancelled) return;
    const error = new HubError(499, "the request was cancelled", "aborted");
    if (job.sentAt === null) return this.release(node, job, error);
    job.cancelled = true;
    this.finish(job, error);
    try {
      node.socket.send(frame({ t: "cancel", id: job.id }));
    } catch {
      return this.drop(node, "cancel failed", true);
    }
    // Info: (20270102 - Luphia) l013 在後端工作退出時確認，舊版不回覆取消。
    if (!node.hello.tokenize) {
      node.jobs.delete(job.id);
      void this.pump(node);
    }
  }

  /** Info: (20261219 - Luphia) 結束一個請求：error 為 null 表示正常結束（串流關閉），否則拒絕或讓串流出錯 */
  private finish(job: Job, error: HubError | null): void {
    if (job.request.timing && job.sentAt === null) job.request.timing.queueMs = Math.max(0, this.now() - job.queuedAt);
    job.detach();
    if (job.pending) {
      job.pending.reject(error ?? new HubError(502, "the Locutus node ended the request without a response", "node"));
      job.pending = null;
    } else if (job.controller) {
      try {
        if (error) job.controller.error(error);
        else job.controller.close();
      } catch {
        // Info: (20261219 - Luphia) 呼叫端已經取消讀取
      }
    }
    job.controller = null;
    if (error) job.settleReceipt(null);
  }

  private drop(node: Node, reason: string, tell: boolean): void {
    if (this.nodes.get(node.address) === node) this.nodes.delete(node.address);
    node.tokenizer.close();
    for (const job of node.jobs.values()) this.finish(job, new HubError(503, "the Locutus node went away", "unlinked"));
    node.jobs.clear();
    if (tell) {
      try {
        node.socket.send(frame({ t: "error", message: reason }));
      } catch {
        // Info: (20261219 - Luphia) 連線已經斷了
      }
      node.socket.close();
    }
    this.record(node, "已中斷連線");
    this.deps.log?.({ event: "locutus_unlinked", address: node.address, reason });
  }

  private onFrame(node: Node, o: Record<string, unknown>): void {
    if (o.t === "report" && node.hello.reports) {
      const models = parseModels(o.models, true);
      if (typeof models === "string") return this.drop(node, models, true);
      if (node.reportedAt === null || this.now() - node.reportedAt > REPORT_TTL_MS || JSON.stringify(models) !== JSON.stringify(node.hello.models)) {
        this.record(
          node,
          models
            .map((m) => {
              const { engine, load } = locutusDiagnostics(m);
              return m.id + " · " + load + (m.engine ? " · 引擎" + engine : "");
            })
            .join("、")
            .slice(0, 500) || "已停止接單",
        );
      }
      node.hello.models = models;
      node.reportedAt = this.now();
      return;
    }
    const id = typeof o.id === "string" ? o.id : null;
    if (id && node.tokenizer.receive(id, o)) return;
    const job = id ? node.jobs.get(id) : undefined;
    if (!job) return; // Info: (20261219 - Luphia) 已取消或不認得的請求：忽略
    if (job.sentAt === null) return;
    if (job.cancelled) {
      if (o.t === "cancelled" || o.t === "end" || o.t === "fail") {
        node.jobs.delete(job.id);
        void this.pump(node);
      }
      return;
    }
    switch (o.t) {
      case "head": {
        if (!job.pending) return;
        const { resolve } = job.pending;
        job.pending = null;
        const body = new ReadableStream<Uint8Array>({
          start: (c) => void (job.controller = c),
          // Info: (20261219 - Luphia) 呼叫端不再讀取：通知節點停止
          cancel: () => this.cancel(node, job),
        });
        const status = typeof o.status === "number" && Number.isInteger(o.status) && o.status >= 100 && o.status <= 599 ? o.status : 502;
        resolve({ jobId: job.id, node: node.address, status, contentType: typeof o.type === "string" && o.type ? o.type : "application/json", body, receipt: job.receipt });
        return;
      }
      case "data": {
        if (job.pending || !job.controller || typeof o.chunk !== "string" || o.chunk.length === 0) return;
        job.controller.enqueue(encoder.encode(o.chunk));
        return;
      }
      case "end": {
        const hadHead = !job.pending;
        this.release(node, job, null);
        if (hadHead) void this.checkReceipt(node, job, o.receipt);
        return;
      }
      case "fail": {
        const status = typeof o.status === "number" && Number.isInteger(o.status) && o.status >= 400 && o.status <= 599 ? o.status : 502;
        const message = typeof o.message === "string" && o.message ? o.message.slice(0, 500) : "the Locutus node failed the request";
        this.release(node, job, new HubError(status, message, "node"));
        return;
      }
      default:
        return;
    }
  }

  private async checkReceipt(node: Node, job: Job, raw: unknown): Promise<void> {
    const r = parseReceipt(raw);
    if (!r) {
      node.invalidReceipts += 1;
      this.deps.log?.({ event: "locutus_receipt_invalid", address: node.address, jobId: job.id, reason: "malformed receipt" });
      job.settleReceipt(null);
      return;
    }

    let reason: string | null = null;
    if (r.id !== job.id) reason = "receipt is for another job";
    else if (r.address !== node.address) reason = "receipt names another address";
    else if (r.request !== job.requestHash) reason = "request hash does not match what was sent";
    else if (r.model !== job.model) reason = "receipt names another model";
    else if (r.model_sha256 !== job.sha256) reason = "model sha256 differs from the one declared at dispatch";
    else if (!(await this.verify(node.address, receiptMessage(r), r.sig))) reason = "signature does not match the node";
    if (reason) {
      node.invalidReceipts += 1;
      this.deps.log?.({ event: "locutus_receipt_invalid", address: node.address, jobId: job.id, reason });
    }
    job.settleReceipt({ receipt: r, valid: reason === null });
    try {
      await this.deps.saveReceipt?.({
        jobId: job.id,
        requestId: job.requestId,
        nodeAddress: node.address,
        requestHash: r.request,
        model: r.model,
        modelSha256: r.model_sha256,
        promptTokens: r.prompt,
        outputTokens: r.output,
        signature: r.sig,
        valid: reason === null,
        invalidReason: reason,
      });
    } catch {
      // Info: (20261219 - Luphia) 收據寫不進去不影響請求
    }
  }
}
