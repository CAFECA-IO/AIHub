"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useConfirm } from "./ConfirmDialog";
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
  models: { id: string; context: number | null; vision: boolean }[];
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

export function LocutusPanel({ nodes, providerEnabled, canSync, hubName }: { nodes: LocutusNodeView[]; providerEnabled: boolean; canSync: boolean; hubName: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await fn() });
      router.refresh();
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  /** Info: (20261219 - Luphia) 開關先顯示新狀態，失敗時還原 */
  const flip = async (id: string, next: boolean, send: () => Promise<string>) => {
    if (busy) return;
    setOptimistic((o) => ({ ...o, [id]: next }));
    await run(async () => {
      try {
        return await send();
      } catch (e) {
        setOptimistic((o) => {
          const { [id]: _, ...rest } = o;
          return rest;
        });
        throw e;
      }
    });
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
    await flip(n.address, next, async () => {
      await post(`/api/admin/locutus/nodes/${n.address}`, { action: next ? "enable" : "disable" });
      return next ? `「${n.name}」已啟用，等它重新連線。` : `「${n.name}」已停用。`;
    });
  };
  const toggleProvider = async (next: boolean) => {
    if (!next && !(await confirm({ title: "停用 Locutus 供應商？", body: "所有 locutus/ 開頭的模型會立刻無法呼叫。節點的連線不受影響。", confirmLabel: "停用", danger: true }))) return;
    await flip("provider", next, async () => {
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

  const providerOn = optimistic.provider ?? providerEnabled;

  return (
    <div className="flex flex-col gap-[18px]">
      <section className="card flex flex-wrap items-center justify-between gap-3 p-5" aria-label="供應商與模型同步">
        <div className="min-w-0 flex-[1_1_320px]">
          <h2 className="m-0 text-[16px] font-[650]">供應商與模型</h2>
          <p className="m-0 mt-1 text-[13px] text-mut">
            啟用供應商後，已開放的 <span className="font-mono">locutus/…</span> 模型才能被內部服務金鑰呼叫。模型的開放、上下文長度與輸出上限在
            <Link href="/admin/providers">供應商與模型</Link>調整。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !canSync} onClick={sync} title={canSync ? undefined : "要有節點連線才能同步"}>
            同步模型
          </button>
          <Switch checked={providerOn} label="啟用供應商" ariaLabel="啟用 Locutus 供應商" onChange={(next) => void toggleProvider(next)} />
        </div>
      </section>

      {message && (
        <p role={message.ok ? "status" : "alert"} className={`m-0 ${message.ok ? "text-ok" : "text-bad"}`}>
          {message.text}
        </p>
      )}

      <section aria-label="節點" className="flex flex-col gap-3">
        {nodes.length === 0 && <p className="card m-0 p-4 text-mut">還沒有登錄任何節點。啟動節點後，把它在紀錄裡印出的地址登錄在下方。</p>}
        {nodes.map((n) => {
          const on = optimistic[n.address] ?? n.enabled;
          const chip = !on ? <span className="chip chip-mute">已停用</span> : n.online === null ? <span className="chip chip-mute">狀態不明</span> : n.online ? <span className="chip chip-ok">連線中</span> : <span className="chip chip-warn">離線</span>;
          return (
            <article key={n.address} className="card flex flex-col gap-3 p-5" aria-label={n.name}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="m-0 flex flex-wrap items-center gap-2 text-[16px] font-[650]">
                    {n.name} {chip}
                    {n.invalidReceipts > 0 && <span className="chip chip-bad">無效收據 {n.invalidReceipts}</span>}
                  </h3>
                  <p className="m-0 mt-1 break-all font-mono text-xs text-mut">{n.address}</p>
                </div>
                <Switch checked={on} label="啟用" ariaLabel={`啟用節點 ${n.name}`} onChange={(next) => void toggleNode(n, next)} />
              </div>
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-[auto_1fr_auto_1fr]">
                <dt className="text-mut">執行中／槽位</dt>
                <dd className="m-0 tabular-nums">{n.online ? `${Math.min(n.inFlight ?? 0, n.slots ?? 0)} ／ ${n.slots} · 排隊 ${Math.max(0, (n.inFlight ?? 0) - (n.slots ?? 0))}` : "—"}</dd>
                <dt className="text-mut">程式版本</dt>
                <dd className="m-0 [overflow-wrap:anywhere]">{n.agent ?? "—"}</dd>
                <dt className="text-mut">{n.online ? "本次連線起" : "最後連線"}</dt>
                <dd className="m-0 tabular-nums">{(n.online ? n.linkedSince : n.lastSeenAt) ?? "從未連線"}</dd>
                <dt className="text-mut">收據</dt>
                <dd className="m-0 tabular-nums">{n.receipts.toLocaleString("en-US")} 筆</dd>
              </dl>
              {n.online && (
                <ul className="m-0 flex list-none flex-col p-0">
                  {n.models.length === 0 && <li className="border-t border-line py-2 text-sm text-mut">目前沒有可接單的模型。請確認供應商、模型同步與啟用狀態、OpenAI 格式及佇列容量。</li>}
                  {n.models.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line py-2 text-[13px]">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="chip chip-ok">可接單</span>
                        <code className="break-all">{m.id}</code>
                      </span>
                      <span className="text-mut">上下文 {tokens(m.context)} · Chat Completions{m.vision ? " · 可看圖" : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          );
        })}
      </section>

      <form onSubmit={register} className="card flex flex-wrap items-end gap-3 p-5" aria-label="登錄節點">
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
        <p className="m-0 basis-full text-xs text-mut">
          地址是節點金鑰導出的，啟動時印在節點的紀錄裡。已登錄的地址再登錄一次會更新名稱。節點的 <span className="font-mono">[platform] hub</span> 要設成 <span className="font-mono">{hubName}</span>，否則它不會簽署連線。
        </p>
      </form>
    </div>
  );
}
