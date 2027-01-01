"use client";

import { useState } from "react";
import {
  LOCUTUS_BATCH_WAIT_MS,
  LOCUTUS_INTERACTIVE_LIMIT,
  LOCUTUS_INTERACTIVE_WAIT_MS,
  type LocutusLane,
} from "@aihub/providers";
import { elapsed, laneName, stages, type laneQueue, type laneStats } from "./locutus-data";
import { Chip, num } from "./ui";

interface Lane {
  lane: LocutusLane;
  live: ReturnType<typeof laneQueue>;
  stats: ReturnType<typeof laneStats>;
}

function Running({ live }: Pick<Lane, "live">) {
  if (!live) return <Chip>無即時回報</Chip>;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <Chip kind={live.running ? "ok" : "mute"}>執行 {live.running}</Chip>
      <Chip kind={live.waiting ? "warn" : "mute"}>排隊 {live.waiting}</Chip>
      {!!live.cancelling && <Chip kind="warn">取消中 {live.cancelling}</Chip>}
      {!!live.waiting && <span className="text-warn">最久已等 {elapsed(live.oldestWaitMs)}</span>}
      {!!live.running && (
        <span className="text-mut">
          {[[live.awaitingOutput, "等待首段"], [live.reasoning, "推理中"], [live.responding, "回覆中"]]
            .filter(([n]) => n).map(([n, name]) => name + (live.running > 1 ? " " + n : "")).join(" · ")}
          {live.running > 1 ? " · 最久 " : " · 已執行 "}{elapsed(live.longestRunMs)}
        </span>
      )}
    </div>
  );
}

export function LocutusFlow({ lanes, tokenizer, children }: { lanes: Lane[]; tokenizer: string; children: React.ReactNode }) {
  const [percentile, setPercentile] = useState<"p50" | "p95">("p50");
  const [panel, setPanel] = useState<"records" | "help" | null>(null);
  const count = lanes.reduce((n, row) => n + row.stats.total, 0);
  return (
    <section id="performance" className="card min-w-0 px-4 sm:px-5" aria-labelledby="flow-title">
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1 py-3">
        <h2 id="flow-title" className="font-semibold">派送與耗時</h2>
        <p className="col-span-2 text-xs text-mut sm:col-span-1 sm:col-start-1 sm:row-start-2">{tokenizer} · {count ? "最近 " + num(count) + " 筆結算" : "尚無分流紀錄"}</p>
        <div className="col-start-2 row-start-1 flex gap-1 rounded-xl bg-mutb p-1 sm:row-span-2" role="group" aria-label="成功請求的延遲分位數">
          {(["p50", "p95"] as const).map((p) => (
            <button key={p} type="button" aria-pressed={p === percentile} onClick={() => setPercentile(p)}
              className={"min-h-10 rounded-lg px-3 text-sm font-semibold " + (p === percentile ? "bg-card text-acc shadow-sm" : "text-mut")}>
              {p === "p50" ? "中位數" : "P95"}
            </button>
          ))}
        </div>
      </div>
      {lanes.map(({ lane, live, stats: s }) => (
        <section key={lane} className="grid min-w-0 items-center gap-3 border-t border-line py-3 xl:grid-cols-[minmax(225px,1fr)_3fr]">
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="font-semibold">{laneName[lane]}請求</h3>
              <span className="text-xs text-mut">完成 {s.completed} / {s.total}</span>
              {!!s.timeouts && <span className="text-xs text-warn">排隊逾時 {s.timeouts}</span>}
              {!!s.cancelled && <span className="text-xs text-mut">取消 {s.cancelled}</span>}
              {!!s.failed && <span className="text-xs text-bad">失敗 {s.failed}</span>}
              {!!s.mismatches && <span className="text-xs text-bad">分詞數不符 {s.mismatches}</span>}
            </div>
            <Running live={live} />
          </div>
          {s.completed ? (
            <dl className="grid min-w-0 grid-cols-3 gap-x-1 gap-y-3 min-[380px]:grid-cols-4 sm:grid-cols-7">
              {s.metrics.map((m) => (
                <div key={m.key} title={m.samples + " 筆有效樣本"}>
                  <dt className="text-xs text-mut">{stages[m.key]}</dt>
                  <dd className={"mt-1 text-sm font-semibold tabular-nums " + (m.key === "queueMs" || m.key === "latencyMs" ? "text-acc" : "")}>
                    {elapsed(m[percentile])}
                  </dd>
                </div>
              ))}
            </dl>
          ) : <p className="text-sm text-mut">尚無成功請求可統計</p>}
        </section>
      ))}
      <div className="flex flex-wrap items-center gap-x-4 border-t border-line text-sm font-semibold">
        {count > 0 && (
          <button type="button" className="min-h-11 text-acc" aria-expanded={panel === "records"} aria-controls="locutus-records"
            onClick={() => setPanel(panel === "records" ? null : "records")}>
            {panel === "records" ? "收合逐筆耗時" : "逐筆耗時"} · {Math.min(12, count)} 筆
          </button>
        )}
        <button type="button" className="min-h-11 text-mut" aria-expanded={panel === "help"} aria-controls="locutus-help"
          onClick={() => setPanel(panel === "help" ? null : "help")}>
          {panel === "help" ? "收合說明" : "分流與計時方式"}
        </button>
      </div>
      <div id="locutus-records" hidden={panel !== "records"}>{children}</div>
      <div id="locutus-help" hidden={panel !== "help"}>
        <div className="grid gap-2 pb-4 text-xs leading-relaxed text-mut">
          <p>輸入超過 {num(LOCUTUS_INTERACTIVE_LIMIT)} tokens 自動轉批次。預設即時最多排隊 {LOCUTUS_INTERACTIVE_WAIT_MS / 1000} 秒，批次 {LOCUTUS_BATCH_WAIT_MS / 60000} 分鐘。使用中的槽位會先完成目前的工作。</p>
          <p>首段含推理文字。首個回答計入可見內容、拒答或工具呼叫。兩者都從閘道收到請求起算。預填及生成由引擎回報，與其他欄位重疊，不可加總。</p>
          <p>各欄只統計成功且有回報的請求。P95 表示 95% 的樣本在該時間內完成。未回報以「—」表示。</p>
        </div>
      </div>
    </section>
  );
}
