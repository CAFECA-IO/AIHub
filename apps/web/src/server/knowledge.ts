import { knowledgeKey, openJson } from "@aihub/auth";
import { knowledgeBatch, type KnowledgeFilter, type KnowledgeOwner } from "@aihub/db";
import { db } from "./db";

/** Info: (20261219 - Luphia) 解開列表用的摘要；主金鑰換過而解不開時回傳 null */
export function openPreview(id: string, sealed: Buffer): string | null {
  try {
    return openJson<string>(sealed, knowledgeKey(process.env.AIHUB_SECRET_KEY), `${id}:preview`);
  } catch {
    return null;
  }
}

export const RANGES = { all: "全部", "30d": "最近 30 天", month: "本月", lastmonth: "上個月" } as const;
export type Range = keyof typeof RANGES;

/** Info: (20261219 - Luphia) 台北時間的月份起點 */
function monthStartTaipei(offset: number, now = new Date()): Date {
  const t = new Date(now.getTime() + 8 * 3600_000);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + offset, 1) - 8 * 3600_000);
}

export function rangeFilter(r: Range): Pick<KnowledgeFilter, "since" | "until"> {
  if (r === "30d") return { since: new Date(Date.now() - 30 * 86_400_000) };
  if (r === "month") return { since: monthStartTaipei(0) };
  if (r === "lastmonth") return { since: monthStartTaipei(-1), until: monthStartTaipei(0) };
  return {};
}

/**
 * Info: (20261219 - Luphia) 以 JSONL 串流輸出知識經驗，由舊到新。
 * format=chat：每行就是一筆紀錄（可直接用於微調）；format=meta：另含 id、token 數與金鑰。
 * 解不開的紀錄（主金鑰換過）以一行 {"error": ...} 標示，不中斷下載。
 */
export function exportStream(owner: KnowledgeOwner, filter: KnowledgeFilter, format: "chat" | "meta"): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const key = knowledgeKey(process.env.AIHUB_SECRET_KEY);
  let after: { cursorTs: string; id: string } | null = null;
  return new ReadableStream({
    async pull(controller) {
      const rows = await knowledgeBatch(db(), owner, filter, after);
      if (rows.length === 0) {
        controller.close();
        return;
      }
      let out = "";
      for (const r of rows) {
        let line: unknown;
        try {
          const rec = openJson<Record<string, unknown>>(r.payload, key, r.id);
          line = format === "meta" ? { id: r.id, ...rec, prompt_tokens: r.promptTokens, completion_tokens: r.completionTokens, api_key_id: r.apiKeyId } : rec;
        } catch {
          line = { id: r.id, error: "無法解開這筆紀錄（主金鑰可能已更換）" };
        }
        out += JSON.stringify(line) + "\n";
      }
      controller.enqueue(enc.encode(out));
      const last = rows[rows.length - 1]!;
      after = { cursorTs: last.cursorTs, id: last.id };
    },
  });
}
