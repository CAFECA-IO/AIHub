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
}
/** Info: (20261219 - Luphia) 與 @aihub/providers 的 ModelCapabilities 相同（client 元件不直接匯入伺服器端套件） */
interface Capabilities {
  tools: boolean;
  toolChoice: "any" | "required" | "auto";
  parallelToolCalls: boolean;
  responseFormat: "json_schema" | "json_object" | "none";
  reasoning: boolean;
}
const DEFAULT_CAPS: Capabilities = { tools: true, toolChoice: "any", parallelToolCalls: true, responseFormat: "json_schema", reasoning: false };
const TOOL_CHOICE: [Capabilities["toolChoice"], string][] = [
  ["any", "可以（required 與指定工具）"],
  ["required", "只能 required（指定工具改成 required）"],
  ["auto", "不能（改成 auto）"],
];
const RESPONSE_FORMAT: [Capabilities["responseFormat"], string][] = [
  ["json_schema", "json_schema 與 json_object"],
  ["json_object", "只有 json_object（json_schema 降級）"],
  ["none", "不支援（以 system 說明代替）"],
];
const capsSummary = (c: Capabilities) =>
  [
    c.tools
      ? `工具呼叫${c.toolChoice === "any" ? "" : c.toolChoice === "required" ? "（強制只能 required）" : "（不能強制）"}${c.parallelToolCalls ? "" : "，不能平行"}`
      : "不支援工具呼叫",
    c.responseFormat === "json_schema" ? "結構化輸出" : c.responseFormat === "json_object" ? "只有 JSON 模式" : "不支援 JSON 輸出",
    c.reasoning ? "會思考" : null,
  ]
    .filter(Boolean)
    .join(" · ");

interface ModelView {
  health: Verification | null;
  id: string;
  upstreamId: string;
  name: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  prices: Tier[];
  enabled: boolean;
  note: string | null;
  capabilities: Capabilities;
}

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

const price = (v: string) => `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
const tokens = (n: number | null) => (n === null ? "未填" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}K`);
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
  /** Info: (20261219 - Luphia) 正在編輯的模型 id；"new" 表示新增 */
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
    const body = "請先確認價格與上游目前的牌價一致：使用者會照這裡的價格被扣款。";
    if (next && !(await confirm({ title: `開放 ${m.id}？`, body, confirmLabel: "開放" }))) return;
    await flip(m.id, next, () => post("/api/admin/models", { action: next ? "enable" : "disable", id: m.id }), next ? `${m.id} 已開放。` : `${m.id} 已停用。`);
  };
  const providerOn = optimistic[`provider:${p.id}`] ?? p.enabled;
  const toggleProvider = async (next: boolean) => {
    if (!next && !(await confirm({ title: `停用 ${p.name}？`, body: "它的所有模型會立刻無法呼叫。", confirmLabel: "停用", danger: true }))) return;
    await flip(`provider:${p.id}`, next, () => post(`/api/admin/providers/${p.id}`, { action: next ? "enable" : "disable" }), next ? `${p.name} 已啟用。` : `${p.name} 已停用。`);
  };

  const status = p.keyBroken ? <span className="chip chip-bad">金鑰無法解開</span> : !p.hasKey ? <span className="chip chip-mute">未設定金鑰</span> : null;
  const routable = (m: ModelView) => providerOn && p.hasKey && !p.health?.isolated && modelOn(m) && !m.health?.isolated;
  const open = models.filter(routable).length;
  const selected = models.find((m) => m.id === editing);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const filtered = onlyOpen ? models.filter(routable) : models;
  const pageSize = 7;
  const pages = Math.ceil(filtered.length / pageSize);
  const page = Math.min(requestedPage, Math.max(0, pages - 1));
  const shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const saveModel = (body: Record<string, unknown>) =>
    run(async () => {
      if (selected) {
        await post("/api/admin/models", { action: "update", id: selected.id, ...body });
      } else {
        await post("/api/admin/models", { action: "create", providerId: p.id, ...body });
      }
      setEditing(null);
      return selected ? selected.id + " 已更新。" : "模型已新增（預設未開放）。";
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

      {editing ? (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="break-all font-semibold">{selected?.id ?? "新增模型"}</h3>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setEditing(null)}>
              取消編輯
            </button>
          </div>
          {selected && (
            <p className="text-xs text-mut">
              上下文 {tokens(selected.contextWindow)} · 輸出上限 {tokens(selected.maxOutputTokens)} · {capsSummary(selected.capabilities)}
            </p>
          )}
          <ModelForm key={editing} providerId={p.id} model={selected ?? null} busy={busy} onSubmit={saveModel} />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <h3 className="font-semibold">
              模型管理
              <span className="ml-3 text-xs font-normal text-mut">
                可派送 {open} / {models.length}
              </span>
            </h3>
            <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={onlyOpen}
                onChange={(e) => {
                  setOnlyOpen(e.target.checked);
                  setPage(0);
                }}
              />
              僅顯示可派送模型
            </label>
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
                <button className="min-h-10 min-w-0 break-all text-left font-medium text-acc hover:underline" disabled={busy} onClick={() => setEditing(m.id)} aria-label={"編輯 " + m.id}>
                  {m.name || m.id} ›<span className="block font-mono text-xs text-mut">{m.id}</span>
                </button>
                {(["input", "output"] as const).map((k) => (
                  <span key={k} className="hidden text-right tabular-nums lg:block">
                    {m.prices[0] ? price(m.prices[0][k]) : "—"}
                    {m.prices.length > 1 ? " 起" : ""}
                  </span>
                ))}
                <div className="justify-self-end">
                  <Switch checked={modelOn(m)} label={modelOn(m) ? "開放" : "停用"} ariaLabel={"開放 " + m.id} onChange={(next) => void toggleModel(m, next)} />
                </div>
                {modelOn(m) && <div className="col-span-full min-w-0">
                  {!providerOn || !p.hasKey || p.health?.isolated
                    ? <span className="text-xs text-mut">供應商不可用，暫停派送</span>
                    : <HealthLine state={m.health} />}
                </div>}
                <span className="col-span-2 text-xs text-mut lg:hidden">
                  {m.prices[0] ? "輸入 " + price(m.prices[0].input) + " · 輸出 " + price(m.prices[0].output) : "尚無價格"}
                </span>
              </div>
            ))}
            {!filtered.length && <p className="text-mut">{models.length ? "尚無可派送模型，取消篩選可查看全部。" : "尚無模型。"}</p>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setEditing("new")}>
              ＋ 新增模型
            </button>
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

function ModelForm({ providerId, model, busy, onSubmit }: { providerId: string; model: ModelView | null; busy: boolean; onSubmit: (body: Record<string, unknown>) => void }) {
  const [upstreamId, setUpstreamId] = useState("");
  const [name, setName] = useState(model?.name ?? "");
  const [contextWindow, setContextWindow] = useState(model?.contextWindow?.toString() ?? "");
  const [maxOutputTokens, setMaxOutputTokens] = useState(model?.maxOutputTokens?.toString() ?? "");
  const [note, setNote] = useState(model?.note ?? "");
  const [tiers, setTiers] = useState<Tier[]>(model?.prices.map((t) => ({ ...t })) ?? [{ ...EMPTY_TIER }]);
  const [caps, setCaps] = useState<Capabilities>(model?.capabilities ?? DEFAULT_CAPS);
  const setCap = (patch: Partial<Capabilities>) => setCaps((c) => ({ ...c, ...patch }));
  const uid = `${providerId}-${model?.upstreamId ?? "new"}`;
  const setTier = (i: number, patch: Partial<Tier>) => setTiers((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ upstreamId, name, contextWindow, maxOutputTokens, note, prices: tiers, capabilities: caps });
  };

  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-3 rounded-[10px] border border-line p-4">
      <div className="flex flex-wrap gap-3">
        {!model && (
          <Field id={`up-${uid}`} label="上游模型代號" grow>
            <input
              id={`up-${uid}`}
              value={upstreamId}
              onChange={(e) => setUpstreamId(e.target.value)}
              required
              maxLength={120}
              placeholder="上游文件裡的 model 名稱"
              className="input w-full font-mono"
            />
          </Field>
        )}
        <Field id={`name-${uid}`} label="顯示名稱" grow>
          <input id={`name-${uid}`} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} className="input w-full" />
        </Field>
        <Field id={`ctx-${uid}`} label="上下文長度（token，可留空）">
          <input id={`ctx-${uid}`} value={contextWindow} onChange={(e) => setContextWindow(e.target.value)} inputMode="numeric" className="input w-full" />
        </Field>
        <Field id={`out-${uid}`} label="輸出上限（token，可留空）">
          <input id={`out-${uid}`} value={maxOutputTokens} onChange={(e) => setMaxOutputTokens(e.target.value)} inputMode="numeric" className="input w-full" />
        </Field>
      </div>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="label mb-2 p-0">上游原價（美元／百萬 token）</legend>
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

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="label mb-2 p-0">能力（決定工具呼叫與結構化輸出怎麼轉換）</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={caps.tools} onChange={(e) => setCap({ tools: e.target.checked })} />
            工具呼叫
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={caps.parallelToolCalls} disabled={!caps.tools} onChange={(e) => setCap({ parallelToolCalls: e.target.checked })} />
            一次呼叫多個工具
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={caps.reasoning} onChange={(e) => setCap({ reasoning: e.target.checked })} />
            會輸出思考內容
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          <Field id={`tc-${uid}`} label="強制呼叫工具">
            <select
              id={`tc-${uid}`}
              value={caps.toolChoice}
              disabled={!caps.tools}
              onChange={(e) => setCap({ toolChoice: e.target.value as Capabilities["toolChoice"] })}
              className="input w-full"
            >
              {TOOL_CHOICE.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field id={`rf-${uid}`} label="結構化輸出（response_format）">
            <select
              id={`rf-${uid}`}
              value={caps.responseFormat}
              onChange={(e) => setCap({ responseFormat: e.target.value as Capabilities["responseFormat"] })}
              className="input w-full"
            >
              {RESPONSE_FORMAT.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </fieldset>

      <Field id={`note-${uid}`} label="備註（價格來源、核對日期）" grow>
        <input id={`note-${uid}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className="input w-full" />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn" disabled={busy}>
          {model ? "儲存" : "新增模型"}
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
