import { locutusCapacity, locutusDiagnostics, locutusReady } from "@aihub/providers";
import Link from "next/link";
import { liveSupply, type LiveSupply } from "@/server/locutus";
import { fmtTime } from "@/server/cluster";
import { CopyModel, LiveRefresh, NodeVersion } from "./LocutusPanel";
import { Chip, num } from "./ui";

type Group = LiveSupply["supply"][number];
const tokens = (n?: number | null) => (n ? num(n) + " tokens" : "未回報");
const value = (v?: boolean | string) => (v === undefined ? "未回報" : v === true ? "支援" : v === false || v === "none" ? "不支援" : v);

export function sourceStatus(g: Group, address: string, enabled: boolean) {
  const source = g.sources.find((x) => x.node.address === address)!;
  const m = source.model;
  if (g.test) return "測試模型";
  if (!g.valid || !/^[a-f0-9]{64}$/i.test(m.sha256)) return "代號或雜湊無效";
  if (!locutusReady(m)) return m.engine === "unhealthy" && m.state !== "expired" && !m.issue ? "引擎異常" : m.state === "expired" ? "回報逾時" : locutusDiagnostics(m).load;
  if (!m.formats.includes("openai")) return "協定不相容";
  if (g.hash !== m.sha256) return "版本隔離";
  if (!enabled) return "暫停派送";
  return locutusCapacity([source.node]).label;
}

export function SupplySummary({ data }: { data: LiveSupply }) {
  return (
    <>
      <dl className="card grid min-w-0 grid-cols-2 gap-y-4 py-4 lg:grid-cols-4">
        {data.metrics.map(([label, val, sub], i) => (
          <div key={label} className="border-line px-3 even:border-l lg:not-first:border-l lg:px-4">
            <dt className="text-sm text-mut">{label}</dt>
            <dd className={`my-1 text-xl font-bold tabular-nums ${!i ? "text-acc" : ""}`}>{data.hub.ok ? val : "—"}</dd>
            <dd className="text-xs text-mut">{sub}</dd>
          </div>
        ))}
      </dl>
      {data.reason && (
        <p className="note bg-warnb text-warn" role={data.hub.ok ? "status" : "alert"}>
          {data.reason}
        </p>
      )}
    </>
  );
}

export async function LocutusCatalog({ enabled, history }: { enabled: boolean; history: string[] }) {
  const data = await liveSupply(enabled);
  const models = data.supply.filter((g) => !g.test);
  const archived = new Set([...history, ...data.supply.filter((g) => g.test).map((g) => g.id)].filter((id) => !models.some((m) => m.id === id)));
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          Locutus <Chip kind={data.available.length ? "ok" : "mute"}>{!data.hub.ok ? "狀態不明" : !enabled ? "暫停派送" : data.available.length ? "服務中" : "暫無供應"}</Chip>
        </h2>
        <Link className="btn btn-ghost btn-sm" href="/admin/locutus">
          管理節點 →
        </Link>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-mut">
        <span>節點自動回報 · 規格唯讀 · <Link href="/admin/locutus#performance">查看分流與耗時 →</Link></span>
        <LiveRefresh updatedAt={data.updatedAt} />
      </div>
      <SupplySummary data={data} />
      {models.map((g) => {
        const id = "locutus/" + g.id;
        const ready = g.allowed.length > 0;
        const queue = !!g.capacity.slots && !g.capacity.idle;
        const caps = g.capabilities;
        const features = [
          caps.tools && (caps.toolChoice === "any" ? "可指定工具" : caps.toolChoice === "required" ? "可強制呼叫" : "自動選擇工具"),
          caps.parallelToolCalls && "平行工具",
          caps.responseFormat === "json_schema" ? "JSON Schema 嚴格驗證" : caps.responseFormat === "json_object" && "JSON 物件",
          caps.reasoning && "推理輸出",
        ].filter(Boolean);
        return (
          <article id={id} key={id} className="card grid min-w-0 gap-3 p-4 [overflow-wrap:anywhere] md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex min-w-0 flex-wrap items-center gap-2 font-semibold">
                <code className="select-all">{id}</code>
                <Chip kind={queue ? "warn" : ready ? "ok" : "mute"}>
                  {ready || queue ? g.capacity.label : g.sources.length === 1 ? sourceStatus(g, g.sources[0]!.node.address, enabled) : "暫不可用"}
                </Chip>
              </h3>
              <CopyModel id={id} />
            </div>
            {g.sources.some((x) => x.model.state !== "expired" && x.model.issue === "id_mismatch") && (
              <p className="text-sm text-warn">模型識別不符。請對照節點日誌的 expected 與 actual，檢查後端模型代號。</p>
            )}
            {g.conflict && <p className="text-sm text-warn">同名模型版本衝突，已隔離雜湊不同的節點。</p>}
            <dl className="grid grid-cols-2 gap-3 border-y border-line py-3 xl:grid-cols-4">
              {[
                ["共同上下文", tokens(g.context)],
                ["最大輸出", tokens(g.maxOutputTokens)],
                ["可接單節點", g.allowed.length + " / " + g.sources.length],
                ["用量計費", "內部免費"],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-mut">{k}</dt>
                  <dd className="mt-1 font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
            {g.hash && <p className="text-sm">共同能力　{features.join(" · ") || "未回報進階能力"}</p>}
            <div className="text-xs text-mut">
              {ready ? "已列入" : "未列入"}內部 /v1/models · {g.sources.map((x) => x.node.name).join("、")}
            </div>
            <details>
              <summary className="cursor-pointer py-2 text-sm font-semibold text-acc">模型能力與來源</summary>
              {g.sources.map(({ node, model: m }) => {
                const live = data.linked.find((x) => x.address === node.address)!;
                return (
                  <section key={node.address} className="mt-2 grid gap-2 border-t border-line pt-3 text-sm">
                    <div className="flex flex-wrap justify-between gap-1">
                      <strong>
                        {node.name} · {sourceStatus(g, node.address, enabled)}
                      </strong>
                      <span className="text-xs text-mut">{live.reportedAt ? "回報 " + fmtTime(new Date(live.reportedAt)) : m.state ? "等待首次回報" : "舊版 · 僅連線宣告"}</span>
                    </div>
                    <dl className="grid gap-x-6 gap-y-2 lg:grid-cols-2">
                      {[
                        ["引擎健康", locutusDiagnostics(m).engine],
                        ["引擎版本", m.engineVersion ?? "未回報"],
                        ["模型載入", locutusDiagnostics(m).load],
                        ["支援協定", m.formats.join(" · ")],
                        ["輸入計數", live.tokenizer === undefined ? "未回報" : live.tokenizer ? "Strata 模型分詞" : "舊版估算"],
                        ["即時 / 批次排隊", live.queue ? live.queue.interactive.waiting + " / " + live.queue.batch.waiting : "未回報"],
                        ["上下文", tokens(m.context)],
                        ["最大輸出", tokens(m.maxOutputTokens)],
                        ["圖片輸入", value(m.vision)],
                        ["工具呼叫", value(m.tools)],
                        ["平行工具", value(m.parallelToolCalls)],
                        ["工具選擇", m.toolChoice === "any" ? "自動、強制或指定工具" : m.toolChoice === "required" ? "自動或強制" : m.toolChoice === "auto" ? "僅自動" : "未回報"],
                        ["結構化輸出", m.responseFormat === "json_schema" ? "JSON Schema 嚴格驗證" : m.responseFormat === "json_object" ? "僅 JSON 物件" : value(m.responseFormat)],
                        ["推理輸出", value(m.reasoning)],
                        ["保留推理歷史", value(m.preserveReasoning)],
                      ].map(([k, v]) => (
                        <div key={k} className="flex flex-wrap justify-between gap-1">
                          <dt className="text-mut">{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                      <div className="flex flex-wrap justify-between gap-1">
                        <dt className="text-mut">節點版本</dt>
                        <dd><NodeVersion agent={live.agent} /></dd>
                      </div>
                    </dl>
                    <code className="select-all text-xs text-mut">模型 SHA-256 · {m.sha256 || "未回報"}</code>
                  </section>
                );
              })}
              <p className="mt-3 text-xs text-mut">同版本採共同上限與能力，未回報的能力不列入保證規格。</p>
            </details>
          </article>
        );
      })}
      {archived.size > 0 && (
        <details className="card p-4">
          <summary className="cursor-pointer text-sm text-mut">歷史與測試模型 · {archived.size}</summary>
          {[...archived].map((id) => (
            <p className="mt-2 break-all text-sm" key={id}>
              locutus/{id} · {data.hub.ok ? "不派送" : "即時狀態不明"}
            </p>
          ))}
        </details>
      )}
    </>
  );
}
