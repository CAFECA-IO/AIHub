"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useConfirm, type ConfirmOptions } from "./ConfirmDialog";
import { Switch } from "./Switch";

interface Tier {
  minPromptTokens: number;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite5m: string;
  cacheWrite1h: string;
}
type Verification = {
  checked: string; success: string | null; latency: number | null;
  reason: string | null; failures: number; isolated: boolean;
};

function HealthLine({ state, provider = false }: { state: Verification | null; provider?: boolean }) {
  if (!state) return <span className="text-xs text-mut">待驗證</span>;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mut">
      <span className={state.isolated ? "text-bad font-semibold" : state.reason ? "text-warn" : "text-ok"}>
        {state.isolated ? "自動隔離中" : state.reason ? "異常" : provider ? "最近一次認證通過" : "驗證通過"}
      </span>
      <span>{state.reason ? "最近驗證" : "最近成功"} {state.checked} · {state.latency} ms</span>
      {state.reason && <span className="text-bad">{state.reason} · 連續 {state.failures} 次</span>}
      {state.reason && <span>上次成功 {state.success ?? "尚無紀錄"}</span>}
      {state.isolated && <span>{provider ? "這家供應商的模型已暫停派送" : "已從清單隱藏"}，重測通過後自動恢復</span>}
    </div>
  );
}

interface ProviderView {
  health: Verification | null;
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  enabled: boolean;
  keyLast4: string | null;
  hasKey: boolean;
  /** Info: (20261219 - Luphia) 金鑰來自環境變數而非後臺 */
  envKey: boolean;
  /** Info: (20261219 - Luphia) 存了金鑰但以目前的主金鑰解不開 */
  keyBroken: boolean;
  checkedAt: string | null;
  checkOk: boolean | null;
  checkMessage: string | null;
  /** Info: (20270102 - Luphia) 最近一次向上游同步模型清單 */
  syncedAt: string | null;
  syncOk: boolean | null;
  syncMessage: string | null;
  syncSource: string | null;
}
/** Info: (20261219 - Luphia) 與 @aihub/providers 的 ModelCapabilities 相同（client 元件不直接匯入伺服器端套件） */
interface Capabilities {
  tools: boolean;
  toolChoice: "any" | "required" | "auto";
  parallelToolCalls: boolean;
  responseFormat: "json_schema" | "json_object" | "none";
  reasoning: boolean;
}
type Source = "upstream" | "probe" | "builtin" | "default";
interface ModelView {
  health: Verification | null;
  id: string;
  upstreamId: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  prices: Tier[];
  enabled: boolean;
  capabilities: Capabilities;
  /** Info: (20270102 - Luphia) active、deprecated、retired、missing、unavailable */
  lifecycle: string;
  retiresAt: string | null;
  missingSince: string | null;
  referencePrices: Tier[] | null;
  /** Info: (20270102 - Luphia) 各欄位的來源；空物件表示同步前的舊資料 */
  sources: Record<string, Source>;
  probe: { ok: boolean; message: string; at: string } | null;
  /** Info: (20270102 - Luphia) 上游牌價與目前報價不同 */
  priceDiffers: boolean;
}

const SOURCE_LABEL: Record<Source, string> = { upstream: "上游 API", probe: "實測", builtin: "內建值", default: "預設值" };
const GONE: Record<string, string> = { retired: "上游已退役", missing: "上游已移除", unavailable: "上游回報不存在" };
const routableLifecycle = (m: ModelView) => m.lifecycle === "active" || m.lifecycle === "deprecated";

function ModelBadges({ m }: { m: ModelView }) {
  return (
    <span className="flex flex-wrap gap-1">
      {GONE[m.lifecycle] && <span className="chip chip-bad">{GONE[m.lifecycle]}</span>}
      {m.lifecycle === "deprecated" && <span className="chip chip-warn">預定退役 {m.retiresAt ?? "（日期未定）"}</span>}
      {!m.prices.length && routableLifecycle(m) && <span className="chip chip-acc">未定報價</span>}
      {m.priceDiffers && <span className="chip chip-warn">上游牌價已變動</span>}
    </span>
  );
}

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

const price = (v: string) => `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
const tokens = (n: number | null) => (n === null ? "上游未提供" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}K`);
const EMPTY_TIER: Tier = { minPromptTokens: 0, input: "", output: "", cacheRead: "", cacheWrite5m: "", cacheWrite1h: "" };
const PRICE_FIELDS: [keyof Omit<Tier, "minPromptTokens">, string][] = [
  ["input", "輸入"],
  ["output", "輸出"],
  ["cacheRead", "快取讀取"],
  ["cacheWrite5m", "快取寫入（短）"],
  ["cacheWrite1h", "快取寫入（長）"],
];

export function ProviderPicker({ id, options }: { id: string; options: { id: string; label: string }[] }) {
  const router = useRouter();
  return (
    <select
      aria-label="選擇供應商"
      className="input min-h-11 w-full min-w-0 md:hidden"
      value={id}
      onChange={(e) => router.push("/admin/providers?provider=" + encodeURIComponent(e.target.value))}
    >
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** Info: (20261219 - Luphia) 一家供應商：金鑰、啟用狀態與它的模型 */
export function ProviderCard({ provider: p, models, canSaveKey }: { provider: ProviderView; models: ModelView[]; canSaveKey: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [requestedPage, setPage] = useState(0);
  const [connection, setConnection] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [key, setKey] = useState("");
  /** Info: (20270102 - Luphia) 正在檢視的模型 id（規格唯讀，只能調整報價） */
  const [editing, setEditing] = useState<string | null>(null);
  const run = async (fn: () => Promise<string | { ok: boolean; text: string }>) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await fn();
      setMessage(typeof r === "string" ? { ok: true, text: r } : r);
      router.refresh();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const act = async (action: string, done: string, ask?: ConfirmOptions) => {
    if (ask && !(await confirm(ask))) return;
    void run(async () => {
      const j = await post(`/api/admin/providers/${p.id}`, { action });
      if (action === "clear_key") {
        setKey("");
        setKeyOpen(false);
        setOptimistic({});
      }
      return action === "test" ? { ok: Boolean(j.ok), text: String(j.message) } : done;
    });
  };
  const saveKey = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post(`/api/admin/providers/${p.id}`, { action: "set_key", key });
      setKey("");
      setKeyOpen(false);
      setOptimistic({});
      return "金鑰已儲存。建議按「測試連線」確認。";
    });
  };
  /** Info: (20261219 - Luphia) 開關切下去後先顯示新狀態（失敗時還原），不必等頁面重新整理 */
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const flip = async (id: string, next: boolean, send: () => Promise<unknown>, done: string) => {
    if (busy) return; // Info: (20261219 - Luphia) 開關在儲存期間不變灰（變灰會像是關閉），改為忽略重複點擊
    setOptimistic((o) => ({ ...o, [id]: next }));
    await run(async () => {
      try {
        await send();
      } catch (e) {
        setOptimistic((o) => {
          const { [id]: _, ...rest } = o;
          return rest;
        });
        throw e;
      }
      return done;
    });
  };
  const modelOn = (m: ModelView) => optimistic[m.id] ?? m.enabled;
  const toggleModel = async (m: ModelView, next: boolean) => {
    const body = "請先確認報價：使用者會照這裡的價格被扣款。";
    if (next && !(await confirm({ title: `開放 ${m.id}？`, body, confirmLabel: "開放" }))) return;
    await flip(m.id, next, () => post("/api/admin/models", { action: next ? "enable" : "disable", id: m.id }), next ? `${m.id} 已開放。` : `${m.id} 已停用。`);
  };
  const providerOn = optimistic[`provider:${p.id}`] ?? p.enabled;
  const toggleProvider = async (next: boolean) => {
    if (!next && !(await confirm({ title: `停用 ${p.name}？`, body: "它的所有模型會立刻無法呼叫。", confirmLabel: "停用", danger: true }))) return;
    await flip(`provider:${p.id}`, next, () => post(`/api/admin/providers/${p.id}`, { action: next ? "enable" : "disable" }), next ? `${p.name} 已啟用。` : `${p.name} 已停用。`);
  };

  const status = p.keyBroken ? <span className="chip chip-bad">金鑰無法解開</span> : !p.hasKey ? <span className="chip chip-mute">未設定金鑰</span> : null;
  const routable = (m: ModelView) => providerOn && p.hasKey && !p.health?.isolated && modelOn(m) && m.prices.length > 0 && routableLifecycle(m) && !m.health?.isolated;
  const open = models.filter(routable).length;
  const selected = models.find((m) => m.id === editing);
  const [view, setView] = useState<"all" | "open" | "attention" | "unpriced">("all");
  // Info: (20270102 - Luphia) 需要處理：開放中但上游已下架或排定退役、上游牌價變動
  const attention = (m: ModelView) => (m.enabled && m.lifecycle !== "active") || m.priceDiffers;
  const filtered = models.filter((m) => view === "all" || (view === "open" ? routable(m) : view === "attention" ? attention(m) : !m.prices.length && routableLifecycle(m)));
  const attentionCount = models.filter(attention).length;
  const pageSize = 7;
  const pages = Math.ceil(filtered.length / pageSize);
  const page = Math.min(requestedPage, Math.max(0, pages - 1));
  const shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const savePrices = (m: ModelView, prices: Tier[]) =>
    run(async () => {
      await post("/api/admin/models", { action: "prices", id: m.id, prices });
      return m.id + " 的報價已更新，之後的請求照新價格計費。";
    });
  const probe = (m: ModelView) =>
    run(async () => {
      const j = await post("/api/admin/models", { action: "probe", id: m.id });
      return { ok: Boolean(j.ok), text: String(j.message) };
    });
  const syncNow = () =>
    run(async () => {
      const j = await post(`/api/admin/providers/${p.id}`, { action: "sync" });
      return { ok: Boolean(j.ok), text: `同步${j.ok ? "完成" : "失敗"}：${String(j.message)}` };
    });

  return (
    <section className="card flex flex-col gap-4 p-5" aria-label={p.name}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 flex flex-wrap items-center gap-2 text-[16px] font-[650]">
            {p.name} {status}
          </h2>
          {providerOn && p.hasKey && (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <HealthLine provider state={p.health} />
              <button className="text-xs text-acc hover:underline" type="button" onClick={() => router.refresh()}>更新狀態</button>
            </div>
          )}
          <p className="mt-1 text-xs text-mut">
            {p.syncedAt ? (
              <span className={p.syncOk ? "" : "text-bad"}>
                上游模型清單{p.syncOk ? "同步" : "同步失敗"} · {p.syncedAt} · {p.syncMessage}
              </span>
            ) : p.hasKey ? (
              "尚未同步上游模型清單"
            ) : (
              "設定金鑰後會自動同步上游模型清單"
            )}
          </p>
          <p className="mt-1 text-xs text-mut">
            {p.checkedAt ? (
              <span className={p.checkOk ? "text-ok" : "text-bad"}>
                手動連線測試{p.checkOk ? "通過" : "失敗"} · {p.checkedAt}
              </span>
            ) : (
              "尚未手動測試連線"
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-ghost btn-sm" type="button" disabled={busy || !p.hasKey} onClick={() => void syncNow()}>
            {busy ? "處理中…" : "同步上游模型"}
          </button>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy}
            aria-expanded={connection}
            onClick={() => {
              setConnection(!connection);
              setKeyOpen(false);
              setKey("");
            }}
          >
            連線設定 {connection ? "−" : "＋"}
          </button>
          <Switch
            checked={providerOn}
            label={providerOn ? "啟用" : "停用"}
            ariaLabel={`啟用 ${p.name}`}
            disabled={!providerOn && !p.hasKey}
            onChange={(next) => void toggleProvider(next)}
          />
        </div>
      </div>

      {connection && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
          <div className="min-w-0 text-sm">
            <p className="break-all font-mono text-xs">{p.baseUrl}</p>
            <p>金鑰　{p.keyLast4 ? "••••" + p.keyLast4 : p.envKey ? "沿用環境變數 ANTHROPIC_API_KEY" : "未設定"}</p>
            {p.checkMessage && <p className="break-all text-xs text-mut">{p.checkMessage}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy || !canSaveKey}
              onClick={() => {
                setKeyOpen(!keyOpen);
                setKey("");
              }}
            >
              {p.keyLast4 ? "更換金鑰" : "設定金鑰"}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !p.hasKey} onClick={() => act("test", "")}>
              測試連線
            </button>
          </div>
        </div>
      )}
      {keyOpen && (
        <form onSubmit={saveKey} className="flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1.5">
            <label htmlFor={`key-${p.id}`} className="label">
              {p.name} 的 API 金鑰
            </label>
            <input
              id={`key-${p.id}`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              required
              minLength={8}
              maxLength={500}
              className="input w-full font-mono"
            />
          </div>
          <button type="submit" className="btn" disabled={busy}>
            儲存金鑰
          </button>
          {p.keyLast4 && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() =>
                act("clear_key", "金鑰已清除。", {
                  title: `清除 ${p.name} 的金鑰？`,
                  body: p.id === "anthropic" ? "之後改用環境變數 ANTHROPIC_API_KEY（若有設定）。" : "供應商會一併停用，它的模型會立刻無法呼叫。",
                  confirmLabel: "清除金鑰",
                  danger: true,
                })
              }
            >
              清除金鑰
            </button>
          )}
          <p className="m-0 basis-full text-xs text-mut">金鑰加密後存放，儲存後只顯示末四碼，無法再讀出。</p>
        </form>
      )}

      {message && (
        <p role={message.ok ? "status" : "alert"} className={`m-0 ${message.ok ? "text-ok" : "text-bad"}`}>
          {message.text}
        </p>
      )}

      {selected ? (
        <ModelDetail key={selected.id} model={selected} busy={busy} onClose={() => setEditing(null)} onSavePrices={(prices) => savePrices(selected, prices)} onProbe={() => probe(selected)} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <h3 className="font-semibold">
              模型管理
              <span className="ml-3 text-xs font-normal text-mut">
                可派送 {open} / {models.length}
              </span>
            </h3>
            <select
              aria-label="篩選模型"
              className="input min-h-10 w-auto"
              value={view}
              onChange={(e) => {
                setView(e.target.value as typeof view);
                setPage(0);
              }}
            >
              <option value="all">全部模型</option>
              <option value="open">可派送</option>
              <option value="attention">需要處理（{attentionCount}）</option>
              <option value="unpriced">未定報價</option>
            </select>
            <span className="text-xs text-mut">每百萬 Token · USD · 多階價格顯示首階</span>
          </div>
          <div>
            <div className="hidden grid-cols-[minmax(0,1fr)_75px_75px_110px] gap-3 pb-2 text-right text-xs text-mut lg:grid">
              <span className="text-left">模型</span>
              <span>輸入</span>
              <span>輸出</span>
              <span>開放設定</span>
            </div>
            {shown.map((m) => (
              <div key={m.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-line py-2 lg:grid-cols-[minmax(0,1fr)_75px_75px_110px]">
                <div className="min-w-0">
                  <button className="min-h-10 min-w-0 break-all text-left font-medium text-acc hover:underline" disabled={busy} onClick={() => setEditing(m.id)} aria-label={"查看與調整報價 " + m.id}>
                    {m.name || m.id} ›<span className="block font-mono text-xs text-mut">{m.id}</span>
                  </button>
                  <ModelBadges m={m} />
                </div>
                {(["input", "output"] as const).map((k) => (
                  <span key={k} className="hidden text-right tabular-nums lg:block">
                    {m.prices[0] ? price(m.prices[0][k]) : "—"}
                    {m.prices.length > 1 ? " 起" : ""}
                  </span>
                ))}
                <div className="justify-self-end">
                  <Switch
                    checked={modelOn(m)}
                    label={modelOn(m) ? "開放" : "停用"}
                    ariaLabel={"開放 " + m.id}
                    disabled={!modelOn(m) && (!m.prices.length || !routableLifecycle(m))}
                    onChange={(next) => void toggleModel(m, next)}
                  />
                </div>
                {modelOn(m) && <div className="col-span-full min-w-0">
                  {!providerOn || !p.hasKey || p.health?.isolated
                    ? <span className="text-xs text-mut">供應商不可用，暫停派送</span>
                    : !routableLifecycle(m)
                      ? <span className="text-xs text-bad">{GONE[m.lifecycle]}，已停止派送；呼叫這個模型會收到說明原因的 404</span>
                      : <HealthLine state={m.health} />}
                </div>}
                <span className="col-span-2 text-xs text-mut lg:hidden">
                  {m.prices[0] ? "輸入 " + price(m.prices[0].input) + " · 輸出 " + price(m.prices[0].output) : "尚無價格"}
                </span>
              </div>
            ))}
            {!filtered.length && <p className="text-mut">{models.length ? "沒有符合篩選的模型。" : p.hasKey ? "尚無模型，按「同步上游模型」取得清單。" : "設定金鑰後會自動同步上游的模型清單。"}</p>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-mut">模型清單、名稱、規格與能力以上游 API 與實測為準，每 6 小時自動同步；這裡只能調整報價與開放。</span>
            {pages > 1 && (
              <div className="flex items-center gap-2">
                <button className="btn btn-ghost btn-sm" disabled={!page} onClick={() => setPage(page - 1)}>
                  上一頁
                </button>
                {page + 1} / {pages}
                <button className="btn btn-ghost btn-sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                  下一頁
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Info: (20270102 - Luphia) 模型詳情：規格與能力唯讀（標示來源），報價可調整 */
function ModelDetail({ model: m, busy, onClose, onSavePrices, onProbe }: { model: ModelView; busy: boolean; onClose: () => void; onSavePrices: (prices: Tier[]) => void; onProbe: () => void }) {
  const src = (field: string) => (m.sources[field] ? SOURCE_LABEL[m.sources[field]] : "同步前的舊資料");
  const c = m.capabilities;
  const rows: [string, string, string][] = [
    ["顯示名稱", m.name, src("name")],
    ["上下文長度", tokens(m.contextWindow), src("contextWindow")],
    ["輸出上限", tokens(m.maxOutputTokens), src("maxOutputTokens")],
    ["工具呼叫", c.tools ? (c.parallelToolCalls ? "支援（可平行）" : "支援") : "不支援", src("tools")],
    ["強制呼叫工具", !c.tools ? "—" : c.toolChoice === "any" ? "可指定工具" : c.toolChoice === "required" ? "只能 required" : "不能強制（改成 auto）", src("toolChoice")],
    ["結構化輸出", c.responseFormat === "json_schema" ? "json_schema 與 json_object" : c.responseFormat === "json_object" ? "只有 json_object" : "不支援", src("responseFormat")],
    ["思考內容", c.reasoning ? "會輸出" : "不輸出", src("reasoning")],
  ];
  return (
    <div className="min-w-0 border-t border-line pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="break-all font-semibold">
          {m.name} <span className="font-mono text-xs font-normal text-mut">{m.id}</span>
        </h3>
        <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={onClose}>
          返回模型列表
        </button>
      </div>
      <div className="mt-2">
        <ModelBadges m={m} />
        {m.lifecycle === "deprecated" && <p className="m-0 mt-1 text-xs text-warn">上游已排定退役：到期前仍可呼叫，回應會附 Sunset 標頭提醒使用者；到期後上游會回報退役，AIHub 自動停止派送。</p>}
        {GONE[m.lifecycle] && (
          <p className="m-0 mt-1 text-xs text-bad">
            {GONE[m.lifecycle]}{m.missingSince ? `（${m.missingSince} 起）` : m.retiresAt ? `（${m.retiresAt}）` : ""}，已停止派送。呼叫這個模型的使用者會收到說明原因的 404。
            {m.lifecycle === "missing" && " 重新出現在上游清單時會自動恢復。"}
            {m.lifecycle === "unavailable" && " 同步時會每天重新實測一次，可用就自動恢復。"}
          </p>
        )}
      </div>
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, value, source]) => (
          <div key={label} className="contents">
            <dt className="text-mut">{label}</dt>
            <dd className="m-0 break-all">{value}</dd>
            <dd className="m-0 text-right text-xs text-mut">{source}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-mut">
        <span className={m.probe ? (m.probe.ok ? "text-ok" : "text-warn") : ""}>{m.probe ? `${m.probe.message} · ${m.probe.at}` : m.prices.length ? "能力尚未實測，下次同步時自動實測" : "定好報價後會自動實測能力"}</span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !routableLifecycle(m) && m.lifecycle !== "unavailable"} onClick={onProbe}>
          {busy ? "處理中…" : "重新實測能力"}
        </button>
      </div>
      <p className="m-0 mt-1 text-xs text-mut">實測會送幾個很短的請求給上游（基本對話、工具呼叫、強制工具、結構化輸出），費用由平臺負擔。</p>
      <PriceForm key={m.id} model={m} busy={busy} onSubmit={onSavePrices} />
    </div>
  );
}

function PriceForm({ model, busy, onSubmit }: { model: ModelView; busy: boolean; onSubmit: (prices: Tier[]) => void }) {
  const initial = model.prices.length ? model.prices : (model.referencePrices ?? [EMPTY_TIER]);
  const [tiers, setTiers] = useState<Tier[]>(initial.map((t) => ({ ...t })));
  const uid = model.id.replace(/[^\w-]/g, "-");
  const setTier = (i: number, patch: Partial<Tier>) => setTiers((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(tiers);
  };
  const ref = model.referencePrices;
  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3 rounded-[10px] border border-line p-4">
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="label mb-2 p-0">報價（美元／百萬 token）</legend>
        {ref && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-mut">
            <span>
              上游牌價：{ref.map((t) => `${t.minPromptTokens ? `≥${t.minPromptTokens.toLocaleString("en-US")} ` : ""}輸入 ${price(t.input)}、輸出 ${price(t.output)}`).join("；")}
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTiers(ref.map((t) => ({ ...t })))}>
              填入上游牌價
            </button>
          </div>
        )}
        {!model.prices.length && ref && <p className="m-0 text-xs text-warn">已預填上游牌價，請核對後按「儲存報價」。</p>}
        {tiers.map((t, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <Field id={`min-${uid}-${i}`} label={i === 0 ? "提示達幾個 token 起適用" : "門檻"} small>
              <input
                id={`min-${uid}-${i}`}
                value={t.minPromptTokens}
                onChange={(e) => setTier(i, { minPromptTokens: Number(e.target.value.replace(/\D/g, "")) || 0 })}
                inputMode="numeric"
                className="input w-full"
              />
            </Field>
            {PRICE_FIELDS.map(([f, label]) => (
              <Field key={f} id={`${f}-${uid}-${i}`} label={label} small>
                <input id={`${f}-${uid}-${i}`} value={t[f]} onChange={(e) => setTier(i, { [f]: e.target.value })} required inputMode="decimal" className="input w-full" />
              </Field>
            ))}
            {tiers.length > 1 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTiers((ts) => ts.filter((_, j) => j !== i))} aria-label={`移除第 ${i + 1} 列價格`}>
                移除
              </button>
            )}
          </div>
        ))}
        <div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={tiers.length >= 6}
            onClick={() => setTiers((ts) => [...ts, { ...EMPTY_TIER, minPromptTokens: 200_000 }])}
          >
            加一列長提示價格
          </button>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn" disabled={busy}>
          儲存報價
        </button>
        <span className="text-xs text-mut">需要一列門檻為 0 的基本價格。供應商不另收快取寫入費時，快取寫入填與輸入相同的價格。改價只影響之後的請求。</span>
      </div>
    </form>
  );
}

function Field({ id, label, grow, small, children }: { id: string; label: string; grow?: boolean; small?: boolean; children: React.ReactNode }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${grow ? "flex-[2_1_220px]" : small ? "flex-[1_1_110px]" : "flex-[1_1_170px]"}`}>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children}
    </div>
  );
}
