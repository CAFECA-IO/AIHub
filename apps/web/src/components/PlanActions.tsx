"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useConfirm } from "./ConfirmDialog";

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error?.message ?? `請求失敗（${r.status}）`);
  return j;
}

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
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
  return { busy, error, run };
}

/** Info: (20261219 - Luphia) 訂閱、恢復續訂、取消 */
export function PlanButtons({ state, fee }: { state: "none" | "active" | "cancelled"; fee: string }) {
  const { busy, error, run } = useAction();
  const confirm = useConfirm();
  const subscribe = async () => {
    if (state === "none" && !(await confirm({ title: "訂閱月費方案？", body: `將從可用額度扣除第一個月的月費 ${fee}（優惠點數優先），之後每 30 天扣一次。`, confirmLabel: "訂閱" }))) return;
    void run(() => post("/api/plan", { action: "subscribe" }));
  };
  const cancel = async () => {
    if (!(await confirm({ title: "取消月費方案？", body: "可以用到本期結束，之後不再扣款；已扣的月費不退還。已保存的知識經驗仍可下載與刪除。", confirmLabel: "取消訂閱", cancelLabel: "保留方案", danger: true }))) return;
    void run(() => post("/api/plan", { action: "cancel" }));
  };
  return (
    <div className="mt-4 flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {state === "none" && (
          <button type="button" className="btn" disabled={busy} onClick={subscribe}>
            訂閱月費方案
          </button>
        )}
        {state === "cancelled" && (
          <button type="button" className="btn" disabled={busy} onClick={subscribe}>
            恢復續訂
          </button>
        )}
        {state === "active" && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={cancel}>
            取消訂閱
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="m-0 text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

/** Info: (20261219 - Luphia) 知識經驗的開關 */
export function KnowledgeToggle({ enabled, allowed }: { enabled: boolean; allowed: boolean }) {
  const { busy, error, run } = useAction();
  const confirm = useConfirm();
  const toggle = async () => {
    if (enabled && !(await confirm({ title: "關閉知識經驗？", body: "之後的呼叫不再保存，已保存的不受影響。", confirmLabel: "關閉" }))) return;
    void run(() => post("/api/plan", { action: "knowledge", enabled: !enabled }));
  };
  return (
    <div className="flex flex-col items-end gap-1.5">
      <button type="button" role="switch" aria-checked={enabled} aria-label="知識經驗" disabled={busy || (!allowed && !enabled)} onClick={toggle} className="flex items-center gap-2.5 rounded-full disabled:cursor-not-allowed disabled:opacity-60">
        <span className={`relative h-[26px] w-[46px] rounded-full transition-colors ${enabled ? "bg-btn" : "bg-line2"}`}>
          <span className={`absolute top-[3px] size-5 rounded-full bg-white shadow transition-all ${enabled ? "left-[23px]" : "left-[3px]"}`} />
        </span>
        <span className="text-sm font-semibold">{enabled ? "已開啟" : "未開啟"}</span>
      </button>
      {error && (
        <p role="alert" className="m-0 text-sm text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

/** Info: (20261219 - Luphia) 刪除一筆或全部知識經驗 */
export function DeleteKnowledge({ id, all, count }: { id?: string; all?: boolean; count?: number }) {
  const { busy, error, run } = useAction();
  const confirm = useConfirm();
  const click = async () => {
    const ok = await confirm({ title: all ? `刪除全部 ${count ?? ""} 筆知識經驗？` : "刪除這筆知識經驗？", body: "刪除後無法復原。", confirmLabel: "刪除", danger: true });
    if (!ok) return;
    void run(() => post("/api/knowledge/delete", all ? { all: true } : { id }));
  };
  return (
    <>
      <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={click}>
        {all ? "刪除全部知識經驗" : "刪除"}
      </button>
      {error && <span className="text-sm text-bad">{error}</span>}
    </>
  );
}
