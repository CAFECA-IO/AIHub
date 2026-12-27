import { ANTHROPIC_VERSION } from "@aihub/providers";
import type { Observation, FinishRequest } from "@aihub/db";
import type { ResolvedModel } from "./catalog";

export function classifyHealth(status: number, body: unknown, latencyMs: number, probe: boolean): Observation | null {
  const error = (Array.isArray(body) ? body[0] : body)?.error;
  const invalidKey = [error?.code, error?.type, error?.details?.[0]?.reason].some(code =>
    ["invalid_api_key", "authentication_error", "API_KEY_INVALID", "API_KEY_EXPIRED"].includes(code));
  const providerAuth = status === 401 || ((status === 400 || status === 403) && invalidKey);
  let reason: string | null = null;
  if (providerAuth) reason = "供應商金鑰驗證失敗 " + status;
  else if (status === 0) reason = "連線失敗或逾時";
  else if (status === 502 && body === "invalid") reason = "回應格式異常或串流中斷";
  else if (status === 403) reason = "模型存取遭拒 403";
  else if (status === 402) reason = "上游額度不足 402";
  else if (status === 429) reason = "限流或額度不足 429";
  else if (status >= 500) reason = "上游服務錯誤 " + status;
  else if (status !== 200) {
    if (!probe) return null;
    reason = "健康檢查失敗 " + status;
  }
  return { reason, providerAuth, latencyMs, probe };
}

/** Info: (20261227 - Luphia) HTTP 錯誤由各協定傳入原始狀態，只有完成推理才重置連續失敗。 */
export async function reportCompletion(check: ResolvedModel["checkAvailability"], f: Pick<FinishRequest, "status" | "errorCode">, ms: number) {
  if (!check || f.status === "aborted") return;
  if (f.status === "ok") await check(200, null, ms);
  else if (f.errorCode === "upstream_unreachable") await check(0, null, ms);
  else if (f.errorCode === "upstream_invalid_response") await check(502, "invalid", ms);
}

export async function reportStreamError(check: ResolvedModel["checkAvailability"], code: string, ms: number, clientGone: boolean) {
  if (!check || clientGone || code === "invalid_request_error" || code === "content_filter") return;
  if (code === "authentication_error") await check(401, null, ms);
  else if (code === "rate_limit_error") await check(429, null, ms);
  else await check(502, "invalid", ms);
}

/** Info: (20261227 - Luphia) 僅以固定短提示驗證推理端點，不轉送客戶資料或跟隨重新導向。 */
export async function probeModel(entry: ResolvedModel, send: typeof fetch = fetch) {
  const native = entry.kind === "anthropic";
  const url = native ? new URL("/v1/messages", entry.baseUrl) : entry.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const headers: Record<string, string> = native
    ? { "x-api-key": entry.apiKey!, "anthropic-version": ANTHROPIC_VERSION }
    : { authorization: "Bearer " + entry.apiKey };
  const start = Date.now();
  let status = 0;
  let body: unknown;
  try {
    const response = await send(url, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        model: entry.model.upstreamId, messages: [{ role: "user", content: "Reply only OK" }],
        [native ? "max_tokens" : entry.maxTokensParam]: Math.min(128, entry.model.maxOutputTokens ?? 128), stream: false,
      }),
      redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    status = response.status;
    const data = await response.json().catch(() => null) as {
      content?: Array<{ text?: string }>;
      choices?: Array<{ message?: { content?: string; reasoning_content?: string }; finish_reason?: string }>;
    } | null;
    body = data;
    if (response.ok) {
      const choice = data?.choices?.[0];
      const text = native ? data?.content?.find(part => part.text)?.text : choice?.message?.content ||
        (choice?.finish_reason === "length" && choice.message?.reasoning_content);
      if (typeof text !== "string" || !text.trim()) {
        status = 502;
        body = "invalid";
      }
    }
  } catch {
    status = 0;
  }
  await entry.checkAvailability?.(status, body, Date.now() - start, true);
  return classifyHealth(status, body, 0, true)?.providerAuth;
}
