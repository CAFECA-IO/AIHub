"use client";

import type { FinanceRow } from "../server/finance";
import { dollars, money } from "./finance-data";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

function useRun() {
  const router = useRouter();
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
  const note = message && (
    <p role={message.ok ? "status" : "alert"} className={`m-0 ${message.ok ? "text-ok" : "text-bad"}`}>
      {message.text}
    </p>
  );
  return { busy, run, note };
}

export function ParamsForm(p: { month: FinanceRow; fxRatePercent: string; fxBase: "upstream" | "deposits"; hwMonthlyUsd: string; updated: string }) {
  const r = p.month;
  const [fx, setFx] = useState(p.fxRatePercent);
  const [base, setBase] = useState(p.fxBase);
  const [hw, setHw] = useState(p.hwMonthlyUsd);
  const valid = [fx, hw].every((v) => /^\d{1,7}(\.\d{1,4})?$/.test(v.trim())) && Number(fx) <= 20 && Number(hw) <= 100000;
  const estimate =
    dollars(r.feeMicro + r.planCashMicro - r.internalMicro - r.pointsMicro) -
    Number(Number(hw).toFixed(2)) -
    (dollars(base === "deposits" ? r.grossMicro : r.upstreamMicro) * Number(Number(fx).toFixed(2))) / 100;
  const [confirming, setConfirming] = useState(false);
  const { busy, run, note } = useRun();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    void run(async () => (await post("/api/admin/finance/params", { fxRatePercent: fx, fxBase: base, hwMonthlyUsd: hw }), "參數已儲存，所有月份已重新計算。"));
  };
  return (
    <form onChange={() => setConfirming(false)} onSubmit={submit} className="card flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-end gap-3.5">
        <Field id="fx-rate" label="換匯成本率（%，估算值）">
          <input id="fx-rate" value={fx} onChange={(e) => setFx(e.target.value)} required inputMode="decimal" className="input w-full" />
        </Field>
        <Field id="fx-base" label="換匯基礎">
          <select id="fx-base" value={base} onChange={(e) => setBase(e.target.value as "upstream" | "deposits")} className="input w-full">
            <option value="upstream">上游成本（需要換成美元的部分）</option>
            <option value="deposits">全部入金</option>
          </select>
        </Field>
        <Field id="hw-cost" label="每月硬體成本（USD，估算值）">
          <input id="hw-cost" value={hw} onChange={(e) => setHw(e.target.value)} required inputMode="decimal" className="input w-full" />
        </Field>
      </div>
      <div className="rounded-lg bg-accb p-3 text-sm" aria-live="polite">
        {valid ? "整月硬體費試算 · 本月至今損益 " + money(estimate) : "請輸入 0–20% 換匯率及 0–100,000 美元硬體費。"}
      </div>
      {confirming && <p className="text-sm text-warn">儲存會更新正式估算參數並重算所有月份。確定要繼續嗎？</p>}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => {
            setConfirming(false);
            setHw("120.00");
            setFx("0.50");
            setBase("upstream");
          }}
        >
          帶入預設值
        </button>
        {confirming && (
          <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)}>
            取消
          </button>
        )}
        <button type="submit" className="btn" disabled={busy || !valid}>
          {confirming ? "確認儲存" : "儲存參數"}
        </button>
      </div>
      <p className="m-0 text-xs text-mut">
        兩項都是估算值，不是實際帳單。換匯成本率包含交易所手續費、價差與出金費用。硬體成本包含主機、資料庫、備份儲存與 RPC 節點。{p.updated}。
      </p>
      {note}
    </form>
  );
}

interface Pending {
  id: string;
  modelId: string;
  createdAt: string;
  fxRatePercent: string;
  fxReason: string;
  hwMonthlyUsd: string;
  hwReason: string;
  context: string | null;
}

export function EstimatePanel({ models, current, pending, history }: { models: string[]; current: { fxRatePercent: string; hwMonthlyUsd: string }; pending: Pending | null; history: { id: string; status: string; createdAt: string; modelId: string; fxRatePercent: string; hwMonthlyUsd: string }[] }) {
  const preferred = models.find((m) => m.includes("sonnet")) ?? models[0] ?? "";
  const [model, setModel] = useState(preferred);
  const [context, setContext] = useState(pending?.context ?? "");
  const { busy, run, note } = useRun();
  const estimate = () => void run(async () => (await post("/api/admin/finance/estimate", { action: "run", modelId: model, context }), "估算完成，請核對後決定是否套用。"));
  const decide = (apply: boolean) => void run(async () => (await post("/api/admin/finance/estimate", { action: apply ? "apply" : "discard", id: pending!.id }), apply ? "已套用估算的參數。" : "已放棄這次估算。"));

  return (
    <div className="card flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="m-0 flex flex-wrap items-center gap-2 text-[15px] font-[650]">
          以 AI 重新估算 {pending && <span className="chip chip-warn">尚未套用</span>}
        </h3>
        {pending && <span className="text-xs text-mut">{pending.createdAt} 由 {pending.modelId} 產生</span>}
      </div>
      <div className="flex flex-wrap items-end gap-3.5">
        <Field id="ai-ctx" label="提供給 AI 的資訊（選填）" grow>
          <input id="ai-ctx" value={context} onChange={(e) => setContext(e.target.value)} maxLength={1000} placeholder="例如：使用的交易所與出金方式、主機方案" className="input w-full" />
        </Field>
        <Field id="ai-model" label="模型">
          <select id="ai-model" value={model} onChange={(e) => setModel(e.target.value)} className="input w-full" disabled={models.length === 0}>
            {models.length === 0 && <option value="">沒有開放的模型</option>}
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
        <button type="button" className="btn btn-ghost" disabled={busy || !model} onClick={estimate}>
          {busy ? "處理中…" : pending ? "重新估算" : "開始估算"}
        </button>
      </div>
      {pending && (
        <>
          <div className="overflow-x-auto">
            <table className="tbl min-w-[640px]">
              <thead>
                <tr>
                  <th>項目</th>
                  <th className="r">目前的值</th>
                  <th className="r">AI 估算</th>
                  <th>依據</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>換匯成本率</td>
                  <td className="r">{current.fxRatePercent}%</td>
                  <td className="r font-semibold">{pending.fxRatePercent}%</td>
                  <td className="text-ink2">{pending.fxReason}</td>
                </tr>
                <tr>
                  <td>每月硬體成本</td>
                  <td className="r">${current.hwMonthlyUsd}</td>
                  <td className="r font-semibold">${pending.hwMonthlyUsd}</td>
                  <td className="text-ink2">{pending.hwReason}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn" disabled={busy} onClick={() => decide(true)}>
              套用估算
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => decide(false)}>
              放棄
            </button>
          </div>
        </>
      )}
      {note}
      <p className="m-0 text-xs text-mut">
        AI 依你提供的資訊與系統內的實際數字（近三個月的入金與上游成本、資料庫大小）估算；這些數字會送給所選模型的供應商。模型無法查詢即時價格，結果仍是估算值，套用前請自行核對。套用與放棄都會留下紀錄；這次估算的模型用量記在內部服務成本（系統金鑰「AI 成本估算（系統）」）。
      </p>
      {history.length > 0 && (
        <p className="m-0 text-xs text-mut">
          最近的紀錄：
          {history.map((h) => `${h.createdAt} ${h.status === "applied" ? "已套用" : "已放棄"}（${h.fxRatePercent}%／$${h.hwMonthlyUsd}）`).join("；")}
        </p>
      )}
    </div>
  );
}

function Field({ id, label, grow, children }: { id: string; label: string; grow?: boolean; children: ReactNode }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${grow ? "flex-[3_1_320px]" : "flex-[1_1_200px]"}`}>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children}
    </div>
  );
}

/** Info: (20261219 - Luphia) 月費定價與方案統計 */
export function PlanFeeForm({ feeUsd, active, knowledge, items, bytes }: { feeUsd: string; active: number; knowledge: number; items: number; bytes: number }) {
  const [fee, setFee] = useState(feeUsd);
  const { busy, run, note } = useRun();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => (await post("/api/admin/plan", { feeUsd: fee }), "月費已更新，之後的扣款以新價格計算。"));
  };
  const stat = (label: string, value: string) => (
    <div>
      <p className="m-0 text-xs text-mut">{label}</p>
      <p className="m-0 mt-0.5 text-[19px] font-[650]">{value}</p>
    </div>
  );
  return (
    <form onSubmit={submit} className="card flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-end gap-3.5">
        <Field id="plan-fee" label="月費（USD）">
          <input id="plan-fee" value={fee} onChange={(e) => setFee(e.target.value)} required inputMode="decimal" className="input w-full" />
        </Field>
        <button type="submit" className="btn" disabled={busy}>
          儲存定價
        </button>
        <div className="flex min-w-0 flex-[2_1_320px] flex-wrap gap-6">
          {stat("訂閱中的帳號", active.toLocaleString("en-US"))}
          {stat("已開啟知識經驗", knowledge.toLocaleString("en-US"))}
          {stat("知識經驗", `${items.toLocaleString("en-US")} 筆 · ${bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`}`)}
        </div>
      </div>
      <p className="m-0 text-xs text-mut">訂閱月費方案的使用者才能使用加值服務（目前是知識經驗），每一項由使用者自行開啟。月費每 30 天從可用額度扣一次，可用優惠點數支付。月費收入列入上方的收入與毛利；知識經驗的儲存成本請併入硬體成本估算。調整定價只影響之後的扣款。</p>
      {note}
    </form>
  );
}
