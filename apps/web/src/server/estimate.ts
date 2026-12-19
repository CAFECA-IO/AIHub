/**
 * Info: (20261219 - Luphia) 以 AI 重新估算成本參數（換匯成本率、每月硬體成本）。
 * 經由 AIHub 自己的閘道呼叫模型，使用系統內部金鑰，用量記在內部服務成本。
 */
import { deriveSystemKey, newInternalKey, parseSecretKey, sha256Hex } from "@aihub/auth";
import { databaseSizeBytes, ensureSystemInternalKey, financeMonthly, getFinanceParams, type FinanceParams } from "@aihub/db";
import { db } from "./db";

export class EstimateError extends Error {}

const PURPOSE = "finance-estimate";
const usd = (micro: bigint) => (Number(micro) / 1_000_000).toFixed(2);

/** Info: (20261219 - Luphia) 系統內部金鑰：由主金鑰導出，第一次使用時在 internal_keys 建立紀錄（管理者可在內部服務金鑰頁停用） */
async function systemKey(): Promise<string> {
  let master: Buffer;
  try {
    master = parseSecretKey(process.env.AIHUB_SECRET_KEY);
  } catch (e) {
    throw new EstimateError(`${(e as Error).message}，無法使用系統金鑰`);
  }
  const key = deriveSystemKey(master, PURPOSE);
  const prefixLen = newInternalKey().prefix.length;
  const k = await ensureSystemInternalKey(db(), { name: "AI 成本估算（系統）", note: "後臺「成本與收入」的以 AI 重新估算", keyHash: sha256Hex(key), keyPrefix: key.slice(0, prefixLen) });
  if (k.disabled) throw new EstimateError("系統金鑰「AI 成本估算（系統）」已被停用");
  return key;
}

function prompt(p: FinanceParams, months: Awaited<ReturnType<typeof financeMonthly>>, dbBytes: number, context: string): string {
  const lines = months.map((m) => `- ${m.month}：入金 ${m.deposits} 筆共 ${usd(m.grossMicro)} USD；使用者用量的上游成本 ${usd(m.upstreamMicro)} USD；內部服務的上游成本 ${usd(m.internalMicro)} USD`);
  return `你在協助估算一個 AI 模型閘道服務（AIHub）的兩項營運成本參數。

背景：
- 使用者以 BorgChain 的原生幣 BOLT 儲值（入金時依平臺訂的牌價折算成美元額度），平臺收 5% 手續費；用量照上游原價扣款。平臺以美元支付給上游的 AI 供應商（Anthropic、OpenAI、Google 等，以信用卡或美元帳戶付款）。
- 系統部署在單一主機的容器平臺（Caloud）：Next.js 網站、API 閘道、鏈上工作程序、PostgreSQL、Redis；每日加密異地備份；BorgChain 的 RPC 目前使用公開節點。
- 資料庫目前大小約 ${(dbBytes / 1024 / 1024).toFixed(1)} MB。

最近幾個月的實際數字：
${lines.join("\n")}

目前的估算參數：
- 換匯成本率 ${p.fxRatePercent}%（基礎：${p.fxBase === "upstream" ? "上游成本" : "全部入金"}），包含交易所手續費、價差與出金費用。
- 每月硬體成本 ${p.hwMonthlyUsd} USD，包含主機、資料庫、備份儲存與 RPC 節點。

管理者提供的補充資訊：
${context.trim() || "（沒有）"}

請根據以上資訊估算兩個參數。若資訊不足，就以一般情況的合理假設估算，並在依據中說明你的假設。你無法查詢即時價格，請說明數字是依一般行情推估。
只回覆一個 JSON 物件，不要有其他文字：
{"fx_rate_percent": "0.50", "fx_reason": "繁體中文，100 字以內", "hw_monthly_usd": "120.00", "hw_reason": "繁體中文，100 字以內"}`;
}

/** Info: (20261219 - Luphia) 從模型的回覆取出 JSON，並檢查數值範圍 */
export function parseEstimate(text: string): { fxRatePercent: string; fxReason: string; hwMonthlyUsd: string; hwReason: string } {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new EstimateError("模型沒有回覆 JSON");
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(m[0]);
  } catch {
    throw new EstimateError("模型回覆的 JSON 無法解析");
  }
  const num = (v: unknown, max: number, label: string) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[%$,\s]/g, "")) : NaN;
    if (!Number.isFinite(n) || n < 0 || n > max) throw new EstimateError(`模型估算的${label}不合理`);
    return n.toFixed(2);
  };
  const reason = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 400) : "");
  return { fxRatePercent: num(j.fx_rate_percent, 20, "換匯成本率"), fxReason: reason(j.fx_reason), hwMonthlyUsd: num(j.hw_monthly_usd, 100_000, "硬體成本"), hwReason: reason(j.hw_reason) };
}

export async function runEstimate(modelId: string, context: string) {
  const key = await systemKey();
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 3);
  const [params, months, dbBytes] = await Promise.all([getFinanceParams(db()), financeMonthly(db(), since), databaseSizeBytes(db())]);
  const base = process.env.GATEWAY_URL ?? "http://gateway:8080";
  let res: Response;
  try {
    res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: modelId, max_tokens: 4000, messages: [{ role: "user", content: prompt(params, months, dbBytes, context) }] }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch {
    throw new EstimateError("無法連線到閘道，或模型回應逾時");
  }
  const body = (await res.json().catch(() => null)) as { choices?: { message?: { content?: unknown } }[]; error?: { message?: string } } | null;
  if (!res.ok) throw new EstimateError(`模型呼叫失敗：${body?.error?.message ?? `HTTP ${res.status}`}`);
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new EstimateError("模型沒有回覆文字");
  return { ...parseEstimate(content), previous: { fx_rate_percent: params.fxRatePercent, fx_base: params.fxBase, hw_monthly_usd: params.hwMonthlyUsd } };
}
