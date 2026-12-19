"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

const usd = (micro: string) => `$${(Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (iso: string) => new Date(iso).toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Taipei" });

/** Info: (20261219 - Luphia) 兌換優惠券 */
export function CouponRedeem() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const r = await fetch("/api/coupons/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error?.message ?? `兌換失敗（${r.status}）`);
      setMessage({ ok: true, text: `已兌換 ${j.code}：獲得 ${usd(j.amountMicro)} 優惠點數，${j.expiresAt ? `${date(j.expiresAt)} 到期` : "沒有使用期限"}。` });
      setCode("");
      router.refresh();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card p-5">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3.5">
        <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
          <label htmlFor="coupon-code" className="label">
            優惠券代碼
          </label>
          <input id="coupon-code" value={code} onChange={(e) => setCode(e.target.value)} required maxLength={32} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="例如 WELCOME20" className="input w-full font-mono uppercase" />
        </div>
        <button type="submit" disabled={busy || code.trim().length < 3} className="btn">
          {busy ? "兌換中…" : "兌換"}
        </button>
      </form>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`note mb-0 mt-3.5 ${message.ok ? "bg-okb" : "bg-badb"}`}>
          {message.text}
        </p>
      )}
      <ul className="mb-0 mt-3.5 flex list-disc flex-col gap-1.5 pl-5 text-sm text-mut">
        <li>優惠點數和儲值額度一樣可以用來呼叫模型，1 點等於 1 USD。兌換不收手續費。</li>
        <li>扣款時優先使用優惠點數，先到期的先用；用完才扣儲值額度。</li>
        <li>到期時還沒用完的點數會失效。儲值額度沒有期限。</li>
        <li>每個帳號同一張優惠券只能兌換一次。優惠點數不可轉讓、不可退款。</li>
      </ul>
    </div>
  );
}
