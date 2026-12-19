"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { useConfirm } from "./ConfirmDialog";
import { short } from "./admin";
import { num } from "./ui";
import { Switch } from "./Switch";

export interface LocutusNodeView {
  address: string;
  name: string;
  enabled: boolean;
  /** Info: (20261219 - Luphia) 目前連在集線器上；讀不到閘道時為 null */
  online: boolean | null;
  agent: string | null;
  slots: number | null;
  inFlight: number | null;
  lastSeenAt: string | null;
  linkedSince: string | null;
  receipts: number;
  invalidReceipts: number;
}

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

const tokens = (n: number | null) => (n === null ? "未宣告" : n >= 1_000_000 ? `${Math.round(n / 104857.6) / 10}M` : `${Math.round(n / 1024)}K`);

interface PanelProps {
  nodes: LocutusNodeView[];
  providerEnabled: boolean | null;
  hubOk: boolean;
  hubName: string;
  updatedAt: string;
  models: { id: string; context: number | null }[];
  emptyReason: string;
}

function CopyModel({ id }: { id: string }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(""), 2200);
    return () => clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setResult("已複製");
    } catch {
      setResult("請手動複製");
    }
  }
  return <button type="button" className="btn btn-ghost col-span-2 text-acc lg:col-span-1" onClick={copy} aria-live="polite" title={id}>{result || "複製模型 ID"}</button>;
}

export function LocutusPanel({ nodes, providerEnabled, hubName, hubOk, updatedAt, models, emptyReason }: PanelProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = saving || refreshing;
  const refresh = () => startRefresh(() => router.refresh());
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);


  const run = async (fn: () => Promise<string>) => {
    setSaving(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await fn() });
      refresh();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };
  const register = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post("/api/admin/locutus/nodes", { address, name });
      setAddress("");
      setName("");
      return "節點已登錄。它下一次連線時（最慢約 60 秒）就會通過驗證。";
    });
  };
  const toggleNode = async (n: LocutusNodeView, next: boolean) => {
    if (!next && !(await confirm({ title: `停用節點「${n.name}」？`, body: "它會立刻被切斷，進行中的請求會失敗；之後連線會被拒絕，直到重新啟用。", confirmLabel: "停用", danger: true }))) return;
    await run(async () => {
      await post(`/api/admin/locutus/nodes/${n.address}`, { action: next ? "enable" : "disable" });
      return next ? `「${n.name}」已啟用，等它重新連線。` : `「${n.name}」已停用。`;
    });
  };
  const toggleProvider = async (next: boolean) => {
    if (!next && !(await confirm({ title: "停用 Locutus 供應商？", body: "所有 locutus/ 開頭的模型會立刻無法呼叫。節點的連線不受影響。", confirmLabel: "停用", danger: true }))) return;
    await run(async () => {
      await post("/api/admin/providers/locutus", { action: next ? "enable" : "disable" });
      return next ? "Locutus 供應商已啟用。" : "Locutus 供應商已停用。";
    });
  };
  const sync = () =>
    void run(async () => {
      const j = await post("/api/admin/locutus/sync", {});
      const parts = [j.created.length ? `新增 ${j.created.join("、")}（未開放）` : "沒有新的模型", j.existing.length ? `${j.existing.length} 個已存在` : null, j.skipped.length ? `略過代號不合格式的 ${j.skipped.join("、")}` : null];
      return `${parts.filter(Boolean).join("；")}。`;
    });

  const linked = nodes.filter((n) => n.online);
  const slots = linked.reduce((sum, n) => sum + (n.slots ?? 0), 0);
  const running = linked.reduce((sum, n) => sum + Math.min(n.inFlight ?? 0, n.slots ?? 0), 0);
  const queued = linked.reduce((sum, n) => sum + (n.inFlight ?? 0), 0) - running;
  const invalid = nodes.reduce((sum, n) => sum + n.invalidReceipts, 0);
  const receipts = nodes.reduce((sum, n) => sum + n.receipts, 0);
  const metrics = [
    ["內部可用模型", hubOk ? num(models.length) : "—", "依模型 ID 去重"],
    ["連線節點", hubOk ? `${num(linked.length)} / ${num(nodes.length)}` : "—", "連線數 / 登錄數"],
    ["執行中 / 槽位", hubOk ? `${num(running)} / ${num(slots)}` : "—", hubOk ? `排隊 ${num(queued)} / ${num(linked.length * 3)}` : "排隊 —"],
    ["無效收據", num(invalid), `累計收到 ${num(receipts)} 筆`],
  ];

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-[28px]">Locutus 節點</h1>
          <p className="mt-1 text-mut">僅供內部服務金鑰使用 · 記錄用量，費用為 0</p>
        </div>
        <Switch checked={!!providerEnabled} disabled={busy || providerEnabled === null} label={providerEnabled === null ? "找不到供應商" : providerEnabled ? "供應商已啟用" : "供應商已停用"} ariaLabel="啟用 Locutus 供應商" onChange={(next) => void toggleProvider(next)} />
      </header>
      {message && <p role={message.ok ? "status" : "alert"} className={`[overflow-wrap:anywhere] ${message.ok ? "text-ok" : "text-bad"}`}>{message.text}</p>}

      <dl className="card grid grid-cols-2 gap-y-5 py-5 md:grid-cols-4">
        {metrics.map(([label, value, sub], i) => (
          <div key={label} className="border-line px-3 even:border-l sm:px-6 md:not-first:border-l">
            <dt className="text-mut">{label}</dt>
            <dd className={`my-1 text-2xl font-bold tabular-nums sm:text-3xl ${i === 0 ? "text-acc" : ""}`}>{value}</dd>
            <dd className="text-[13px] text-mut">{sub}</dd>
          </div>
        ))}
      </dl>

      <section className="card grid min-w-0 gap-3 p-4 sm:px-6 sm:py-5" aria-label="可用模型">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[17px] font-semibold">可用模型</h2>
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-mut">
            <code>GET /v1/models</code>
            <span>· 更新於 {updatedAt}</span>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={refresh}>{refreshing ? "更新中…" : "重新整理"}</button>
          </div>
        </div>
        {!models.length && <p role={hubOk ? "status" : "alert"} className="rounded-lg bg-warnb p-4 text-warn">{emptyReason}</p>}
        {models.map((m) => (
          <div key={m.id} className="grid grid-cols-2 items-center gap-4 rounded-xl border border-line bg-accb/50 p-4 lg:grid-cols-[2fr_1fr_1fr_auto]">
            <div className="col-span-2 min-w-0 lg:col-span-1">
              <p className="text-[13px] text-mut">模型 ID</p>
              <code className="select-all break-all text-[15px] font-semibold">{m.id}</code>
            </div>
            <div><p className="text-[13px] text-mut">上下文長度</p><strong>{tokens(m.context)}{m.context !== null && " tokens"}</strong></div>
            <div><p className="text-[13px] text-mut">接單狀態</p><span className="chip chip-ok">● 可接單</span></div>
            <CopyModel id={m.id} />
          </div>
        ))}
        <p className="text-[13px] text-mut">使用 Chat Completions 呼叫。模型清單不會保留槽位。</p>
      </section>

      <section className="card min-w-0 p-4 sm:px-6 sm:py-5" aria-label="節點狀態">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[17px] font-semibold">節點狀態</h2>
          <span className="text-[13px] text-mut">登錄地址與連線資訊</span>
        </div>
        {!nodes.length && <p className="mt-4 text-mut">還沒有登錄任何節點。</p>}
        {nodes.map((n) => {
          const active = Math.min(n.inFlight ?? 0, n.slots ?? 0);
          return (
            <article key={n.address} className="mt-4 grid grid-cols-2 items-center gap-4 border-t border-line pt-4 [overflow-wrap:anywhere] lg:grid-cols-[2fr_1.4fr_1fr_1.2fr_1fr_auto]">
              <div className="col-span-2 lg:col-span-1">
                <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                  {n.name}
                  {!n.enabled ? <span className="chip chip-mute">已停用</span> : n.online === null ? <span className="chip chip-mute">狀態不明</span> : n.online ? <span className="chip chip-ok">● 連線中</span> : <span className="chip chip-warn">離線</span>}
                </h3>
                <details className="mt-1 font-mono text-xs text-mut">
                  <summary className="cursor-pointer">{short(n.address)}</summary>
                  <code className="select-all">{n.address}</code>
                </details>
              </div>
              <div>
                <p className="text-[13px] text-mut">執行槽位</p>
                {n.online && n.slots ? (
                  <>
                    <p>{active} / {n.slots} · 排隊 {(n.inFlight ?? 0) - active}</p>
                    <div className="mt-1 h-1.5 max-w-32 overflow-hidden rounded bg-line" aria-hidden="true"><div className="h-full bg-acc" style={{ width: `${100 * active / n.slots}%` }} /></div>
                  </>
                ) : "—"}
              </div>
              <div><p className="text-[13px] text-mut">節點版本</p>{n.agent ?? "—"}</div>
              <div><p className="text-[13px] text-mut">{n.online ? "本次連線起" : "最後連線"}</p>{(n.online ? n.linkedSince : n.lastSeenAt) ?? "從未連線"}</div>
              <div><p className="text-[13px] text-mut">收據</p>{num(n.receipts)} 筆 {n.invalidReceipts > 0 && <span className="chip chip-bad">無效 {num(n.invalidReceipts)}</span>}</div>
              <div className="col-span-2 lg:col-span-1">
                <Switch checked={n.enabled} disabled={busy} label="啟用" ariaLabel={`啟用節點 ${n.name}`} onChange={(next) => void toggleNode(n, next)} />
              </div>
            </article>
          );
        })}
      </section>

      <details className="card min-w-0 px-4 sm:px-6">
        <summary className="cursor-pointer py-4 font-semibold text-mut">管理節點與同步模型</summary>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-[1_1_320px] text-mut">
            請求會送到節點，請只登錄自營節點。同步只會新增目錄項目，請到<Link href="/admin/providers?provider=locutus">供應商與模型</Link>啟用及設定輸出上限。
          </p>
          <button type="button" className="btn btn-ghost" disabled={busy || !linked.length || providerEnabled === null} onClick={sync}>同步模型</button>
        </div>
        <form onSubmit={register} className="mb-5 border-t border-line pt-4 flex flex-wrap items-end gap-3" aria-label="登錄節點">
          <div className="flex min-w-0 flex-[2_1_360px] flex-col gap-1.5">
            <label htmlFor="node-address" className="label">
              節點地址
            </label>
            <input id="node-address" value={address} onChange={(e) => setAddress(e.target.value)} required pattern="\s*0x[0-9a-fA-F]{40}\s*" placeholder="0x…" autoComplete="off" spellCheck={false} className="input w-full font-mono" />
          </div>
          <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
            <label htmlFor="node-name" className="label">
              名稱
            </label>
            <input id="node-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="例如 cafeca-aihub-001" className="input w-full" />
          </div>
          <button type="submit" className="btn" disabled={busy}>
            登錄節點
          </button>
          <p className="m-0 basis-full [overflow-wrap:anywhere] text-xs text-mut">
            地址是節點金鑰導出的，啟動時印在節點的紀錄裡。已登錄的地址再登錄一次會更新名稱。節點的 <span className="font-mono">[platform] hub</span> 要設成 <span className="font-mono">{hubName}</span>，否則它不會簽署連線。
          </p>
        </form>
      </details>
    </>
  );
}
