"use client";

import { useState, type FormEvent } from "react";

export function AdminCredit({ self }: { self: string }) {
  const [account, setAccount] = useState(self);
  const [amountUsd, setAmountUsd] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const r = await fetch("/api/admin/credit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account, amountUsd, note }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
      setMessage({ ok: true, text: `已調整。該帳號目前保證金 $${(Number(j.collateralMicro) / 1_000_000).toFixed(2)}，應付金額 $${(Number(j.owedMicro) / 1_000_000).toFixed(2)}。` });
      setAmountUsd("");
      setNote("");
      if (account.toLowerCase() === self.toLowerCase()) window.location.reload();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const input = "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900";
  return (
    <section aria-labelledby="admin-heading" className="rounded-lg border border-dashed border-zinc-300 p-6 dark:border-zinc-700">
      <h2 id="admin-heading" className="text-lg font-semibold">
        管理者：手動入帳
      </h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">正數比照入金處理：先抵應付金額，其餘計入保證金。負數記為一筆應付金額。每次調整都會寫入帳本並記下操作者，無法刪除。</p>
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-[1fr_8rem]">
        <div>
          <label htmlFor="adm-account" className="text-sm font-medium">
            帳號
          </label>
          <input id="adm-account" value={account} onChange={(e) => setAccount(e.target.value)} required className={`${input} mt-1 font-mono`} />
        </div>
        <div>
          <label htmlFor="adm-amount" className="text-sm font-medium">
            金額（USD）
          </label>
          <input id="adm-amount" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} required inputMode="decimal" placeholder="10" className={`${input} mt-1`} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="adm-note" className="text-sm font-medium">
            原因
          </label>
          <input id="adm-note" value={note} onChange={(e) => setNote(e.target.value)} required maxLength={200} placeholder="例如：M2 測試額度" className={`${input} mt-1`} />
        </div>
        <div className="sm:col-span-2">
          <button type="submit" disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60">
            {busy ? "處理中…" : "送出"}
          </button>
        </div>
      </form>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`mt-3 text-sm ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}
