"use client";

import type { LocutusQueue } from "@aihub/providers";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { useConfirm } from "./ConfirmDialog";
import { short } from "./admin";
import { num } from "./ui";

export function NodeVersion({ agent }: { agent?: string | null }) {
  const build = agent?.match(/^(locutusd\/[\w.+-]+) ([\w.-]{1,36})@([a-f0-9]{40})$/i);
  if (!build) return <span className="break-all">{agent || "未回報"}</span>;
  const [, daemon, tag, revision] = build;
  return (
    <span className="break-words">
      {daemon} · 映像 <code>{tag}</code> ·{" "}
      <a className="text-acc underline" href={`https://github.com/CAFECA-IO/Borg/commit/${revision}`} title={revision} target="_blank" rel="noreferrer">
        {revision!.slice(0, 12)}
      </a>
    </span>
  );
}

export interface LocutusNodeView {
  address: string;
  models: { id: string; status: string; test: boolean; engine: string; engineVersion?: string; starting?: boolean; load: string; mismatch: boolean }[];
  reported: string;
  name: string;
  enabled: boolean;
  /** Info: (20261219 - Luphia) 目前連在集線器上；讀不到閘道時為 null */
  online: boolean | null;
  agent: string | null;
  queue?: LocutusQueue;
  tokenizer?: boolean;
  capacity: { active: number; slots: number; queued: number; limit: number } | null;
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

export function LiveRefresh({ updatedAt }: { updatedAt: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    const tick = () => {
      if (!pending && !document.hidden) start(() => router.refresh());
    };
    const timer = setInterval(tick, 8000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [pending, router]);
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-mut">
      每 8 秒更新 · {updatedAt}
      <button className="btn btn-ghost btn-sm" disabled={pending} onClick={() => start(() => router.refresh())}>
        {pending ? "更新中…" : "重新整理"}
      </button>
    </span>
  );
}

interface PanelProps {
  nodes: LocutusNodeView[];
  providerEnabled: boolean | null;
  hubName: string;
  updatedAt: string;
  summary: React.ReactNode;
  performance: React.ReactNode;
}

export function CopyModel({ id }: { id: string }) {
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
  return (
    <button type="button" className="btn btn-ghost btn-sm text-acc" onClick={copy} aria-live="polite" title={id}>
      {result || "複製模型 ID"}
    </button>
  );
}

export function LocutusPanel({ nodes, providerEnabled, hubName, updatedAt, summary, performance }: PanelProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = saving || refreshing;
  const [registering, setRegistering] = useState(false);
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
      const exists = nodes.find((n) => n.address === address.trim().toLowerCase());
      await post("/api/admin/locutus/nodes", { address, name });
      setRegistering(false);
      setAddress("");
      setName("");
      if (exists) return "已更新節點名稱，授權狀態維持不變。";
      return "節點已登錄。它下一次連線時（最慢約 60 秒）就會通過驗證。";
    });
  };
  const toggleNode = async (n: LocutusNodeView, next: boolean) => {
    if (next && !(await confirm({ title: `恢復「${n.name}」授權？`, body: "節點重新連線後，就緒模型將自動加入派送。", confirmLabel: "恢復授權" }))) return;
    if (
      !next &&
      !(await confirm({ title: `停用節點「${n.name}」？`, body: "它會立刻被切斷，進行中的請求會失敗；之後連線會被拒絕，直到重新啟用。", confirmLabel: "停用", danger: true }))
    )
      return;
    await run(async () => {
      await post(`/api/admin/locutus/nodes/${n.address}`, { action: next ? "enable" : "disable" });
      return next ? `「${n.name}」已啟用，等它重新連線。` : `「${n.name}」已停用。`;
    });
  };
  const toggleProvider = async (next: boolean) => {
    if (
      !(await confirm({
        title: next ? "恢復全域派送？" : "暫停全域派送？",
        body: next ? "已授權節點的就緒模型將自動供內部金鑰使用。" : "停止接受新請求。已派送的工作可繼續完成，仍在排隊的工作若出隊時暫停尚未解除，將不再派送。",
        confirmLabel: next ? "恢復" : "暫停",
        danger: !next,
      }))
    )
      return;
    await run(async () => {
      await post("/api/admin/providers/locutus", { action: next ? "enable" : "disable" });
      return next ? "已恢復派送。" : "已暫停派送。";
    });
  };
  const invalid = nodes.reduce((sum, n) => sum + n.invalidReceipts, 0);
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold md:text-[22px]">Locutus 節點</h1>
          <p className="mt-1 text-sm text-mut">僅限內部服務 · {providerEnabled === null ? "找不到供應商" : providerEnabled ? "派送已開啟" : "全域暫停中"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-ghost" disabled={busy || providerEnabled === null} onClick={() => void toggleProvider(!providerEnabled)}>
            {providerEnabled ? "暫停派送" : "恢復派送"}
          </button>
          <button className="btn" aria-expanded={registering} onClick={() => setRegistering(!registering)}>
            {registering ? "取消登錄" : "＋ 登錄節點"}
          </button>
        </div>
      </header>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-ok" : "text-bad"}>
          {message.text}
        </p>
      )}
      {registering && (
        <section className="card min-w-0 p-4">
          <h2 className="mb-3 font-semibold">登錄自營節點</h2>
          <form onSubmit={register} className="mb-5 border-t border-line pt-4 flex flex-wrap items-end gap-3" aria-label="登錄節點">
            <div className="flex min-w-0 flex-[2_1_360px] flex-col gap-1.5">
              <label htmlFor="node-address" className="label">
                節點地址
              </label>
              <input
                id="node-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                required
                pattern="\s*0x[0-9a-fA-F]{40}\s*"
                placeholder="0x…"
                autoComplete="off"
                spellCheck={false}
                className="input w-full font-mono"
              />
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
              請求內容會送到節點，請只登錄自營節點。地址是節點金鑰導出的，啟動時印在節點的紀錄裡。已登錄的地址再登錄一次會更新名稱。節點的{" "}
              <span className="font-mono">[platform] hub</span> 要設成 <span className="font-mono">{hubName}</span>，否則它不會簽署連線。
            </p>
          </form>
        </section>
      )}
      {summary}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <LiveRefresh updatedAt={updatedAt} />
        <Link href="/admin/providers?provider=locutus">查看模型與能力 →</Link>
      </div>
      {performance}
      <h2 className="font-semibold">
        節點狀態 <span className="text-sm text-mut">· 累計無效收據 {num(invalid)} 筆</span>
      </h2>
      {nodes.map((n) => {
        const { active, slots, queued, limit } = n.capacity ?? { active: 0, slots: 0, queued: 0, limit: 0 };
        const starting = n.models.length > 0 && n.models.every((m) => m.starting);
        const status = !n.enabled ? "已停用" : n.online === null ? "連線不明" : n.online ? (starting ? "已連線 · 啟動中" : "已連線") : n.lastSeenAt ? "離線" : "等待連線";
        return (
          <article key={n.address} className="card grid min-w-0 gap-3 p-4 [overflow-wrap:anywhere] sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                {n.name}
                <span className={`chip ${n.online && !starting ? "chip-ok" : !n.enabled ? "chip-mute" : "chip-warn"}`}>{status}</span>
              </h3>
              <button type="button" className={`btn btn-sm btn-ghost ${n.enabled ? "text-bad" : ""}`} disabled={busy} onClick={() => void toggleNode(n, !n.enabled)}>
                {n.enabled ? "停用節點" : "恢復授權"}
              </button>
            </div>
            <div className="flex flex-wrap justify-between gap-2 text-xs text-mut">
              <details>
                <summary className="cursor-pointer font-mono">{short(n.address)}</summary>
                <code className="select-all">{n.address}</code>
              </details>
              <span>
                <NodeVersion agent={n.agent} /> · {n.online ? "連線起 " : "最後連線 "}
                {(n.online ? n.linkedSince : n.lastSeenAt) ?? "—"}
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-3 border-y border-line py-3 md:grid-cols-4">
              {[
                ["執行 / 槽位", n.capacity ? active + " / " + slots : "—"],
                ["排隊 / 上限", n.capacity ? queued + " / " + limit : "—"],
                ["宣告模型", n.online ? n.models.length : "—"],
                ["有效收據", num(n.receipts - n.invalidReceipts) + " 筆"],
              ].map(([k, v], i) => (
                <div key={k}>
                  <dt className="text-xs text-mut">{k}</dt>
                  <dd className="mt-1 font-semibold">{v}</dd>
                  {i < 2 && n.online && (
                    <div className="mt-2 h-1.5 max-w-32 overflow-hidden rounded bg-line" aria-hidden>
                      <div className="h-full bg-acc" style={{ width: Math.min(100, 100 * (i ? queued / (limit || 1) : active / (slots || 1))) + "%" }} />
                    </div>
                  )}
                </div>
              ))}
            </dl>
            {n.queue && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-mut">
                <span>{n.tokenizer ? "Strata 模型分詞" : "舊版輸入估算"}</span>
                <span>即時 · 執行 {n.queue.interactive.running} ／ 等待 {n.queue.interactive.waiting}</span>
                <span>批次 · 執行 {n.queue.batch.running} ／ 等待 {n.queue.batch.waiting}</span>
              </div>
            )}
            {n.invalidReceipts > 0 && <p className="text-sm text-bad">無效收據 {num(n.invalidReceipts)} 筆</p>}
            {n.online && (
              <div className="grid gap-2 text-sm">
                <span className="text-xs text-mut">模型回報 · {n.reported}</span>
                {!n.models.length && <span className="text-mut">目前未宣告模型 · 不派送</span>}
                {n.models.map((m) => {
                  const dispatch = !providerEnabled ? "全域暫停" : m.status === m.load ? "不派送" : m.status;
                  return (
                    <section key={m.id} className="grid gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <code className="break-all">{m.id}</code>
                        {!m.test && (
                          <Link className="inline-flex min-h-11 items-center" href={"/admin/providers?provider=locutus#" + m.id}>
                            模型規格 →
                          </Link>
                        )}
                      </div>
                      <dl className="grid gap-2 rounded-lg bg-accb/50 p-3 sm:grid-cols-3">
                        {[
                          ["引擎健康", m.engineVersion ? m.engine + " · v" + m.engineVersion : m.engine],
                          ["模型載入", m.load],
                          ["派送狀態", dispatch],
                        ].map(([key, v]) => (
                          <div key={key} className="flex flex-wrap justify-between gap-2 sm:block">
                            <dt className="text-mut">{key}</dt>
                            <dd className="font-semibold">{v}</dd>
                          </div>
                        ))}
                      </dl>
                      {m.mismatch && <p className="text-warn">請比對節點日誌的 expected 與 actual。確認後端模型代號後再派送。</p>}
                    </section>
                  );
                })}
              </div>
            )}
          </article>
        );
      })}
    </>
  );
}
