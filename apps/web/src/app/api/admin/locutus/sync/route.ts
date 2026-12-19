import { createModel, getProvider } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { LOCUTUS_MAX_OUTPUT_TOKENS, SYNCABLE_MODEL_ID, hubStatus } from "@/server/locutus";

const FREE = [{ minPromptTokens: 0, input: "0", output: "0", cacheRead: "0", cacheWrite5m: "0", cacheWrite1h: "0" }];

/**
 * Info: (20261219 - Luphia) 同步模型：把目前連線的節點宣告的模型建立為 locutus/<id>（預設未開放、價格 0）。
 * 已經存在的模型不會被修改；節點不再供應的模型也不會被刪除（管理者自己關閉）。
 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  if (!(await getProvider(db(), "locutus"))) return jsonError(500, "not_migrated", "資料庫還沒有 Locutus 供應商（migration 0019）");
  const hub = await hubStatus();
  if (!hub.ok) return jsonError(502, "gateway_unavailable", `讀不到節點的連線狀態：${hub.reason}`);

  const declared = new Map<string, { context: number | null; vision: boolean; sha256: string; node: string }>();
  for (const n of hub.nodes) for (const m of n.models) if (!declared.has(m.id)) declared.set(m.id, { context: m.context, vision: m.vision, sha256: m.sha256, node: n.name });
  if (declared.size === 0) return jsonError(409, "no_nodes", "目前沒有節點連線，沒有可以同步的模型");

  const created: string[] = [];
  const existing: string[] = [];
  const skipped: string[] = [];
  for (const [id, m] of declared) {
    if (!SYNCABLE_MODEL_ID.test(id)) {
      skipped.push(id);
      continue;
    }
    const made = await createModel(db(), s.account, {
      providerId: "locutus",
      upstreamId: id,
      name: id,
      contextWindow: m.context,
      maxOutputTokens: m.context ? Math.min(LOCUTUS_MAX_OUTPUT_TOKENS, m.context) : LOCUTUS_MAX_OUTPUT_TOKENS,
      prices: FREE,
      note: `由節點「${m.node}」的宣告同步${m.vision ? "；可看圖" : ""}；模型 sha256 ${m.sha256.slice(0, 16)}…`.slice(0, 300),
      // Info: (20261219 - Luphia) 會輸出思考內容；其餘能力（工具呼叫、json_schema）先用預設值，實測後在「供應商與模型」調整
      capabilities: { reasoning: true },
    });
    (made ? created : existing).push(`locutus/${id}`);
  }
  logAdminAction(s.account, "sync_locutus_models", { created, existing: existing.length, skipped });
  return Response.json({ ok: true, created, existing, skipped });
}
