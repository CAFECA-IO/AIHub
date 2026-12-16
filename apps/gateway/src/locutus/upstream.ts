/**
 * 把集線器當成一個 OpenAI 相容的上游：閘道的相容路徑照常準備請求、解析回應與計費，
 * 只有「送出去」這一步改成派給 Locutus 節點。另外是 Locutus 模型的請求限制（思考等級、輸出上限、上下文）。
 */
import { BadRequestError, type CompatRequest, type ModelInfo } from "@aihub/providers";
import { HubError, type DispatchRequest, type DispatchResponse } from "./hub";

export type LocutusDispatch = (req: DispatchRequest) => Promise<DispatchResponse>;

/**
 * 派給節點並包成 Response。沒有節點、節點都滿、節點在回應之前失敗時，回傳帶錯誤內容的 Response
 * （由相容路徑的上游錯誤處理轉成對外的錯誤）；呼叫端自己取消時丟出例外。
 */
export async function locutusFetch(dispatch: LocutusDispatch, req: DispatchRequest): Promise<Response> {
  let res: DispatchResponse;
  try {
    res = await dispatch(req);
  } catch (e) {
    if (!(e instanceof HubError) || e.reason === "aborted") throw e;
    const type = e.reason === "no_node" ? "locutus_unavailable" : e.reason === "busy" ? "locutus_busy" : e.reason === "unlinked" ? "locutus_unlinked" : "locutus_node_error";
    // 節點回報的 4xx（不供應這個模型或格式）是平臺的設定問題，不是呼叫端的請求錯誤：一律以 503 表示暫時不可用
    const status = e.reason === "node" && e.status >= 500 && e.status !== 503 ? 502 : 503;
    return Response.json({ error: { type, message: e.message } }, { status, headers: e.reason === "busy" ? { "retry-after": "10" } : {} });
  }
  // 沒有讀取收據的人：避免未處理的拒絕（收據由集線器自己保存）
  void res.receipt.catch(() => {});
  return new Response(res.body, { status: res.status, headers: { "content-type": res.contentType } });
}

/** 沒指定 max_tokens 時的輸出上限：Qwen4 的思考 token 很多，A6000 上 16,384 token 約 4 分鐘（PLAN 18.5） */
export const LOCUTUS_DEFAULT_MAX_TOKENS = 16_384;
/** 請求沒指定時的思考等級 */
export const LOCUTUS_DEFAULT_EFFORT = "low";
/** 這些等級降為 high：建議的思考上限會用掉整個上下文 */
const CAPPED_EFFORTS = new Set(["xhigh", "max"]);

/**
 * Locutus 模型的請求限制，套在已經準備好的相容請求上：
 * - 沒指定思考等級時用 low；xhigh 降為 high
 * - 沒指定輸出上限時用 16,384（仍受模型的 maxOutputTokens 限制）
 * - 估計的輸入超過上下文長度回 400；輸入加輸出超過時把輸出上限調降到放得下
 * 回傳被調整的參數名稱（寫進 x-aihub-adjusted）。
 */
export function applyLocutusPolicy(t: CompatRequest, model: ModelInfo): string[] {
  const adjusted: string[] = [];
  const effort = t.body.reasoning_effort;
  if (effort === undefined || effort === null) t.body.reasoning_effort = LOCUTUS_DEFAULT_EFFORT;
  else if (typeof effort === "string" && CAPPED_EFFORTS.has(effort.toLowerCase())) {
    t.body.reasoning_effort = "high";
    adjusted.push("reasoning_effort");
  }

  let max = t.maxTokensExplicit ? t.maxTokens : Math.min(LOCUTUS_DEFAULT_MAX_TOKENS, model.maxOutputTokens ?? Infinity);
  if (model.contextWindow !== null) {
    const room = model.contextWindow - t.estimatedInputTokens;
    if (room < 1) throw new BadRequestError(`This request is too long for \`${model.id}\`: about ${t.estimatedInputTokens} input tokens, the context window is ${model.contextWindow}.`, "messages");
    if (max > room) {
      max = room;
      if (t.maxTokensExplicit) adjusted.push("max_tokens");
    }
  }
  t.maxTokens = max;
  t.body[t.maxTokensParam] = max;
  return adjusted;
}
