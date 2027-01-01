import { describe, expect, it } from "vitest";
import { elapsed, laneQueue, laneStats, timeToFirst, tokenMismatch, type TimingRow } from "./locutus-data";

const row = (ms: number): TimingRow => ({
  modelId: "locutus/a", status: "ok", id: "request", completedAt: new Date(0), promptTokens: 32, completionTokens: 10,
  latencyMs: ms + 30, errorCode: null,
  timing: { lane: "interactive", inputTokens: 32, source: "strata", queueMs: ms, dispatchedMs: ms + 1, firstOutputMs: ms + 3 },
});

describe("分流統計", () => {
  it("只計入同類的成功請求，保留 0 毫秒，失敗與逾時各自統計", () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(i));
    rows.push({ ...row(999), status: "error", errorCode: "locutus_queue_timeout" }, { ...row(1000), status: "aborted" },
      { ...row(2), timing: { ...row(2).timing!, lane: "batch" } }, { ...row(1000), status: "error" });
    const result = laneStats(rows, "interactive");
    expect(result).toMatchObject({ total: 23, completed: 20, cancelled: 1, timeouts: 1, failed: 1 });
    expect(result.metrics.find((m) => m.key === "queueMs")).toEqual({ key: "queueMs", samples: 20, p50: 9, p95: 18 });
    expect(result.metrics.find((m) => m.key === "decodeMs")).toMatchObject({ samples: 0, p50: null, p95: null });
    expect(laneStats(rows, "batch").total).toBe(1);
    expect(elapsed(0)).toBe("0 ms");
    expect(elapsed(null)).toBe("—");
    expect(elapsed(171570)).toBe("171.6 秒");
    expect(timeToFirst(row(133).timing!)).toBe(2);
  });

  it("僅對兩種實測值提醒落差，不將歷史估計、拒絕或取消當成分詞錯誤", () => {
    const mismatch = { ...row(5), promptTokens: 33 };
    expect(tokenMismatch(mismatch)).toBe(true);
    expect(tokenMismatch({ ...mismatch, timing: { ...mismatch.timing!, source: "estimate" } })).toBe(false);
    expect(tokenMismatch({ ...mismatch, errorCode: "usage_estimated" })).toBe(false);
    expect(tokenMismatch({ ...mismatch, status: "error" })).toBe(false);
  });

  it("多節點的工作數相加，等待時間取最長，缺少回報不顯示零", () => {
    const q = { running: 1, waiting: 1, oldestWaitMs: 1400, cancelling: 0, awaitingOutput: 1, reasoning: 0, responding: 0, longestRunMs: 1000 };
    const a = { interactive: q, batch: { ...q, waiting: 0 } };
    expect(laneQueue([a, a], "interactive")).toMatchObject({ running: 2, waiting: 2, oldestWaitMs: 1400, longestRunMs: 1000 });
    expect(laneQueue([a, undefined], "interactive")).toBeNull();
    expect(laneQueue([], "batch")).toBeNull();
  });
});
