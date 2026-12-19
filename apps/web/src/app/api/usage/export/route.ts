import { listRequests, type UsageFilter } from "@aihub/db";
import { daysAgoStart, monthStart } from "@/server/cluster";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";
const MAX_ROWS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Info: (20261219 - Luphia) 試算表會把 = + - @ 開頭的儲存格當成公式；金鑰名稱是使用者自己取的，前面補一個單引號
const cell = (v: string | number) => {
  const s = String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** Info: (20261219 - Luphia) 以目前的篩選條件匯出請求紀錄（最多 10,000 筆，新的在前）。只含計量資料，沒有請求與回應的內容。 */
export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const q = new URL(req.url).searchParams;
  const range = q.get("range");
  const filter: UsageFilter = { account: s.account, since: range === "month" ? monthStart() : daysAgoStart(range === "30d" ? 29 : 6) };
  // Info: (20261219 - Luphia) 金鑰以帳號限定在查詢條件內，填別人的金鑰代號只會查不到資料
  const key = q.get("key");
  if (key && UUID.test(key)) filter.apiKeyId = key;
  const model = q.get("model");
  if (model && /^[a-z0-9-]{1,40}\/[\w.:-]{1,120}$/.test(model)) filter.modelId = model;
  const status = q.get("status");
  if (status === "ok" || status === "error" || status === "aborted") filter.status = status;

  const rows = await listRequests(db(), filter, { limit: MAX_ROWS, offset: 0 });
  const lines = [["time", "model", "key", "status", "stream", "prompt_tokens", "completion_tokens", "cost_usd", "latency_ms", "error_code", "request_id"].join(",")];
  for (const r of rows) {
    lines.push([r.createdAt.toISOString(), r.modelId, r.keyName ?? "", r.status, r.stream ? "true" : "false", r.promptTokens, r.completionTokens, (Number(r.costMicro) / 1_000_000).toFixed(6), r.latencyMs ?? "", r.errorCode ?? "", r.id].map(cell).join(","));
  }
  return new Response(`﻿${lines.join("\r\n")}\r\n`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="aihub-usage-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" },
  });
}
