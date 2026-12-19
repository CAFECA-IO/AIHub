import { schema } from "@aihub/db";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { exportStream, rangeFilter, RANGES, type Range } from "@/server/knowledge";
import { getSession } from "@/server/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Info: (20261219 - Luphia) 下載自己的知識經驗（JSONL）。只有登入的本人能下載；方案到期後仍可下載。 */
export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const q = new URL(req.url).searchParams;
  const range: Range = (q.get("range") ?? "all") in RANGES ? (q.get("range") as Range) : "all";
  const model = q.get("model") ?? "";
  const key = q.get("key") ?? "";
  const format = q.get("format") === "meta" ? "meta" : "chat";
  const filter = { ...rangeFilter(range), modelId: /^[\w.:/-]{1,160}$/.test(model) ? model : undefined, apiKeyId: UUID.test(key) ? key : undefined };
  // Info: (20261219 - Luphia) 金鑰必須是自己的（查詢條件已限定帳號，這裡只是讓錯誤的參數直接回 400）
  if (filter.apiKeyId) {
    const [k] = await db().select({ id: schema.apiKeys.id }).from(schema.apiKeys).where(and(eq(schema.apiKeys.id, filter.apiKeyId), eq(schema.apiKeys.account, s.account))).limit(1);
    if (!k) return jsonError(400, "invalid_key", "找不到這把金鑰");
  }
  const date = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return new Response(exportStream({ account: s.account }, filter, format), {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": `attachment; filename="aihub-knowledge-${date}.jsonl"`, "cache-control": "no-store" },
  });
}
