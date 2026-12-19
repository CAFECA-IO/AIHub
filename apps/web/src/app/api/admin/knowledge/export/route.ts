import { requireAdminApi } from "@/server/admin";
import { jsonError } from "@/server/http";
import { exportStream, rangeFilter, RANGES, type Range } from "@/server/knowledge";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Info: (20261219 - Luphia) 管理者下載內部服務金鑰的知識經驗（JSONL） */
export async function GET(req: Request) {
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const q = new URL(req.url).searchParams;
  const key = q.get("key") ?? "";
  if (!UUID.test(key)) return jsonError(400, "invalid_key", "需要內部金鑰的 id");
  const range: Range = (q.get("range") ?? "all") in RANGES ? (q.get("range") as Range) : "all";
  console.log(JSON.stringify({ event: "admin_action", actor: s.account, action: "export_internal_knowledge", internalKey: key, at: new Date().toISOString() }));
  return new Response(exportStream({ internalKeyId: key }, rangeFilter(range), q.get("format") === "meta" ? "meta" : "chat"), {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": `attachment; filename="aihub-internal-knowledge-${key.slice(0, 8)}.jsonl"`, "cache-control": "no-store" },
  });
}
