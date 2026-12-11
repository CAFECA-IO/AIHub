"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useConfirm } from "./ConfirmDialog";

interface KeyRecord {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  limitMicro: string | null;
  spentMicro: string;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-TW", { dateStyle: "medium", timeStyle: "short" }) : "尚未使用");
const usd = (micro: string) => `$${(Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j as T;
}

export function KeysPanel({ canCreate }: { canCreate: boolean }) {
  const confirm = useConfirm();
  const [keys, setKeys] = useState<KeyRecord[] | null>(null);
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    api<{ keys: KeyRecord[] }>("/api/keys")
      .then((j) => setKeys(j.keys))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const j = await api<{ key: string; record: { name: string } }>("/api/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, limitUsd: limit }),
      });
      setCreated({ name: j.record.name, key: j.key });
      setCopied(false);
      setName("");
      setLimit("");
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (k: KeyRecord) => {
    if (!(await confirm({ title: `撤銷金鑰「${k.name}」？`, body: "使用這把金鑰的程式會立刻無法呼叫 API，而且無法復原。", confirmLabel: "撤銷", danger: true }))) return;
    setError(null);
    try {
      await api(`/api/keys/${k.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const copy = async () => {
    if (!created) return;
    await navigator.clipboard.writeText(created.key);
    setCopied(true);
  };

  return (
    <div className="flex flex-col gap-[18px]">
      {created && (
        <div className="card border-line bg-okb p-4" role="status">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-[650] text-ok">金鑰「{created.name}」已建立</p>
              <p className="mt-1 text-ink2">請現在複製。離開或重新整理後就無法再看到完整金鑰。</p>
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
        <h2 className="text-[15px] font-[650]">建立金鑰</h2>
        {canCreate ? (
          <form onSubmit={create} className="card flex flex-wrap items-end gap-3.5 p-4">
            <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
              <label htmlFor="key-name" className="label">
                名稱
              </label>
              <input id="key-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required placeholder="例如：正式環境" className="input w-full" />
            </div>
            <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
              <label htmlFor="key-limit" className="label">
                累計花費上限（USD，選填）
              </label>
              <input id="key-limit" value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" placeholder="不填表示不限" className="input w-full" />
            </div>
            <button type="submit" disabled={busy || !name.trim()} className="btn">
              {busy ? "建立中…" : "建立金鑰"}
            </button>
          </form>
        ) : (
          <p className="note bg-warnb">你的 CAFECA 身分正在恢復中。恢復完成後請重新登入，才能建立新的金鑰。</p>
        )}
        {error && (
          <p role="alert" className="text-bad">
            {error}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <h2 className="text-[15px] font-[650]">你的金鑰</h2>
        <div className="card">
          {keys === null ? (
            <p className="p-4 text-mut">載入中…</p>
          ) : keys.length === 0 ? (
            <p className="p-4 text-mut">還沒有金鑰。建立一把後就能呼叫 API。</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {keys.map((k, i) => (
                <li key={k.id} className={`flex flex-wrap items-center gap-x-6 gap-y-2 px-3.5 py-3 ${i ? "border-t border-line" : ""}`}>
                  <div className="min-w-0 flex-[1_1_200px]">
                    <p className="truncate font-[650]">{k.name}</p>
                    <p className="font-mono text-[13px] text-mut">{k.prefix}…</p>
                  </div>
                  <dl className="m-0 grid flex-[2_1_320px] grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
                    <Field label="花費上限" value={k.limitMicro === null ? "不限" : usd(k.limitMicro)} />
                    <Field label="已花費" value={usd(k.spentMicro)} />
                    <Field label="建立" value={fmt(k.createdAt)} />
                    <Field label="最後使用" value={fmt(k.lastUsedAt)} />
                  </dl>
                  <button type="button" onClick={() => revoke(k)} className="btn btn-danger btn-sm">
                    撤銷
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="note bg-mutb">金鑰達到花費上限後，使用它的呼叫會回 403；其他金鑰不受影響。撤銷的金鑰無法恢復，需要時請建立新的。</p>
      </section>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-mut">{label}</dt>
      <dd className="m-0 tabular-nums">{value}</dd>
    </div>
  );
}
