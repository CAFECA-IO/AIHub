import type { LocutusTiming, recentLocutusTimings } from "@aihub/db";
import type { LocutusLane, LocutusQueue } from "@aihub/providers";

export type TimingRow = Awaited<ReturnType<typeof recentLocutusTimings>>[number];
export const lanes = ["interactive", "batch"] as const;
export const laneName = { interactive: "即時", batch: "批次" };
export const stages = {
  tokenizeMs: "分詞",
  queueMs: "排隊",
  prefillMs: "預填",
  firstOutputMs: "首段",
  firstVisibleMs: "首個回答",
  decodeMs: "生成",
  latencyMs: "總耗時",
};
type Stage = keyof typeof stages;
export const stageKeys = Object.keys(stages) as Stage[];

export function elapsed(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return Math.round(ms * 10) / 10 + " ms";
  return Number((ms / 1000).toFixed(ms < 10000 ? 2 : 1)) + " 秒";
}

export function laneQueue(queues: (LocutusQueue | undefined)[], lane: LocutusLane) {
  if (!queues.length || queues.some((q) => !q?.[lane])) return null;
  const rows = queues.map((q) => q![lane]);
  const sum = (key: keyof LocutusQueue[LocutusLane]) => rows.reduce((n, q) => n + q[key], 0);
  return {
    running: sum("running"), waiting: sum("waiting"), cancelling: sum("cancelling"),
    awaitingOutput: sum("awaitingOutput"), reasoning: sum("reasoning"), responding: sum("responding"),
    oldestWaitMs: Math.max(...rows.map((r) => r.oldestWaitMs)),
    longestRunMs: Math.max(...rows.map((r) => r.longestRunMs)),
  };
}

// Info: (20270102 - Luphia) 用最近秩法計算每個階段。缺值不補零，失敗與取消不會壓低成功請求的延遲。
export function laneStats(rows: TimingRow[], lane: LocutusLane) {
  const group = rows.filter((r) => r.timing?.lane === lane);
  const completed = group.filter((r) => r.status === "ok");
  const metrics = stageKeys.map((key) => {
    const values = completed.map((r) => key === "latencyMs" ? r.latencyMs : r.timing?.[key])
      .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0)
      .sort((a, b) => a - b);
    const percentile = (ratio: number) => values[Math.ceil(values.length * ratio) - 1] ?? null;
    return { key, samples: values.length, p50: percentile(0.5), p95: percentile(0.95) };
  });
  const timeouts = group.filter((r) => r.errorCode === "locutus_queue_timeout").length;
  const cancelled = group.filter((r) => r.status === "aborted").length;
  return {
    metrics, total: group.length, completed: completed.length, timeouts, cancelled,
    failed: group.length - completed.length - timeouts - cancelled,
    mismatches: group.filter(tokenMismatch).length,
  };
}

export function tokenMismatch(r: TimingRow) {
  return r.status === "ok" && r.errorCode !== "usage_estimated" && r.timing?.source === "strata" && r.promptTokens !== r.timing.inputTokens;
}

export function timeToFirst(t: LocutusTiming) {
  return t.firstOutputMs != null && t.dispatchedMs != null ? Math.max(0, t.firstOutputMs - t.dispatchedMs) : null;
}
