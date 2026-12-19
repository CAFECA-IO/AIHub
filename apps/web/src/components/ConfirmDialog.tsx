"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  /** Info: (20261219 - Luphia) 確認按鈕的文字，預設「確定」 */
  confirmLabel?: string;
  /** Info: (20261219 - Luphia) 取消按鈕的文字，預設「取消」 */
  cancelLabel?: string;
  /** Info: (20261219 - Luphia) 不可復原或會讓服務中斷的操作：確認按鈕用危險樣式 */
  danger?: boolean;
}

type Confirm = (o: ConfirmOptions) => Promise<boolean>;

const Ctx = createContext<Confirm | null>(null);

/** Info: (20261219 - Luphia) 取得確認對話框：`if (!(await confirm({ title: "…" }))) return;` */
export function useConfirm(): Confirm {
  const c = useContext(Ctx);
  if (!c) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return c;
}

/**
 * Info: (20261219 - Luphia) 全站共用的確認對話框，取代瀏覽器內建的 confirm()。
 * 使用原生 <dialog> 的 showModal()：焦點限制在對話框內、Esc 等同取消、背景不可操作。
 * 開啟時焦點放在「取消」，避免誤按 Enter 就執行危險操作；關閉後焦點回到原本的按鈕。
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);

  const confirm = useCallback<Confirm>((o) => {
    resolver.current?.(false);
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  useEffect(() => {
    const d = ref.current;
    if (!opts || !d) return;
    if (!d.open) d.showModal();
    cancelRef.current?.focus();
  }, [opts]);

  const close = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    ref.current?.close();
    setOpts(null);
    returnFocus.current?.focus();
  };

  return (
    <Ctx.Provider value={confirm}>
      {children}
      <dialog
        ref={ref}
        aria-labelledby="confirm-title"
        aria-describedby={opts?.body ? "confirm-body" : undefined}
        onCancel={(e) => {
          e.preventDefault();
          close(false);
        }}
        onClick={(e) => {
          // Info: (20261219 - Luphia) 點背景（對話框外框以外）等同取消
          if (e.target === ref.current) close(false);
        }}
        className="m-auto w-[min(440px,calc(100vw-32px))] rounded-[14px] border border-line2 bg-card p-0 text-ink shadow-2xl backdrop:bg-black/55"
      >
        {opts && (
          <div className="flex flex-col gap-3 p-5">
            <h2 id="confirm-title" className="m-0 text-[17px] font-[650]">
              {opts.title}
            </h2>
            {opts.body && (
              <div id="confirm-body" className="text-[14px] leading-relaxed text-ink2">
                {opts.body}
              </div>
            )}
            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={() => close(false)}>
                {opts.cancelLabel ?? "取消"}
              </button>
              <button type="button" className={opts.danger ? "btn btn-danger-solid" : "btn"} onClick={() => close(true)}>
                {opts.confirmLabel ?? "確定"}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </Ctx.Provider>
  );
}
