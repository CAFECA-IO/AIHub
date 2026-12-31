/**
 * Info: (20261219 - Luphia) Locutus 集線器：`borg-locutus-link/1` 的平台端（Borg `docs/spec/locutus-platform-link.md`）。
 *
 * 節點主動連進來並保持連線；集線器驗證它的 hello（地址要在登錄名單），之後把 OpenAI／Anthropic 格式的
 * 請求原文派給它，回應原樣串流回來，結束時節點附上簽章的收據。
 *
 * 這個檔案不碰網路：連線以 `LinkSocket` 表示，WebSocket 的接法在 `ws.ts`，測試可以直接餵訊框。
 */
import { locutusDiagnostics, locutusReady, locutusSupply } from "@aihub/providers";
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
}

/** Info: (20261219 - Luphia) 派單失敗：沒有節點、節點忙碌、節點在送出開頭前失敗或斷線 */
export class HubError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Info: (20261219 - Luphia) no_node：沒有節點供應這個模型；busy：都滿了；node：節點回報失敗；unlinked：節點斷線；aborted：呼叫端取消 */
    readonly reason: "no_node" | "busy" | "node" | "unlinked" | "aborted",
  ) {
    super(message);
    this.name = "HubError";
  }
}

export interface DispatchRequest {
  /** Info: (20261219 - Luphia) 節點宣告的模型 id（也必須是 body.model） */
  model: string;
  path: LinkPath;
  revision?: string;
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
  accepting: boolean;
  models: NodeModel[];
  linkedAt: number;
  reportedAt: number | null;
  /** Info: (20261219 - Luphia) 這條連線上收到的無效收據數 */
  invalidReceipts: number;
}

interface Job {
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
  linkedAt: number;
  reportedAt: number | null;
  invalidReceipts: number;
}

const REPORT_TTL_MS = 25_000;
const hasCapacity = (n: Node) => n.jobs.size < n.hello.slots + QUEUE;
// Info: (20270101 - Luphia) 先找空槽，全部滿載才比較等待人數。同等條件保留原有最少工作數優先。
function compareLoad(a: Node, b: Node) {
  const delay = (n: Node) => Math.max(0, n.jobs.size - n.hello.slots + 1);
  return delay(a) - delay(b) || a.jobs.size - b.jobs.size;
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
    socket.send(frame({ t: "challenge", v: 1, reports: true, nonce, hub: this.deps.name }));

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
      node = { address: h.address, name: registered.name, hello: h, socket, jobs: new Map(), linkedAt: this.now(), reportedAt: null, invalidReceipts: 0 };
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

  /**
   * Info: (20270101 - Luphia) 優先派給有空槽的節點。在節點送出回應開頭（head）時完成；
   * 沒有節點、節點都滿、或節點在開頭之前失敗時丟出 HubError。
   */
  dispatch(req: DispatchRequest, allowed?: readonly string[]): Promise<DispatchResponse> {
    if (req.signal?.aborted) return Promise.reject(new HubError(499, "the request was cancelled", "aborted"));
    const format = formatOf(req.path);
    let best: Node | null = null;
    let serving = false;
    for (const n of this.nodes.values()) {
      if (allowed && !allowed.includes(n.address)) continue;
      if (n.hello.reports && (n.reportedAt === null || this.now() - n.reportedAt > REPORT_TTL_MS)) continue;
      if (!n.hello.models.some((m) => m.id === req.model && locutusReady(m) && m.formats.includes(format))) continue;
      serving = true;
      if (!hasCapacity(n)) continue;
      if (!best || compareLoad(n, best) < 0) best = n;
    }
    if (!serving) return Promise.reject(new HubError(503, `no Locutus node serving ${req.model} is connected`, "no_node"));
    if (!best) return Promise.reject(new HubError(503, `every Locutus node serving ${req.model} is busy`, "busy"));
    const node = best;
    const id = randomUUID();

    return new Promise<DispatchResponse>((resolve, reject) => {
      let settleReceipt!: Job["settleReceipt"];
      const receipt = new Promise<{ receipt: Receipt; valid: boolean } | null>((r) => (settleReceipt = r));
      const onAbort = () => {
        if (node.jobs.get(id) !== job) return;
        node.jobs.delete(id);
        try {
          node.socket.send(frame({ t: "cancel", id }));
        } catch {
          // Info: (20261219 - Luphia) 連線已經斷了
        }
        this.finish(job, new HubError(499, "the request was cancelled", "aborted"));
      };
      const job: Job = {
        id,
        sha256: node.hello.models.find((m) => m.id === req.model)!.sha256,
        requestId: req.requestId ?? null,
        model: req.model,
        requestHash: requestHash(req.body),
        pending: { resolve, reject },
        controller: null,
        receipt,
        settleReceipt,
        detach: () => req.signal?.removeEventListener("abort", onAbort),
      };
      node.jobs.set(id, job);
      req.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        node.socket.send(frame({ t: "job", id, path: req.path, body: req.body }));
      } catch {
        node.jobs.delete(id);
        this.finish(job, new HubError(503, "the Locutus node went away", "unlinked"));
      }
    });
  }

  /** Info: (20261219 - Luphia) 結束一個請求：error 為 null 表示正常結束（串流關閉），否則拒絕或讓串流出錯 */
  private finish(job: Job, error: HubError | null): void {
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
    const job = id ? node.jobs.get(id) : undefined;
    if (!job) return; // Info: (20261219 - Luphia) 已取消或不認得的請求：忽略
    switch (o.t) {
      case "head": {
        if (!job.pending) return;
        const { resolve } = job.pending;
        job.pending = null;
        const body = new ReadableStream<Uint8Array>({
          start: (c) => void (job.controller = c),
          // Info: (20261219 - Luphia) 呼叫端不再讀取：通知節點停止
          cancel: () => {
            if (node.jobs.get(job.id) !== job) return;
            node.jobs.delete(job.id);
            job.controller = null;
            job.detach();
            job.settleReceipt(null);
            try {
              node.socket.send(frame({ t: "cancel", id: job.id }));
            } catch {
              // Info: (20261219 - Luphia) 連線已經斷了
            }
          },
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
        node.jobs.delete(job.id);
        const hadHead = !job.pending;
        this.finish(job, null);
        if (hadHead) void this.checkReceipt(node, job, o.receipt);
        return;
      }
      case "fail": {
        node.jobs.delete(job.id);
        const status = typeof o.status === "number" && Number.isInteger(o.status) && o.status >= 400 && o.status <= 599 ? o.status : 502;
        const message = typeof o.message === "string" && o.message ? o.message.slice(0, 500) : "the Locutus node failed the request";
        this.finish(job, new HubError(status, message, "node"));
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
