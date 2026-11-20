"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

interface KeyRecord {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-TW", { dateStyle: "medium", timeStyle: "short" }) : "尚未使用");

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j as T;
}

export function KeysPanel({ canCreate }: { canCreate: boolean }) {
  const [keys, setKeys] = useState<KeyRecord[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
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
      const j = await api<{ key: string }>("/api/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setCreated(j.key);
      setCopied(false);
      setName("");
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (k: KeyRecord) => {
    if (!window.confirm(`撤銷金鑰「${k.name}」？使用這把金鑰的程式會立刻無法呼叫 API，而且無法復原。`)) return;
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
    await navigator.clipboard.writeText(created);
    setCopied(true);
  };

  return (
    <section aria-labelledby="keys-heading">
      <h2 id="keys-heading" className="text-lg font-semibold">
        API 金鑰
      </h2>

      {created && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-950/40">
          <p className="text-sm font-medium">請現在複製這把金鑰。離開或重新整理後就無法再看到它。</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-white px-3 py-2 font-mono text-sm dark:bg-zinc-900">{created}</code>
            <button type="button" onClick={copy} className="rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-white dark:border-zinc-600 dark:hover:bg-zinc-900">
              {copied ? "已複製" : "複製"}
            </button>
            <button type="button" onClick={() => setCreated(null)} className="rounded-md px-3 py-2 text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
              我已保存
            </button>
          </div>
        </div>
      )}

      {canCreate ? (
        <form onSubmit={create} className="mt-4 flex flex-wrap gap-2">
          <label htmlFor="key-name" className="sr-only">
            金鑰名稱
          </label>
          <input
            id="key-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={50}
            required
            placeholder="金鑰名稱，例如：正式環境"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? "建立中…" : "建立金鑰"}
          </button>
        </form>
      ) : (
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-700 dark:bg-amber-950/40">
          你的 CAFECA 身分正在恢復中。恢復完成後請重新登入，才能建立新的金鑰。
        </p>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="mt-4 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        {keys === null ? (
          <p className="p-4 text-sm text-zinc-500">載入中…</p>
        ) : keys.length === 0 ? (
          <p className="p-4 text-sm text-zinc-500">還沒有金鑰。建立一把後就能呼叫 API。</p>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
                <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                  <p className="truncate font-medium">{k.name}</p>
                  <p className="font-mono text-sm text-zinc-500">{k.prefix}…</p>
                </div>
                <dl className="flex-1 text-xs text-zinc-500 sm:flex-none sm:text-right">
                  <div>
                    <dt className="inline">建立：</dt>
                    <dd className="inline">{fmt(k.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="inline">最後使用：</dt>
                    <dd className="inline">{fmt(k.lastUsedAt)}</dd>
                  </div>
                </dl>
                <button type="button" onClick={() => revoke(k)} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-red-950/40">
                  撤銷
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
