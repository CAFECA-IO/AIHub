"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";

interface DepositInfo {
  config: { cluster: string; minDepositMicro: string; paused: boolean; feeBps: number } | null;
  vault: { ready: boolean; usdcAddress: string | null; pendingUsdcMicro: string } | null;
  deposits: { id: string; symbol: string; grossMicro: string; feeMicro: string; creditMicro: string; txSignature: string; createdAt: string }[];
}

const usd = (micro: string) => (Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const explorer = (sig: string, cluster: string) => `https://explorer.solana.com/tx/${sig}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;

function AddressCard({ address, pendingMicro, minMicro }: { address: string; pendingMicro: string; minMicro: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const pending = BigInt(pendingMicro);
  const short = BigInt(minMicro) - pending;
  return (
    <div className="card min-w-0 flex-[2_1_480px] p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-[650]">你的 USDC 入金位址</h2>
        {pending > 0n && <span className="chip chip-warn">已到帳、待入帳 {usd(pendingMicro)} USDC</span>}
      </div>
      <p className="mb-3.5 mt-2 text-mut">這是你專屬的位址，可以重複使用。</p>
      <div className="flex flex-wrap items-center gap-2.5">
        <code className="min-w-0 flex-[1_1_320px] break-all rounded-lg bg-mutb px-3.5 py-3 font-mono text-[13px]">{address}</code>
        <button type="button" onClick={copy} className="btn btn-ghost">
          {copied ? "已複製" : "複製"}
        </button>
      </div>
      {pending > 0n && short > 0n && <p className="mt-3.5 text-[13px] text-mut">待入帳的金額未達最低儲值，再轉入 {usd(short.toString())} USDC 就會一併入帳。</p>}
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
    <div className="flex flex-col gap-[18px]">
      {info === null && !error && <p className="text-mut">載入中…</p>}
      {info && !cfg && <p className="card p-4 text-mut">儲值功能尚未開放。</p>}

      {cfg && (
        <>
          {testnet && (
            <p className="note bg-warnb">
              目前連接的是 Solana 測試網（{cfg.cluster}）。<strong>請勿轉入真實資產</strong>，只接受這個環境的測試 USDC。
            </p>
          )}
          {cfg.paused && (
            <p className="note bg-badb" role="status">
              入帳目前暫停中。已轉入的資金不會遺失，恢復後會自動入帳。
            </p>
          )}
          <div className="flex flex-wrap gap-4">
            {vault?.ready && vault.usdcAddress ? (
              <AddressCard address={vault.usdcAddress} pendingMicro={vault.pendingUsdcMicro} minMicro={cfg.minDepositMicro} />
            ) : (
              <div className="card min-w-0 flex-[2_1_480px] p-5">
                <h2 className="text-[15px] font-[650]">你的 USDC 入金位址</h2>
                {vault ? (
                  <p className="mt-2 text-mut" role="status">
                    正在鏈上建立你的入金位址，通常不到一分鐘…
                  </p>
                ) : (
                  <>
                    <p className="mb-3.5 mt-2 text-mut">每個帳號有一個專屬的入金位址，建立後可以重複使用。</p>
                    <button type="button" onClick={request} disabled={requesting} className="btn">
                      {requesting ? "處理中…" : "取得入金位址"}
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="card min-w-0 flex-[1_1_320px] p-5">
              <h2 className="mb-2.5 text-[15px] font-[650]">儲值規則</h2>
              <ul className="m-0 flex list-disc flex-col gap-2 pl-5 text-mut">
                <li>
                  只接受 <strong className="text-ink">Solana</strong> 上的 <strong className="text-ink">USDC</strong>。從其他鏈或以其他代幣轉入，資產無法找回。
                </li>
                <li>最低儲值 {usd(cfg.minDepositMicro)} USDC，未達的金額會累積。</li>
                <li>手續費 {cfg.feeBps / 100}%：轉入 100 USDC，入帳 {100 - cfg.feeBps / 100} USD 額度。</li>
                <li>鏈上最終確認後入帳，通常一到兩分鐘。</li>
                <li>額度不可退款、不可提領。</li>
              </ul>
            </div>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}

      {info && cfg && info.deposits.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-[15px] font-[650]">入金紀錄</h2>
          <div className="card hidden overflow-x-auto md:block">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col">時間</th>
                  <th scope="col" className="r">轉入（USDC）</th>
                  <th scope="col" className="r">手續費</th>
                  <th scope="col" className="r">入帳額度</th>
                  <th scope="col">交易</th>
                </tr>
              </thead>
              <tbody>
                {info.deposits.map((d) => (
                  <tr key={d.id}>
                    <th scope="row">{when(d.createdAt)}</th>
                    <td className="r">{usd(d.grossMicro)}</td>
                    <td className="r">{usd(d.feeMicro)}</td>
                    <td className="r">${usd(d.creditMicro)}</td>
                    <td>
                      <a href={explorer(d.txSignature, cfg.cluster)} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                        {d.txSignature.slice(0, 8)}…
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card md:hidden">
            {info.deposits.map((d, i) => (
              <dl key={d.id} className={`m-0 flex flex-col gap-1.5 px-3.5 py-3 ${i ? "border-t border-line" : ""}`}>
                <dt className="font-[650]">{when(d.createdAt)}</dt>
                <Line label="轉入（USDC）" value={usd(d.grossMicro)} />
                <Line label="手續費" value={usd(d.feeMicro)} />
                <Line label="入帳額度" value={`$${usd(d.creditMicro)}`} />
                <Line
                  label="交易"
                  value={
                    <a href={explorer(d.txSignature, cfg.cluster)} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                      {d.txSignature.slice(0, 8)}…
                    </a>
                  }
                />
              </dl>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-mut">{label}</span>
      <dd className="m-0 text-right tabular-nums">{value}</dd>
    </div>
  );
}
