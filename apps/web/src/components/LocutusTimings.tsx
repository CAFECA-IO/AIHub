import type { LiveSupply } from "@/server/locutus";
import { fmtTime } from "@/server/cluster";
import { LocutusFlow } from "./LocutusFlow";
import { elapsed, laneName, laneQueue, lanes, laneStats, stageKeys, stages, timeToFirst, tokenMismatch, type TimingRow } from "./locutus-data";
import { Chip, num } from "./ui";

function outcome(r: TimingRow) {
  if (r.status === "aborted") return <Chip>已取消</Chip>;
  if (r.errorCode === "locutus_queue_timeout") return <Chip kind="warn">排隊逾時</Chip>;
  if (r.status !== "ok") return <Chip kind="bad" title={r.errorCode ?? undefined}>失敗</Chip>;
  if (r.errorCode === "usage_estimated") return <Chip kind="warn">用量估算</Chip>;
  if (tokenMismatch(r)) return <Chip kind="warn">分詞數不符</Chip>;
  return <Chip kind="ok">完成</Chip>;
}

export function LocutusTimings({ rows, data, names }: { rows: TimingRow[]; data: LiveSupply; names: Map<string, string> }) {
  const queues = data.linked.map((n) => n.queue);
  const exact = data.linked.filter((n) => n.tokenizer === true).length;
  const busy = data.linked.reduce((total, n) => total + (n.tokenizing ?? 0), 0);
  const source = !data.linked.length || data.linked.some((n) => n.tokenizer === undefined) ? "分詞狀態未知" :
    !exact ? "舊版節點 · 輸入量為估算" : exact === data.linked.length ? "Strata 模型分詞" : "部分節點使用估算";
  const recent = rows.slice(0, 12);
  return (
    <LocutusFlow
      lanes={lanes.map((lane) => ({ lane, live: laneQueue(queues, lane), stats: laneStats(rows, lane) }))}
      tokenizer={source + (busy ? " · 分詞中 " + busy + " 筆" : "")}
    >
      {!!recent.length && (
        <div className="max-h-[55vh] overflow-y-auto overscroll-contain" tabIndex={0} aria-label="逐筆請求的計量紀錄">
          {recent.map((row) => {
            const t = row.timing;
            if (!t) return null;
            const node = t.nodeAddress ? names.get(t.nodeAddress) ?? t.nodeAddress.slice(0, 10) : null;
            return (
              <article key={row.id} className="grid gap-2 border-t border-line py-3 pr-2 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <strong>{laneName[t.lane]}</strong>{outcome(row)}
                  <span>{row.completedAt && fmtTime(row.completedAt)}</span>
                  <span className="text-xs text-mut">{node && node + " · "}{row.modelId}</span>
                </div>
                <dl className="grid grid-cols-2 gap-x-2 gap-y-2 tabular-nums min-[390px]:grid-cols-4 lg:grid-cols-8">
                  {stageKeys.map((key) => (
                    <div key={key}>
                      <dt className="text-xs text-mut">{stages[key]}</dt>
                      <dd>{elapsed(key === "latencyMs" ? row.latencyMs : t[key])}</dd>
                    </div>
                  ))}
                  <div>
                    <dt className="text-xs text-mut">派送至首段</dt>
                    <dd>{elapsed(timeToFirst(t))}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-mut">
                  <span>{t.source === "strata" ? "模型分詞" : "舊版估算"} {num(t.inputTokens)}</span>
                  {row.status === "ok" && <span>輸入 / 輸出 {num(row.promptTokens)} / {num(row.completionTokens)} tokens</span>}
                  {t.cachedTokens != null && <span>快取 {num(t.cachedTokens)}</span>}
                  {t.reasoningTokens != null && <span>推理 {num(t.reasoningTokens)} tokens</span>}
                  {t.wrapupMs != null && <span>推理收尾 {elapsed(t.wrapupMs)}</span>}
                  {t.decodeTokensPerSecond != null && <span>生成 {t.decodeTokensPerSecond.toFixed(1)} tokens/s</span>}
                  {row.errorCode && <code>{row.errorCode}</code>}
                  <code className="select-all">{row.id}</code>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </LocutusFlow>
  );
}
