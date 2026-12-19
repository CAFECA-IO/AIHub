"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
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
  /** Info: (20261219 - Luphia) 已保存的知識經驗筆數 */
  knowledge: number;
}

const usd = (micro: string) => `$${(Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const toUsdInput = (micro: string | null) => (micro === null ? "" : String(Number(micro) / 1_000_000));

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

export function InternalKeysPanel({ keys }: { keys: InternalKeyView[] }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editBudget, setEditBudget] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const j = await post("/api/admin/internal-keys", { name, budgetUsd: budget, note });
      setCreated({ name: j.name, key: j.key });
      setCopied(false);
      setName("");
      setBudget("");
      setNote("");
    });
  };
  const disable = async (k: InternalKeyView) => {
    if (!(await confirm({ title: `停用內部金鑰「${k.name}」？`, body: "使用它的服務會立刻無法呼叫 API，而且無法恢復。", confirmLabel: "停用", danger: true }))) return;
    void run(() => post(`/api/admin/internal-keys/${k.id}`, { action: "disable" }));
  };
  const saveBudget = (e: FormEvent, k: InternalKeyView) => {
    e.preventDefault();
    void run(async () => {
      await post(`/api/admin/internal-keys/${k.id}`, { action: "set_budget", budgetUsd: editBudget });
      setEditing(null);
    });
  };
  const copy = async () => {
    if (!created) return;
    await navigator.clipboard.writeText(created.key);
    setCopied(true);
  };

  return (
    <>
      {created && (
        <div className="card border-line bg-okb p-4" role="status">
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

      <section className="flex flex-col gap-2.5">
        <h2 className="m-0 text-[15px] font-[650]">建立內部金鑰</h2>
        <form onSubmit={create} className="card flex flex-wrap items-end gap-3.5 p-4">
          <Field id="ik-name" label="服務名稱">
            <input id="ik-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="例如：Unimatrix 文件摘要" className="input w-full" />
          </Field>
          <Field id="ik-budget" label="每月預算（USD，選填）">
            <input id="ik-budget" value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="decimal" placeholder="不填表示不限" className="input w-full" />
          </Field>
          <Field id="ik-note" label="負責人或備註（選填）">
            <input id="ik-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="例如：知識庫團隊" className="input w-full" />
          </Field>
          <button type="submit" disabled={busy || !name.trim()} className="btn">
            建立金鑰
          </button>
        </form>
        {error && (
          <p role="alert" className="m-0 text-bad">
            {error}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <h2 className="m-0 text-[15px] font-[650]">內部金鑰</h2>
        <div className="card">
          {keys.length === 0 ? (
            <p className="m-0 p-4 text-mut">還沒有內部金鑰。</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {keys.map((k, i) => {
                const pct = k.budgetMicro ? Math.min(100, (Number(k.monthUsedMicro) / Number(k.budgetMicro)) * 100) : null;
                return (
                  <li key={k.id} className={`flex flex-col gap-2.5 px-4 py-3.5 ${i ? "border-t border-line" : ""}`}>
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                      <div className="min-w-0 flex-[1_1_220px]">
                        <p className="m-0 flex flex-wrap items-center gap-2 font-[650]">
                          {k.name}
                          {k.disabled ? <span className="chip chip-mute">已停用</span> : pct !== null && pct >= 100 ? <span className="chip chip-bad">本月預算用完</span> : <span className="chip chip-ok">啟用中</span>}
                        </p>
                        <p className="m-0 font-mono text-[13px] text-mut">{k.prefix}…</p>
                        {k.note && <p className="m-0 text-xs text-mut">{k.note}</p>}
                        {k.knowledge > 0 && (
                          <a href={`/api/admin/knowledge/export?key=${k.id}`} className="text-xs">
                            下載知識經驗（{k.knowledge.toLocaleString("en-US")} 筆）
                          </a>
                        )}
                      </div>
                      <dl className="m-0 grid flex-[2_1_360px] grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
                        <Stat label="每月預算" value={k.budgetMicro === null ? "不限" : usd(k.budgetMicro)} />
                        <Stat label="本月成本" value={usd(k.monthCostMicro)} />
                        <Stat label="本月請求" value={k.monthRequests.toLocaleString("en-US")} />
                        <Stat label="最後使用" value={k.lastUsedAt ?? "尚未使用"} />
                      </dl>
                      {!k.disabled && (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy}
                            onClick={() => {
                              setEditing(editing === k.id ? null : k.id);
                              setEditBudget(toUsdInput(k.budgetMicro));
                            }}
                          >
                            {editing === k.id ? "取消" : "調整預算"}
                          </button>
                          <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => disable(k)}>
                            停用
                          </button>
                        </div>
                      )}
                    </div>
                    {pct !== null && !k.disabled && (
                      <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={`${k.name} 本月預算用量`} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                        <div className={`h-full ${pct >= 100 ? "bg-bad" : pct >= 80 ? "bg-warn" : "bg-bar"}`} style={{ width: `${pct}%` }} />
                      </div>
                    )}
                    {editing === k.id && (
                      <form onSubmit={(e) => saveBudget(e, k)} className="flex flex-wrap items-end gap-3">
                        <Field id={`b-${k.id}`} label="新的每月預算（USD，留空表示不限）">
                          <input id={`b-${k.id}`} value={editBudget} onChange={(e) => setEditBudget(e.target.value)} inputMode="decimal" className="input w-full" />
                        </Field>
                        <button type="submit" className="btn" disabled={busy}>
                          儲存
                        </button>
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-mut">{label}</dt>
      <dd className="m-0 tabular-nums">{value}</dd>
    </div>
  );
}
