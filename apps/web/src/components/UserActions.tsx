"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useConfirm } from "./ConfirmDialog";

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

/** Info: (20261219 - Luphia) 後臺使用者頁的操作：手動調整額度、停用或恢復帳號 */
export function UserActions({ account, disabled, isSelf }: { account: string; disabled: boolean; isSelf: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [amountUsd, setAmountUsd] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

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

  const adjust = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const j = await post("/api/admin/credit", { account, amountUsd, note });
      setAmountUsd("");
      setNote("");
      return `已調整。目前額度 $${(Number(j.balanceMicro) / 1_000_000).toFixed(2)}。`;
    });
  };

  const toggle = async () => {
    const ok = await confirm(
      disabled
        ? { title: "恢復這個帳號？", body: "它的 API 金鑰會重新生效。", confirmLabel: "恢復帳號" }
        : { title: "停用這個帳號？", body: "它的 API 金鑰與登入會立刻失效，餘額與紀錄保留。", confirmLabel: "停用帳號", danger: true },
    );
    if (!ok) return;
    void run(async () => {
      await post(`/api/admin/users/${account}`, { disabled: !disabled });
      return disabled ? "帳號已恢復。" : "帳號已停用。";
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <h3 className="m-0 text-[15px] font-[650]">手動調整額度</h3>
      <form onSubmit={adjust} className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-[1_1_160px] flex-col gap-1.5">
          <label htmlFor="adj-amt" className="label">
            金額（USD，負數為扣回）
          </label>
          <input id="adj-amt" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} required inputMode="decimal" placeholder="例如 10 或 -5" className="input w-full" />
        </div>
        <div className="flex min-w-0 flex-[2_1_220px] flex-col gap-1.5">
          <label htmlFor="adj-note" className="label">
            原因（必填）
          </label>
          <input id="adj-note" value={note} onChange={(e) => setNote(e.target.value)} required maxLength={200} placeholder="例如：測試額度" className="input w-full" />
        </div>
        <button type="submit" disabled={busy} className="btn">
          調整額度
        </button>
      </form>
      <p className="m-0 text-xs text-mut">每次調整都會寫入帳本並記下操作者，無法刪除。</p>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <button type="button" onClick={toggle} disabled={busy || (isSelf && !disabled)} className={`btn ${disabled ? "btn-ghost" : "btn-danger"}`}>
          {disabled ? "恢復帳號" : "停用帳號"}
        </button>
        {isSelf && !disabled && <span className="text-xs text-mut">不能停用自己的帳號。</span>}
      </div>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`m-0 ${message.ok ? "text-ok" : "text-bad"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
