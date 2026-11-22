"use client";

import { useCallback, useEffect, useState } from "react";

interface DepositInfo {
  config: { cluster: string; minDepositMicro: string; paused: boolean; feeBps: number } | null;
  vault: { ready: boolean; usdtAddress: string | null; usdcAddress: string | null; pendingUsdtMicro: string; pendingUsdcMicro: string } | null;
  deposits: { id: string; symbol: string; grossMicro: string; feeMicro: string; creditMicro: string; txSignature: string; createdAt: string }[];
}

const usd = (micro: string) => (Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const explorer = (sig: string, cluster: string) => `https://explorer.solana.com/tx/${sig}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;

function AddressRow({ symbol, address, pendingMicro }: { symbol: string; address: string; pendingMicro: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="p-4">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-medium">{symbol}</p>
        {pendingMicro !== "0" && <p className="text-sm text-amber-700 dark:text-amber-400">已到帳、待入帳：{usd(pendingMicro)}</p>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded bg-zinc-100 px-3 py-2 font-mono text-sm dark:bg-zinc-800">{address}</code>
        <button type="button" onClick={copy} className="rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-50 dark:border-zinc-600 dark:hover:bg-zinc-800">
          {copied ? "已複製" : "複製"}
        </button>
      </div>
    </div>
  );
}

export function DepositPanel() {
  const [info, setInfo] = useState<DepositInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/deposit");
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? `請求失敗（${r.status}）`);
      setInfo(await r.json());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 位址建立中每 3 秒查一次；就緒後每 20 秒更新待入帳金額與入金紀錄
  const waiting = info?.vault !== null && info?.vault !== undefined && !info.vault.ready;
  useEffect(() => {
    if (!info?.vault) return;
    const t = setInterval(() => void load(), waiting ? 3000 : 20_000);
    return () => clearInterval(t);
  }, [info?.vault, waiting, load]);

  const request = async () => {
    setRequesting(true);
    setError(null);
    try {
      const r = await fetch("/api/deposit/vault", { method: "POST" });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? `請求失敗（${r.status}）`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRequesting(false);
    }
  };

  const cfg = info?.config;
  const vault = info?.vault;
  const testnet = cfg && cfg.cluster !== "mainnet-beta";

  return (
    <section aria-labelledby="deposit-heading">
      <h2 id="deposit-heading" className="text-lg font-semibold">
        儲值
      </h2>

      {info === null && !error && <p className="mt-3 text-sm text-zinc-500">載入中…</p>}
      {info && !cfg && <p className="mt-3 text-sm text-zinc-500">儲值功能尚未開放。</p>}

      {cfg && (
        <>
          {testnet && (
            <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40">
              目前連接的是 Solana 測試網（{cfg.cluster}）。<strong>請勿轉入真實資產</strong>，只接受這個環境的測試代幣。
            </p>
          )}
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
            <li>
              只接受 <strong>Solana</strong> 上的 USDT 與 USDC。從其他鏈轉入，或轉入其他代幣，資產將無法找回。
            </li>
            <li>
              最低儲值 {usd(cfg.minDepositMicro)} USD（每種代幣分開計算）。未達門檻的金額會保留，累積到門檻後一併入帳。
            </li>
            <li>
              儲值收取 {cfg.feeBps / 100}% 手續費：轉入 100 USD 入帳 95 USD 額度。額度<strong>不可退款、不可提領</strong>。
            </li>
            <li>轉帳在鏈上最終確認後入帳，通常需要一到兩分鐘。</li>
          </ul>
          {cfg.paused && <p className="mt-3 text-sm text-red-600 dark:text-red-400">入帳目前暫停中。已轉入的資金不會遺失，恢復後會自動入帳。</p>}

          {!vault && (
            <button
              type="button"
              onClick={request}
              disabled={requesting}
              className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
            >
              {requesting ? "處理中…" : "取得入金位址"}
            </button>
          )}
          {vault && !vault.ready && <p className="mt-4 text-sm text-zinc-500">正在鏈上建立你的入金位址，通常不到一分鐘…</p>}
          {vault?.ready && vault.usdtAddress && vault.usdcAddress && (
            <>
              <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-400">這是你專屬的入金位址，可以重複使用。每種代幣有各自的位址，請轉到對應的那一個。</p>
              <div className="mt-2 divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
                <AddressRow symbol="USDC" address={vault.usdcAddress} pendingMicro={vault.pendingUsdcMicro} />
                <AddressRow symbol="USDT" address={vault.usdtAddress} pendingMicro={vault.pendingUsdtMicro} />
              </div>
            </>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {info && cfg && info.deposits.length > 0 && (
        <div className="mt-6">
          <h3 className="text-sm font-medium">入金紀錄</h3>
          <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-zinc-500">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">時間</th>
                  <th scope="col" className="px-4 py-2 font-medium">代幣</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">轉入</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">手續費</th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">入帳額度</th>
                  <th scope="col" className="px-4 py-2 font-medium">交易</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {info.deposits.map((d) => (
                  <tr key={d.id}>
                    <td className="whitespace-nowrap px-4 py-2 text-zinc-500">{new Date(d.createdAt).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" })}</td>
                    <td className="px-4 py-2">{d.symbol}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{usd(d.grossMicro)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{usd(d.feeMicro)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">${usd(d.creditMicro)}</td>
                    <td className="px-4 py-2">
                      <a href={explorer(d.txSignature, cfg.cluster)} target="_blank" rel="noreferrer" className="font-mono text-accent underline underline-offset-4">
                        {d.txSignature.slice(0, 8)}…
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
