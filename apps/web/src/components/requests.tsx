import type { ReactNode } from "react";
import { fmtTime } from "@/server/cluster";
import { Chip, Mono, num, usd, type Column } from "./ui";

export const STATUS: Record<string, { label: string; kind: "ok" | "bad" | "warn" | "mute" }> = {
  ok: { label: "完成", kind: "ok" },
  error: { label: "失敗", kind: "bad" },
  aborted: { label: "已中斷", kind: "warn" },
  pending: { label: "進行中", kind: "mute" },
};

export const REQUEST_COLUMNS: Column[] = [{ label: "時間" }, { label: "模型" }, { label: "輸入 token", align: "right" }, { label: "輸出 token", align: "right" }, { label: "費用", align: "right" }, { label: "狀態" }];

export function requestRow(r: { createdAt: Date; modelId: string; promptTokens: number; completionTokens: number; costMicro: bigint; status: string }): ReactNode[] {
  return [
    fmtTime(r.createdAt),
    <Mono key="m">{r.modelId.replace(/^anthropic\//, "")}</Mono>,
    num(r.promptTokens),
    num(r.completionTokens),
    usd(r.costMicro),
    <Chip key="s" kind={STATUS[r.status]?.kind ?? "mute"}>
      {STATUS[r.status]?.label ?? r.status}
    </Chip>,
  ];
}
