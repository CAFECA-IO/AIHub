"use client";

import Script from "next/script";
import { useCallback, useEffect, useState } from "react";

interface CafecaClient {
  signIn(o: SignInOptions): Promise<unknown>;
  redirect(o: SignInOptions): Promise<void>;
}
interface SignInOptions {
  nonce: () => Promise<string>;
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

  // 把錢包交回的結果原封不動交給後端驗證；前端拿到的結果不可信任
  const finish = useCallback(async (response: unknown) => {
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(response),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? "登入失敗");
    window.location.assign("/dashboard");
  }, []);

  // 整頁導向登入回來時，結果放在網址的 #cafeca=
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

  // 必須在點擊事件中同步呼叫 signIn，否則彈出視窗會被瀏覽器擋下
  const onClick = () => {
    const cafeca = window.CafecaConnect?.create({ wallet });
    if (!cafeca) return;
    setError(null);
    setBusy(true);
    cafeca
      .signIn({ nonce: fetchNonce, ...REQUEST })
      .then(finish)
      .catch((e: Error & { code?: string }) => {
        // 彈出視窗被擋下（常見於行動裝置與 App 內建瀏覽器）時改用整頁導向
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
      <button
        type="button"
        onClick={onClick}
        disabled={!ready || busy}
        className="rounded-lg bg-accent px-5 py-2.5 font-medium text-white transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy ? "登入中…" : "以 CAFECA 登入"}
      </button>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
