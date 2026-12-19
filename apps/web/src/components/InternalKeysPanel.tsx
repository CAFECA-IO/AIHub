"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Chip, num } from "./ui";
import { useConfirm } from "./ConfirmDialog";

interface InternalKeyView {
  id: string;
  name: string;
  note: string | null;
  prefix: string;
  budgetMicro: string | null;
  monthCostMicro: string;
  /** Info: (20261219 - Luphia) 計入預算的金額：已結算的成本加上進行中請求的預扣 */
  monthUsedMicro: string;
  monthRequests: number;
  lastUsedAt: string | null;
  createdAt: string;
  disabled: boolean;
  pausedAt: string | null;
  recent: number;
  previous: number;
  rejected: number;
  pausedRejects: number;
  lastReject: string | null;
  /** Info: (20261219 - Luphia) 已保存的知識經驗筆數 */
  knowledge: number;
}

const usd = (micro: string) => `$${(Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
const toUsdInput = (micro: string | null) => (micro === null ? "" : String(Number(micro) / 1_000_000));

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

const exhausted = (k: InternalKeyView) => k.budgetMicro !== null && BigInt(k.monthUsedMicro) >= BigInt(k.budgetMicro);
const spike = (k: InternalKeyView) => k.recent >= 10 && k.recent >= 3 * k.previous;
const state = (k: InternalKeyView) => k.disabled ? "已永久停用" : k.pausedAt ? "已暫停" : exhausted(k) ? "預算已用完" : "啟用中";
const filters = ["全部狀態", "啟用中", "已暫停", "預算已用完", "已永久停用", "流量異常", "有拒絕請求"];
const columns = ["服務 / 金鑰前綴", "狀態", "預算用量 / 每月上限", "本月成本", "本月請求", "近 5 分鐘", "操作"];
const grid = "grid grid-cols-2 gap-4 px-4 py-4 lg:grid-cols-[1.6fr_1fr_1.3fr_1fr_0.7fr_1.1fr_150px] lg:items-center";

interface PanelProps {
  keys: InternalKeyView[];
  metrics: [string, string, string][];
  updatedAt: string;
}

export function InternalKeysPanel({ keys, metrics, updatedAt }: PanelProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = refreshing || saving;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("全部狀態");
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const focusKey = keys.find((k) => k.id === inspecting);
  const search = query.trim().toLowerCase();
  const visible = keys.filter((k) => {
    if (![k.name, k.note, k.prefix].some((v) => v?.toLowerCase().includes(search))) return false;
    if (filter === "流量異常") return spike(k);
    if (filter === "有拒絕請求") return k.rejected > 0;
    if (filter === "預算已用完") return !k.disabled && exhausted(k);
    return filter === "全部狀態" || state(k) === filter;
  });
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; name: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editBudget, setEditBudget] = useState("");

  const selected = keys.find((k) => k.id === editing);
  const refresh = () => startRefresh(() => router.refresh());

  useEffect(() => {
    if (!focusKey || busy) return;
    const timer = setInterval(() => {
      if (!document.hidden && !dialog.current?.open) startRefresh(() => router.refresh());
    }, 10_000);
    return () => clearInterval(timer);
  }, [focusKey, busy, router]);

  const inspect = (id: string) => {
    setInspecting(id);
    requestAnimationFrame(() => document.getElementById("key-inspection")?.scrollIntoView({ block: "center" }));
  };
  const open = (k?: InternalKeyView) => {
    setError(null);
    setEditing(k?.id ?? null);
    setEditBudget(k ? toUsdInput(k.budgetMicro) : "");
    setModalOpen(true);
    dialog.current?.showModal();
  };

  const run = async (fn: () => Promise<void>) => {
    setSaving(true);
    setFeedback("");
    setError(null);
    try {
      await fn();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const create = () => {
    void run(async () => {
      const j = await post("/api/admin/internal-keys", { name, budgetUsd: budget, note });
      setCreated({ id: j.id, name: j.name, key: j.key });
      dialog.current?.close();
      setQuery("");
      setFilter("全部狀態");
      setCopied(false);
      setName("");
      setBudget("");
      setNote("");
    });
  };
  const toggle = async (k: InternalKeyView) => {
    const resume = !!k.pausedAt;
    const label = resume ? "恢復" : "暫停";
    if (!(await confirm({
      title: resume ? "恢復使用原金鑰？" : "暫停這把金鑰？",
      body: (
        <span className="block [overflow-wrap:anywhere]">
          <strong>{k.name}</strong> · <code>{k.prefix}…</code>
          <span className="mt-2 block">
            {resume ? "持有原金鑰的服務都能再次使用它。若懷疑外洩，請刪除並換發新金鑰。" : "所有共用這把金鑰的服務都將無法送出新請求。已受理的請求可能繼續執行，之後可手動恢復。"}
            {resume && exhausted(k) && "本月預算已用完，恢復後仍受預算限制。"}
          </span>
        </span>
      ),
      confirmLabel: `確認${label}`,
    }))) return;
    await run(async () => {
      await post(`/api/admin/internal-keys/${k.id}`, { action: resume ? "resume" : "pause" });
      setFilter("全部狀態");
      setFeedback(`${k.name} · ${k.prefix}… 已${label}。`);
      inspect(k.id);
    });
  };
  const remove = async (k: InternalKeyView) => {
    dialog.current?.close();
    const confirmed = await confirm({
      title: "刪除內部服務金鑰？",
      body: (
        <span className="block [overflow-wrap:anywhere]">
          <strong>{k.name}</strong> · <code>{k.prefix}…</code>
          <span className="mt-2 block">
            {!k.disabled && "使用這把金鑰的服務將立即無法發送新請求。"}
            金鑰會從清單移除，無法復原。歷史用量、費用與知識經驗會保留。
            {k.knowledge > 0 && "如需下載知識經驗，請先取消並完成下載。"}
          </span>
        </span>
      ),
      confirmLabel: "確認刪除",
      danger: true,
    });
    if (!confirmed) return;
    await run(async () => {
      await post(`/api/admin/internal-keys/${k.id}`, { action: "delete" });
      setFeedback(`${k.name} · ${k.prefix}… 已刪除。`);
      if (inspecting === k.id) setInspecting(null);
      setEditing(null);
      if (created?.id === k.id) setCreated(null);
    });
  };
  const saveBudget = (k: InternalKeyView) => {
    void run(async () => {
      await post(`/api/admin/internal-keys/${k.id}`, { action: "set_budget", budgetUsd: editBudget });
      dialog.current?.close();
      setFeedback("已更新每月預算。");
    });
  };
  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
    } catch {
      setError("無法使用剪貼簿，請手動複製並保存金鑰。");
    }
  };

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-[28px]">內部服務金鑰</h1>
          <p className="mt-1 text-mut">由平臺負擔成本，不扣使用者額度。成功的呼叫會保存為知識經驗。</p>
        </div>
        <button className="btn w-full sm:w-auto" disabled={busy || !!created} onClick={() => open()}>＋ 建立金鑰</button>
      </header>
      <dl className="card grid grid-cols-2 gap-y-5 py-5 md:grid-cols-4">
        {metrics.map(([label, value, sub], i) => (
          <div key={label} className="border-line px-3 even:border-l sm:px-6 md:not-first:border-l">
            <dt className="text-mut">{label}</dt>
            <dd className={`my-1 text-2xl font-bold tabular-nums [overflow-wrap:anywhere] sm:text-3xl ${i === 0 ? "text-acc" : ""}`}>{value}</dd>
            <dd className="text-[13px] text-mut">{sub}</dd>
          </div>
        ))}
      </dl>
      {error && !modalOpen && <p role="alert" className="text-bad">{error}</p>}
      {feedback && <p role="status" className="rounded-lg bg-okb p-3 text-ok [overflow-wrap:anywhere]">{feedback}</p>}
      {created && (
        <div className="card border-line bg-okb p-4 [overflow-wrap:anywhere]" role="status">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="m-0 font-[650] text-ok">金鑰「{created.name}」已建立</p>
              <p className="m-0 mt-1 text-ink2">離開這個頁面後就無法再看到完整金鑰。請直接設定到該服務的環境變數。</p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={copy} className="btn">
                {copied ? "已複製" : "複製金鑰"}
              </button>
              <button type="button" onClick={() => setCreated(null)} className="btn btn-ghost">
                我已保存
              </button>
            </div>
          </div>
          <code className="mt-3.5 block break-all rounded-lg border border-line bg-field px-3.5 py-3 font-mono text-[13px]">{created.key}</code>
        </div>
      )}

      {focusKey && (
        <section id="key-inspection" className="card flex flex-col gap-3 border-acc p-4 [overflow-wrap:anywhere] sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[17px] font-semibold">{focusKey.name} · {focusKey.prefix}…　{state(focusKey)}</h2>
            <button className="btn btn-ghost" onClick={() => setInspecting(null)}>收合</button>
          </div>
          <p>
            近 5 分鐘 {num(focusKey.recent)} 次，其中拒絕 {num(focusKey.rejected)} 次。前 5 分鐘 {num(focusKey.previous)} 次。
            {focusKey.pausedAt && `自 ${focusKey.pausedAt} 暫停後拒絕 ${num(focusKey.pausedRejects)} 次。`}
          </p>
          {focusKey.lastReject && <p>最近一次拒絕的請求 ID　<code className="select-all break-all">{focusKey.lastReject}</code></p>}
          <p className="text-[13px] text-mut">每 10 秒更新。請從目標服務送出測試請求，比對回應的 x-request-id 與下方拒絕紀錄。共用金鑰可能影響多個服務。</p>
          <div className="flex flex-wrap gap-2">
            {!focusKey.disabled && <button className="btn" disabled={busy} onClick={() => void toggle(focusKey)}>{focusKey.pausedAt ? "恢復使用" : "暫停使用"}</button>}
            <button className="btn btn-danger" disabled={busy} onClick={() => void remove(focusKey)}>刪除金鑰…</button>
          </div>
        </section>
      )}

      <section className="card min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h2 className="text-[17px] font-semibold">服務金鑰　<span className="text-[13px] text-mut">{visible.length} / {keys.length} 把</span></h2>
            <p className="text-xs text-mut">更新於 {updatedAt}（台北時間）</p>
          </div>
          <div className="flex w-full max-w-full flex-wrap gap-2 sm:w-[490px]">
            <input type="search" aria-label="搜尋服務、備註或金鑰前綴" placeholder="搜尋服務、備註或金鑰前綴" value={query} onChange={(e) => setQuery(e.target.value)} className="input min-w-0 flex-[1_1_225px]" />
            <select className="input" aria-label="篩選狀態" value={filter} onChange={(e) => setFilter(e.target.value)}>
              {filters.map((f) => <option key={f}>{f}</option>)}
            </select>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={refresh}>{refreshing ? "更新中…" : "重新整理"}</button>
          </div>
        </div>
        <div aria-hidden="true" className={`${grid} hidden border-t border-line bg-bg py-3 text-[13px] text-mut lg:grid`}>
          {columns.map((c) => <span key={c} className="last:text-right">{c}</span>)}
        </div>
        {!visible.length && (
          <div className="flex flex-wrap items-center justify-center gap-2 border-t border-line p-5 text-mut">
            {keys.length ? "沒有符合條件的金鑰。" : "目前沒有金鑰。"}
            {!!keys.length && <button className="btn btn-ghost" onClick={() => { setQuery(""); setFilter("全部狀態"); }}>清除篩選</button>}
          </div>
        )}
        {visible.map((k) => {
          const pct = k.budgetMicro ? Math.min(100, 100 * Number(k.monthUsedMicro) / Number(k.budgetMicro)) : null;
          const held = BigInt(k.monthUsedMicro) - BigInt(k.monthCostMicro);
          return (
            <article key={k.id} className={`${grid} border-t border-line tabular-nums [overflow-wrap:anywhere]`}>
              <div className="col-span-2 lg:col-span-1">
                <h3 className="font-semibold">{k.name}</h3>
                <code className="text-[13px] text-mut">{k.prefix}…</code>
                {k.note && <p className="text-xs text-mut">{k.note}</p>}
                <p className="text-xs text-mut">{k.lastUsedAt ? `最後使用 ${k.lastUsedAt}` : "尚未使用"}</p>
              </div>
              <div>
                <Chip kind={k.disabled ? "mute" : k.pausedAt ? "acc" : exhausted(k) ? "warn" : "ok"}>{state(k)}</Chip>
                {k.pausedAt && <p className="mt-1 text-xs text-mut">{k.pausedAt} 起</p>}
                {k.pausedAt && exhausted(k) && <p className="text-xs text-warn">預算已用完</p>}
              </div>
              <div>
                <p className="text-xs text-mut lg:hidden">預算用量 / 每月上限</p>
                {usd(k.monthUsedMicro)} / {k.budgetMicro === null ? "不限" : usd(k.budgetMicro)}
                {pct !== null && (
                  <div className="my-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={`${k.name} 本月預算用量`} aria-valuenow={Math.round(pct)}>
                    <div className={`h-full ${pct >= 100 ? "bg-bad" : pct >= 80 ? "bg-warn" : "bg-bar"}`} style={{ width: `${pct}%` }} />
                  </div>
                )}
                {held > 0n && <p className="text-xs text-mut">含預扣 {usd(held.toString())}</p>}
              </div>
              <div><p className="text-xs text-mut lg:hidden">本月成本</p>{usd(k.monthCostMicro)}</div>
              <div><p className="text-xs text-mut lg:hidden">本月請求</p>{num(k.monthRequests)}</div>
              <div>
                <p className="text-xs text-mut lg:hidden">近 5 分鐘</p>
                <button type="button" className="cursor-pointer text-left text-acc underline-offset-2 hover:underline" title="查看流量與拒絕紀錄" onClick={() => inspect(k.id)}>
                  {spike(k) ? <Chip kind="warn">{num(k.recent)} 次 · {k.previous ? `↑${(k.recent / k.previous).toFixed(1)} 倍` : "新增"}</Chip> : `${num(k.recent)} 次`}
                </button>
                <p className="text-xs text-mut">拒絕 {num(k.rejected)} 次</p>
                {k.pausedAt && <p className="text-xs text-mut">暫停後 {num(k.pausedRejects)} 次</p>}
              </div>
              <div className="col-span-2 flex flex-wrap gap-2 lg:col-span-1 lg:justify-end">
                {!k.disabled && <button className={`btn btn-sm flex-1 lg:flex-none ${k.pausedAt ? "" : "btn-ghost text-warn"}`} disabled={busy} onClick={() => void toggle(k)}>{k.pausedAt ? "恢復" : "暫停"}</button>}
                <button className="btn btn-sm btn-ghost flex-1 lg:flex-none" disabled={busy} onClick={() => open(k)}>{k.disabled ? "詳情" : "管理"}</button>
              </div>
            </article>
          );
        })}
        <div className="border-t border-line p-4 text-[13px] text-mut">
          <p>近 5 分鐘流量含已受理的推論及入帳前遭閘道拒絕的請求（4xx）。至少 10 次且達前 5 分鐘的 3 倍時提示，前期為零標示「新增」。點選次數可排查。</p>
          <p>預算含進行中的預扣。用完後受限的請求回傳 403，次月重算。手動暫停需自行恢復。</p>
        </div>
      </section>

      <dialog ref={dialog} aria-labelledby="key-title" onCancel={(e) => { if (saving) e.preventDefault(); }} onClose={() => { setEditing(null); setModalOpen(false); }}
        className="m-auto w-[min(460px,calc(100vw-32px))] rounded-xl border border-line bg-card p-5 text-ink shadow-2xl backdrop:bg-black/55">
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          if (!editing) create();
          else if (selected && !selected.disabled) saveBudget(selected);
        }}>
          <h2 id="key-title" className="text-lg font-bold">{editing ? selected?.disabled ? "金鑰詳情" : "管理金鑰" : "建立內部金鑰"}</h2>
          {selected && (
            <div className="rounded-lg bg-accb p-3 [overflow-wrap:anywhere]">
              <strong>{selected.name}</strong> · <code>{selected.prefix}…</code>
              <p>{state(selected)} · 建立於 {selected.createdAt}</p>
              {selected.knowledge > 0 && <a href={`/api/admin/knowledge/export?key=${selected.id}`}>下載知識經驗（{num(selected.knowledge)} 筆）</a>}
            </div>
          )}
          {!editing && <label>服務名稱（必填）<input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 Unimatrix 文件摘要" className="input mt-1 w-full" /></label>}
          {!selected?.disabled && (
            <label>每月預算（USD，選填）
              <input value={editing ? editBudget : budget} onChange={(e) => (editing ? setEditBudget : setBudget)(e.target.value)} inputMode="decimal" placeholder="留空表示不限" className="input mt-1 w-full" />
              <span className="text-xs text-mut">含進行中的預扣，台北時間每月 1 日重算。</span>
            </label>
          )}
          {!editing && (
            <>
              <label>負責人或備註（選填）<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="例如知識庫團隊" className="input mt-1 w-full" /></label>
              <p className="text-mut">成功的呼叫會保存為知識經驗。完整金鑰只會顯示一次。</p>
            </>
          )}
          {modalOpen && error && <p role="alert" className="text-bad">{error}</p>}
          {selected && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove(selected)}>刪除金鑰…</button>
              <button type="button" className="btn btn-ghost" onClick={() => { dialog.current?.close(); inspect(selected.id); }}>查看流量</button>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
            <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => dialog.current?.close()}>{selected?.disabled ? "關閉" : "取消"}</button>
            {!selected?.disabled && <button type="submit" className="btn" disabled={busy || (editing ? !selected : !name.trim())}>{editing ? "儲存預算" : "建立金鑰"}</button>}
          </div>
        </form>
      </dialog>
    </>
  );
}
