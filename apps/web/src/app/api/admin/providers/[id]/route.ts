import { decryptSecret, encryptSecret, parseSecretKey, SecretKeyError } from "@aihub/auth";
import { observeHealth, getProvider, setProviderCheck, setProviderEnabled, setProviderKey, type ProviderRow } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { hasKey } from "@/server/catalog";
import { db } from "@/server/db";
import { gatewayPost } from "@/server/gateway";
import { jsonError, requireSameOrigin } from "@/server/http";

/** Info: (20261219 - Luphia) 取出這家供應商目前使用的金鑰；只在伺服器端使用，不回給瀏覽器 */
function currentKey(p: ProviderRow): string | null {
  if (p.keyCipher) return decryptSecret(p.keyCipher, parseSecretKey(process.env.AIHUB_SECRET_KEY), p.id);
  return p.id === "anthropic" ? process.env.ANTHROPIC_API_KEY || null : null;
}

/** Info: (20261219 - Luphia) 以「列出模型」測試金鑰；只記錄狀態碼，不記錄上游的回應內容 */
async function check(p: ProviderRow, key: string): Promise<{ ok: boolean; message: string; invalidKey?: boolean }> {
  const base = p.baseUrl.replace(/\/+$/, "");
  const url = p.kind === "anthropic" ? `${base}/v1/models?limit=1` : `${base}/models`;
  const headers: Record<string, string> = p.kind === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${key}` };
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(10_000), redirect: "error" });
    await r.body?.cancel().catch(() => {});
    if (r.ok) return { ok: true, message: `連線正常（HTTP ${r.status}）` };
    if (r.status === 401 || r.status === 403) return { ok: false, invalidKey: r.status === 401, message: `金鑰被上游拒絕（HTTP ${r.status}）` };
    return { ok: false, message: `上游回應 HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, message: (e as Error).name === "TimeoutError" ? "連線逾時（10 秒）" : "無法連線到上游" };
  }
}

/** Info: (20261219 - Luphia) 供應商的金鑰與啟用狀態。金鑰加密後存放，任何回應都不含金鑰。 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  const p = await getProvider(db(), (await params).id);
  if (!p) return jsonError(404, "provider_not_found", "找不到這家供應商");
  const body = (await req.json().catch(() => null)) as { action?: unknown; key?: unknown } | null;

  try {
    switch (body?.action) {
      case "set_key": {
        if (p.kind === "locutus") return jsonError(400, "no_key_needed", "Locutus 不使用上游金鑰");
        const key = typeof body.key === "string" ? body.key.trim() : "";
        if (key.length < 8 || key.length > 500 || /\s/.test(key)) return jsonError(400, "invalid_key", "金鑰格式不正確（8 到 500 個字元，不含空白）");
        const cipher = encryptSecret(key, parseSecretKey(process.env.AIHUB_SECRET_KEY), p.id);
        await setProviderKey(db(), s.account, p.id, { cipher, last4: key.slice(-4) });
        logAdminAction(s.account, "set_provider_key", { provider: p.id });
        return Response.json({ ok: true });
      }
      case "clear_key": {
        await setProviderKey(db(), s.account, p.id, null);
        // Info: (20261219 - Luphia) 沒有金鑰就不能繼續啟用（Anthropic 仍可沿用環境變數）
        if (p.enabled && !(p.id === "anthropic" && process.env.ANTHROPIC_API_KEY)) await setProviderEnabled(db(), s.account, p.id, false);
        logAdminAction(s.account, "clear_provider_key", { provider: p.id });
        return Response.json({ ok: true });
      }
      case "enable":
      case "disable": {
        const enabled = body.action === "enable";
        // Info: (20261219 - Luphia) Locutus 沒有上游金鑰：請求經閘道的集線器派給節點
        if (enabled && p.kind !== "locutus" && !hasKey(p)) return jsonError(400, "no_key", p.keyCipher ? "這家供應商的金鑰無法以目前的主金鑰解開，請重新輸入" : "請先設定金鑰再啟用");
        await setProviderEnabled(db(), s.account, p.id, enabled);
        logAdminAction(s.account, enabled ? "enable_provider" : "disable_provider", { provider: p.id });
        return Response.json({ ok: true });
      }
      case "test": {
        const key = currentKey(p);
        if (!key) return jsonError(400, "no_key", "尚未設定金鑰");
        const start = Date.now();
        const result = await check(p, key);
        if (result.invalidKey) await observeHealth(db(), p, null, {
          reason: "供應商金鑰驗證失敗 401", providerAuth: true, latencyMs: Date.now() - start, probe: false,
        });
        await setProviderCheck(db(), p, result.ok, result.message);
        return Response.json(result);
      }
      case "sync": {
        // Info: (20270102 - Luphia) 立即向上游同步模型清單（平常每 6 小時自動同步一次）
        if (p.kind === "locutus") return jsonError(400, "managed_by_node", "Locutus 模型由節點自動回報");
        if (!hasKey(p)) return jsonError(400, "no_key", "請先設定金鑰再同步");
        const r = await gatewayPost<{ results: { ok: boolean; message: string }[] }>("/internal/catalog/sync", { provider: p.id }, 200_000);
        logAdminAction(s.account, "sync_provider_models", { provider: p.id });
        if (!r.ok) return jsonError(502, "gateway_unavailable", r.reason);
        const result = r.body.results[0];
        return Response.json({ ok: Boolean(result?.ok), message: result?.message ?? "同步進行中，請稍後重新整理" });
      }
      default:
        return jsonError(400, "invalid_request", "不支援的操作");
    }
  } catch (e) {
    if (e instanceof SecretKeyError) return jsonError(503, "secret_key_not_configured", `${e.message}，無法處理上游金鑰`);
    // Info: (20261219 - Luphia) 解密失敗（主金鑰換過）等：不把細節回給瀏覽器
    console.error("provider admin action failed", p.id, (e as Error).message);
    return jsonError(500, "internal_error", "操作失敗；如果換過 AIHUB_SECRET_KEY，請重新設定這家供應商的金鑰");
  }
}
