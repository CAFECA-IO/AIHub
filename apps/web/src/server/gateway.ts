import { gatewayInternalToken, SecretKeyError } from "@aihub/auth";

/**
 * Info: (20270102 - Luphia) 呼叫閘道的內部端點（/internal/*）。web 只轉發 /v1/*，這些端點外部連不到；
 * 權杖由主金鑰導出。回傳 { ok, status, body } 或連線失敗的原因。
 */
export async function gatewayPost<T>(path: string, body: unknown, timeoutMs: number): Promise<{ ok: true; body: T } | { ok: false; reason: string }> {
  try {
    const base = process.env.GATEWAY_URL ?? "http://gateway:8080";
    const r = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${gatewayInternalToken(process.env.AIHUB_SECRET_KEY)}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const j = (await r.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
    if (!r.ok || !j) return { ok: false, reason: j?.error?.message ?? `閘道回應 HTTP ${r.status}` };
    return { ok: true, body: j };
  } catch (e) {
    return { ok: false, reason: (e as Error).name === "TimeoutError" ? "閘道沒有在時限內回應，結果稍後會出現在異動紀錄" : e instanceof SecretKeyError ? e.message : "無法連線到閘道" };
  }
}
