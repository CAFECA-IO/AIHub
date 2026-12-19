import type { ReactNode } from "react";
import { fmtTime } from "@/server/cluster";
import { Chip, Mono, num, usd, type Column } from "./ui";

export const STATUS: Record<string, { label: string; kind: "ok" | "bad" | "warn" | "mute" }> = {
  ok: { label: "完成", kind: "ok" },
  error: { label: "失敗", kind: "bad" },
  aborted: { label: "已中斷", kind: "warn" },
  pending: { label: "進行中", kind: "mute" },
};

/** Info: (20261219 - Luphia) 完成但結束得不正常的結束原因（requests.finish_reason）；正常的 stop、tool_calls 不另外標示 */
export const FINISH: Record<string, { label: string; title: string }> = {
  empty: { label: "空回應", title: "模型正常結束，但沒有寫出任何文字或工具呼叫" },
  length_empty: { label: "上限用完、沒有內容", title: "輸出上限被思考用完，沒有寫出任何文字或工具呼叫；請提高 max_tokens" },
  length: { label: "已截斷", title: "輸出達到 max_tokens 上限，回應不完整" },
  content_filter: { label: "拒絕回答", title: "模型或上游的內容政策拒絕回答" },
};

/** Info: (20261219 - Luphia) 狀態標籤：完成但結束得不正常時以警告色標出原因 */
export function StatusChip({ status, finishReason, errorCode }: { status: string; finishReason?: string | null; errorCode?: string | null }) {
  const f = status !== "error" && finishReason ? FINISH[finishReason] : undefined;
  return (
    <Chip kind={f ? "warn" : (STATUS[status]?.kind ?? "mute")} title={f?.title}>
      {STATUS[status]?.label ?? status}
      {f ? ` · ${f.label}` : errorCode ? ` · ${errorCode}` : ""}
    </Chip>
  );
}

export const REQUEST_COLUMNS: Column[] = [{ label: "時間" }, { label: "模型" }, { label: "輸入 token", align: "right" }, { label: "輸出 token", align: "right" }, { label: "費用", align: "right" }, { label: "狀態" }];

export function requestRow(r: { createdAt: Date; modelId: string; promptTokens: number; completionTokens: number; costMicro: bigint; status: string; finishReason?: string | null }): ReactNode[] {
  return [
    fmtTime(r.createdAt),
    <Mono key="m">{r.modelId.replace(/^anthropic\//, "")}</Mono>,
    num(r.promptTokens),
    num(r.completionTokens),
    usd(r.costMicro),
    <StatusChip key="s" status={r.status} finishReason={r.finishReason} />,
  ];
}
