import { randomUUID } from "node:crypto";
import { HubError } from "./errors";
import type { DispatchRequest, LinkSocket } from "./hub";
import type { NodeModel } from "./proto";

export interface TokenCount {
  tokens: number;
  context: number;
  fingerprint: string;
}

export type LocutusTokenize = (req: DispatchRequest) => Promise<TokenCount | null>;

// Info: (20270102 - Luphia) 分詞結果只適用於相同的模型檔、引擎與對話設定。不能跨版本派單。
export function fingerprint(m: NodeModel) {
  return JSON.stringify([m.id, m.sha256, m.engineVersion, m.context, m.maxOutputTokens, m.preserveReasoning]);
}

const unavailable = () => new HubError(503, "Locutus tokenizer unavailable. Retry with the same request.", "tokenizer");

/** Info: (20270102 - Luphia) 每條已授權的連線各自追蹤 CPU 分詞，與 GPU 排隊、計費及簽章收據分開。 */
export class Tokenizer {
  private readonly waiting = new Map<string, (frame: Record<string, unknown> | HubError) => void>();
  constructor(private readonly socket: LinkSocket) {}

  get pending() { return this.waiting.size; }

  count(req: DispatchRequest, model: NodeModel): Promise<TokenCount> {
    if (this.pending >= 2 || req.path !== "chat/completions") return Promise.reject(unavailable());
    const id = randomUUID();
    return new Promise<TokenCount>((resolve, reject) => {
      const abort = () => finish(new HubError(499, "the request was cancelled", "aborted"));
      const timer = setTimeout(() => finish(unavailable()), 30_000);
      const finish = (reply: Record<string, unknown> | HubError) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        req.signal?.removeEventListener("abort", abort);
        if (reply instanceof HubError) return reject(reply);
        if (reply.t === "fail" && reply.status === 400) {
          return reject(new HubError(400, "Strata could not tokenize these messages. Check the chat, tools and response format.", "invalid_input"));
        }
        const { count, context } = reply;
        if (reply.t !== "tokenized" || typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0 ||
            typeof context !== "number" || !Number.isSafeInteger(context) || context <= 8 || context > 0x7fffffff ||
            (model.context !== null && context < model.context)) return reject(unavailable());
        resolve({ tokens: count, context, fingerprint: fingerprint(model) });
      };
      if (req.signal?.aborted) return abort();
      this.waiting.set(id, finish);
      req.signal?.addEventListener("abort", abort, { once: true });
      try {
        this.socket.send(JSON.stringify({ t: "tokenize", id, path: req.path, body: req.body }));
      } catch {
        finish(unavailable());
      }
    });
  }

  receive(id: string, frame: Record<string, unknown>) {
    const finish = this.waiting.get(id);
    if (!finish) return false;
    finish(frame);
    return true;
  }

  close() {
    for (const finish of this.waiting.values()) finish(unavailable());
  }
}
