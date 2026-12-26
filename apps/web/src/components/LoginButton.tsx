"use client";

import Script from "next/script";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";

interface CafecaClient {
  signIn(o: SignInOptions): Promise<unknown>;
  redirect(o: SignInOptions): Promise<void>;
  authLink(o: SignInOptions & { mode: "post"; responseUri: string }): Promise<string>;
}
interface SignInOptions {
  nonce: string | (() => Promise<string>);
  statement?: string;
  claims?: string[];
}
declare global {
  interface Window {
    CafecaConnect?: {
      create(o: { wallet: string }): CafecaClient;
      handleRedirect(): { response?: unknown; error?: Error } | null;
    };
  }
}

const REQUEST = { statement: "登入 AIHub", claims: ["handle"] };
/** Info: (20261226 - Luphia) 與 /api/auth/nonce 的有效時間相同 */
const QR_TTL_SECONDS = 5 * 60;
const POLL_MS = 1500;

async function fetchNonce(): Promise<string> {
  const r = await fetch("/api/auth/nonce", { method: "POST" });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? "無法開始登入");
  return j.nonce;
}

export function LoginButton({ wallet }: { wallet: string }) {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  // Info: (20261219 - Luphia) 把錢包交回的結果原封不動交給後端驗證；前端拿到的結果不可信任
  const finish = useCallback(async (response: unknown) => {
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(response),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? "登入失敗");
    window.location.assign("/dashboard");
  }, []);

  // Info: (20261219 - Luphia) 整頁導向登入回來時，結果放在網址的 #cafeca=
  useEffect(() => {
    if (!ready) return;
    const back = window.CafecaConnect?.handleRedirect();
    if (!back) return;
    if (back.error) return setError(back.error.message);
    setBusy(true);
    finish(back.response).catch((e: Error) => {
      setError(e.message);
      setBusy(false);
    });
  }, [ready, finish]);

  // Info: (20261219 - Luphia) 必須在點擊事件中同步呼叫 signIn，否則彈出視窗會被瀏覽器擋下
  const onClick = () => {
    const cafeca = window.CafecaConnect?.create({ wallet });
    if (!cafeca) return;
    setError(null);
    setBusy(true);
    cafeca
      .signIn({ nonce: fetchNonce, ...REQUEST })
      .then(finish)
      .catch((e: Error & { code?: string }) => {
        // Info: (20261219 - Luphia) 彈出視窗被擋下（常見於行動裝置與 App 內建瀏覽器）時改用整頁導向
        if (e.code === "popup_blocked") return cafeca.redirect({ nonce: fetchNonce, ...REQUEST });
        setBusy(false);
        if (e.code !== "closed" && e.code !== "access_denied") setError(e.message);
      })
      .catch((e: Error) => {
        setBusy(false);
        setError(e.message);
      });
  };

  return (
    <div>
      <Script src={`${wallet}/sdk/cafeca-connect.js`} strategy="afterInteractive" onReady={() => setReady(true)} />
      <div className="flex flex-wrap items-start gap-3">
        <button type="button" onClick={onClick} disabled={!ready || busy} className="btn">
          {busy ? "登入中…" : "以 CAFECA 登入"}
        </button>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setQrOpen(true);
          }}
          disabled={!ready || busy}
          className="btn btn-ghost gap-2"
          data-testid="qr-login"
        >
          <QrIcon />
          用手機掃描登入
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-bad">
          {error}
        </p>
      )}
      {qrOpen && <QrLoginDialog wallet={wallet} onClose={() => setQrOpen(false)} />}
    </div>
  );
}

type QrState =
  | { kind: "loading" }
  | { kind: "waiting"; link: string; expiresAt: number }
  | { kind: "done" }
  | { kind: "expired" }
  | { kind: "failed"; message: string };

/**
 * Info: (20261226 - Luphia)
 * 跨裝置登入（CAFECA mode=post）：這台電腦顯示 QR code，使用者用已登入 CAFECA 的手機掃描並簽署，
 * 手機的錢包把簽章直接送到 /api/auth/qr；這個畫面輪詢 /api/auth/qr/status，結果出來後在這台電腦建立 session。
 */
function QrLoginDialog({ wallet, onClose }: { wallet: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<QrState>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  // Info: (20261226 - Luphia) 產生登入連結；round 改變（重新產生）時重來
  useEffect(() => {
    let cancelled = false;
    const cafeca = window.CafecaConnect?.create({ wallet });
    if (!cafeca) {
      setState({ kind: "failed", message: "無法載入 CAFECA 登入元件，請重新整理頁面" });
      return;
    }
    setState({ kind: "loading" });
    (async () => {
      const nonce = await fetchNonce();
      const link = await cafeca.authLink({ nonce, mode: "post", responseUri: "/api/auth/qr", ...REQUEST });
      if (!cancelled) setState({ kind: "waiting", link, expiresAt: Math.floor(Date.now() / 1000) + QR_TTL_SECONDS });
    })().catch((e: Error) => {
      if (!cancelled) setState({ kind: "failed", message: e.message });
    });
    return () => {
      cancelled = true;
    };
  }, [wallet, round]);

  // Info: (20261226 - Luphia) 等待手機簽署：輪詢結果並更新倒數
  const waiting = state.kind === "waiting";
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let inFlight = false;
    const tick = async () => {
      setNow(Math.floor(Date.now() / 1000));
      if (inFlight) return;
      inFlight = true;
      try {
        const r = await fetch("/api/auth/qr/status", { method: "POST" });
        const j = await r.json().catch(() => null);
        if (stopped) return;
        if (r.ok && j?.pending) return;
        stopped = true;
        if (r.ok) {
          setState({ kind: "done" });
          window.location.assign("/dashboard");
        } else if (r.status === 410) {
          setState({ kind: "expired" });
        } else {
          setState({ kind: "failed", message: j?.error?.message ?? "登入失敗" });
        }
      } catch {
        // Info: (20261226 - Luphia) 網路暫時中斷：下一輪再試
      } finally {
        inFlight = false;
      }
    };
    const t = setInterval(tick, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [waiting]);

  const left = state.kind === "waiting" ? Math.max(0, state.expiresAt - now) : 0;
  useEffect(() => {
    if (state.kind === "waiting" && left === 0) setState({ kind: "expired" });
  }, [state.kind, left]);

  const close = () => {
    ref.current?.close();
    onClose();
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="qr-login-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-[14px] border border-line2 bg-card p-0 text-ink shadow-2xl backdrop:bg-black/55"
    >
      <div className="flex flex-col gap-4 p-5">
        <h2 id="qr-login-title" className="m-0 text-[17px] font-[650]">
          用手機掃描登入
        </h2>
        <p className="m-0 text-[14px] leading-relaxed text-ink2">
          用手機相機掃描下方 QR code，在 CAFECA 錢包確認登入後，這台電腦會自動登入 AIHub。
        </p>

        <div className="flex flex-col items-center gap-2">
          <div className="relative grid size-[280px] place-items-center rounded-xl bg-white p-2" aria-live="polite">
            {state.kind === "waiting" && <QrCode text={state.link} label="CAFECA 登入 QR code" />}
            {state.kind === "loading" && <span className="text-[14px] text-[#536a84]">產生中…</span>}
            {state.kind === "done" && <span className="text-[14px] font-semibold text-[#08203d]">登入成功，正在進入主控台…</span>}
            {(state.kind === "expired" || state.kind === "failed") && (
              <div className="flex flex-col items-center gap-3 px-4 text-center">
                <span className="text-[14px] text-[#08203d]">{state.kind === "expired" ? "QR code 已過期" : state.message}</span>
                <button type="button" className="btn btn-sm" onClick={() => setRound((n) => n + 1)}>
                  重新產生
                </button>
              </div>
            )}
          </div>
          {state.kind === "waiting" && (
            <span className="text-[13px] text-mut" data-testid="qr-countdown">
              等待手機確認，{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} 內有效
            </span>
          )}
          {state.kind === "waiting" && (
            <a className="text-[13px]" href={state.link} target="_blank" rel="noopener noreferrer" data-testid="qr-link">
              或在這台裝置上開啟 CAFECA
            </a>
          )}
        </div>

        <p className="m-0 text-[12px] leading-relaxed text-mut">
          只掃描你自己在這個畫面上打開的 QR code。如果有人傳 QR code 給你、要你掃描登入，請不要確認。
        </p>

        <div className="flex justify-end">
          <button type="button" className="btn btn-ghost" onClick={close}>
            取消
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** Info: (20261226 - Luphia) QR code 一律白底深色模組：深色主題下反色的 QR code 有些相機讀不到 */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(text, { ecc: "L", border: 2 });
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { size: qr.size, path: d };
  }, [text]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} className="size-full" shapeRendering="crispEdges" data-testid="qr-code">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#08203d" />
    </svg>
  );
}

function QrIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3" />
    </svg>
  );
}
