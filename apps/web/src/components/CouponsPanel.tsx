"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { useConfirm } from "./ConfirmDialog";

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

/** Info: (20261219 - Luphia) 建立優惠券 */
export function CouponCreate() {
  const router = useRouter();
  const [f, setF] = useState({ code: "", amountUsd: "", maxRedemptions: "", redeemUntil: "", validity: "days", validDays: "30", expiresAt: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const j = await post("/api/admin/coupons", f);
      setMessage({ ok: true, text: `優惠券 ${j.code} 已建立。` });
      setF((v) => ({ ...v, code: "", amountUsd: "", maxRedemptions: "", redeemUntil: "", note: "" }));
      router.refresh();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-end gap-3.5">
        <Field id="c-code" label="代碼">
          <input id="c-code" value={f.code} onChange={set("code")} maxLength={32} autoComplete="off" spellCheck={false} placeholder="留空則自動產生" className="input w-full font-mono uppercase" />
        </Field>
        <Field id="c-amount" label="點數（USD）">
          <input id="c-amount" value={f.amountUsd} onChange={set("amountUsd")} required inputMode="decimal" placeholder="例如 20" className="input w-full" />
        </Field>
        <Field id="c-max" label="可兌換次數上限">
          <input id="c-max" value={f.maxRedemptions} onChange={set("maxRedemptions")} inputMode="numeric" placeholder="不填表示不限" className="input w-full" />
        </Field>
        <Field id="c-until" label="兌換截止日（選填）">
          <input id="c-until" type="date" value={f.redeemUntil} onChange={set("redeemUntil")} className="input w-full" />
        </Field>
      </div>
      <div className="flex flex-wrap items-end gap-3.5">
        <Field id="c-mode" label="點數使用期限">
          <select id="c-mode" value={f.validity} onChange={set("validity")} className="input w-full">
            <option value="days">兌換後起算天數</option>
            <option value="fixed">固定到期日</option>
            <option value="none">不設期限</option>
          </select>
        </Field>
        {f.validity === "days" && (
          <Field id="c-days" label="天數">
            <input id="c-days" value={f.validDays} onChange={set("validDays")} required inputMode="numeric" className="input w-full" />
          </Field>
        )}
        {f.validity === "fixed" && (
          <Field id="c-exp" label="到期日">
            <input id="c-exp" type="date" value={f.expiresAt} onChange={set("expiresAt")} required className="input w-full" />
          </Field>
        )}
        <Field id="c-note" label="備註（只有管理者看得到）" grow>
          <input id="c-note" value={f.note} onChange={set("note")} maxLength={100} placeholder="例如：新年活動" className="input w-full" />
        </Field>
        <button type="submit" disabled={busy} className="btn">
          建立優惠券
        </button>
      </div>
      <p className="m-0 text-[13px] text-mut">每個帳號同一張優惠券只能兌換一次。日期以台北時間計，截止日與到期日當天仍可使用。點數金額與期限在建立後不能修改，只能停用；停用後無法再兌換，已兌換的點數不受影響。</p>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`m-0 ${message.ok ? "text-ok" : "text-bad"}`}>
          {message.text}
        </p>
      )}
    </form>
  );
}

export function DisableCoupon({ id, code }: { id: string; code: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const click = async () => {
    if (!(await confirm({ title: `停用優惠券 ${code}？`, body: "停用後無法再兌換，也不能恢復；已兌換的點數不受影響。", confirmLabel: "停用", danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      await post(`/api/admin/coupons/${id}`, { action: "disable" });
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={click}>
        停用
      </button>
      {error && (
        <span role="alert" className="text-xs text-bad">
          {error}
        </span>
      )}
    </span>
  );
}

function Field({ id, label, grow, children }: { id: string; label: string; grow?: boolean; children: ReactNode }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${grow ? "flex-[2_1_240px]" : "flex-[1_1_160px]"}`}>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children}
    </div>
  );
}
