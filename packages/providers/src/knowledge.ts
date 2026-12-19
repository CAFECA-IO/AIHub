/**
 * Info: (20261219 - Luphia) 知識經驗的內容整理：把一次成功呼叫的輸入與輸出整理成一筆紀錄。
 * 圖片等內嵌的二進位資料以「[省略]」取代，避免單筆過大；網址形式的圖片保留網址。
 */

const OMITTED = "[binary data omitted]";

/** Info: (20261219 - Luphia) 深複製並移除內嵌的二進位資料（data: URI、Anthropic 的 base64 來源） */
export function scrubBinary<T>(value: T): T {
  if (typeof value === "string") return (value.length > 256 && value.startsWith("data:") ? OMITTED : value) as T;
  if (Array.isArray(value)) return value.map((v) => scrubBinary(v)) as T;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = o.type === "base64" && k === "data" && typeof v === "string" ? OMITTED : scrubBinary(v);
    return out as T;
  }
  return value;
}

/** Info: (20261219 - Luphia) 列表用的摘要：最後一則使用者訊息的文字開頭 */
export function previewOf(messages: unknown, max = 120): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown } | null;
    if (m?.role !== "user") continue;
    const c = m.content;
    const text =
      typeof c === "string"
        ? c
        : Array.isArray(c)
          ? c
              .map((p) => (p && typeof p === "object" && (p as { type?: unknown }).type === "text" ? String((p as { text?: unknown }).text ?? "") : ""))
              .filter(Boolean)
              .join(" ")
          : "";
    const flat = text.replace(/\s+/g, " ").trim();
    if (flat) return flat.length > max ? `${flat.slice(0, max)}…` : flat;
  }
  return "";
}

const PASS_CHAT = ["tools", "tool_choice", "response_format"] as const;
const PASS_MESSAGES = ["system", "tools", "tool_choice"] as const;

/** Info: (20261219 - Luphia) OpenAI 相容格式的一筆知識經驗：請求的 messages 後面接上模型的回覆 */
export function chatRecord(req: Record<string, unknown>, model: string, assistant: Record<string, unknown>) {
  const rec: Record<string, unknown> = { format: "chat", model, created: new Date().toISOString(), messages: [...((req.messages as unknown[]) ?? []), assistant] };
  for (const k of PASS_CHAT) if (req[k] !== undefined && req[k] !== null) rec[k] = req[k];
  return scrubBinary(rec);
}

/** Info: (20261219 - Luphia) Anthropic 原生格式的一筆知識經驗：content 維持 Anthropic 的內容區塊 */
export function messagesRecord(req: Record<string, unknown>, model: string, content: unknown[]) {
  const rec: Record<string, unknown> = { format: "messages", model, created: new Date().toISOString() };
  for (const k of PASS_MESSAGES) if (req[k] !== undefined && req[k] !== null) rec[k] = req[k];
  rec.messages = [...((req.messages as unknown[]) ?? []), { role: "assistant", content }];
  return scrubBinary(rec);
}

/** Info: (20261219 - Luphia) 從 OpenAI 相容的串流事件組回完整的 assistant 訊息（文字、思考、工具呼叫） */
export class CompatCollector {
  private content = "";
  private reasoning = "";
  private tools: { id?: string; type?: string; function: { name: string; arguments: string } }[] = [];

  feed(ev: unknown): void {
    const choices = (ev as { choices?: { delta?: Record<string, unknown> }[] } | null)?.choices;
    const d = Array.isArray(choices) ? choices[0]?.delta : undefined;
    if (!d) return;
    if (typeof d.content === "string") this.content += d.content;
    for (const k of ["reasoning_content", "reasoning"]) if (typeof d[k] === "string") this.reasoning += d[k] as string;
    if (Array.isArray(d.tool_calls)) {
      for (const t of d.tool_calls as { index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }[]) {
        const i = typeof t.index === "number" ? t.index : this.tools.length;
        const cur = (this.tools[i] ??= { function: { name: "", arguments: "" } });
        if (t.id) cur.id = t.id;
        if (t.type) cur.type = t.type;
        if (t.function?.name) cur.function.name += t.function.name;
        if (t.function?.arguments) cur.function.arguments += t.function.arguments;
      }
    }
  }

  message(): Record<string, unknown> {
    const m: Record<string, unknown> = { role: "assistant", content: this.content || null };
    if (this.reasoning) m.reasoning_content = this.reasoning;
    const tools = this.tools.filter(Boolean).map((t) => ({ id: t.id, type: t.type ?? "function", function: t.function }));
    if (tools.length) m.tool_calls = tools;
    return m;
  }
}

/** Info: (20261219 - Luphia) 從 Anthropic 原生串流事件組回內容區塊 */
export class NativeCollector {
  private blocks: Record<string, unknown>[] = [];
  private partialJson: string[] = [];

  feed(ev: unknown): void {
    const e = ev as { type?: string; index?: number; content_block?: Record<string, unknown>; delta?: Record<string, unknown> } | null;
    if (!e || typeof e.index !== "number") return;
    if (e.type === "content_block_start" && e.content_block) {
      this.blocks[e.index] = { ...e.content_block };
      this.partialJson[e.index] = "";
    } else if (e.type === "content_block_delta" && e.delta) {
      const b = this.blocks[e.index];
      if (!b) return;
      const d = e.delta;
      if (typeof d.text === "string") b.text = String(b.text ?? "") + d.text;
      if (typeof d.thinking === "string") b.thinking = String(b.thinking ?? "") + d.thinking;
      if (typeof d.signature === "string") b.signature = d.signature;
      if (typeof d.partial_json === "string") this.partialJson[e.index] += d.partial_json;
    } else if (e.type === "content_block_stop") {
      const b = this.blocks[e.index];
      const pj = this.partialJson[e.index];
      if (b && pj) {
        try {
          b.input = JSON.parse(pj);
        } catch {
          b.input = pj;
        }
      }
    }
  }

  content(): Record<string, unknown>[] {
    return this.blocks.filter(Boolean);
  }
}
