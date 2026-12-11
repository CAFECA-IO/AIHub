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
      setMessage({ ok: true, text: `已調整。該帳號目前額度 $${(Number(j.balanceMicro) / 1_000_000).toFixed(2)}。` });
      setAmountUsd("");
      setNote("");
      if (account.toLowerCase() === self.toLowerCase()) window.location.reload();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="admin-heading" className="card max-w-3xl p-5">
      <h2 id="admin-heading" className="text-[15px] font-[650]">
        手動調整額度
      </h2>
      <p className="mt-1 text-mut">正數加值、負數扣回。每次調整都會寫入帳本並記下操作者，無法刪除。</p>
      <form onSubmit={submit} className="mt-4 flex flex-wrap items-end gap-3.5">
        <div className="flex min-w-0 flex-[2_1_320px] flex-col gap-1.5">
          <label htmlFor="adm-account" className="label">
            帳號
          </label>
          <input id="adm-account" value={account} onChange={(e) => setAccount(e.target.value)} required className="input w-full font-mono" />
        </div>
        <div className="flex min-w-0 flex-[1_1_140px] flex-col gap-1.5">
          <label htmlFor="adm-amount" className="label">
            金額（USD，負數為扣回）
          </label>
          <input id="adm-amount" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} required inputMode="decimal" placeholder="10" className="input w-full" />
        </div>
        <div className="flex min-w-0 flex-[1_1_100%] flex-col gap-1.5">
          <label htmlFor="adm-note" className="label">
            原因（必填）
          </label>
          <input id="adm-note" value={note} onChange={(e) => setNote(e.target.value)} required maxLength={200} placeholder="例如：測試額度" className="input w-full" />
        </div>
        <button type="submit" disabled={busy} className="btn">
          {busy ? "處理中…" : "調整額度"}
        </button>
      </form>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`mt-3 ${message.ok ? "text-ok" : "text-bad"}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}
