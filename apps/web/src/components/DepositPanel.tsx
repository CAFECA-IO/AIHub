"use client";

import { encodeDeposit, formatBolt, usdMicroForWei, weiForUsdMicro } from "@aihub/borgchain";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { depositAmount, depositTxUrl, rateUsd } from "./deposit-format";

interface DepositConfig {
  network: string;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string | null;
  contract: `0x${string}`;
  usdMicroPerBolt: string;
  rateValidUntil: number;
  minDepositUsdMicro: string;
  paused: boolean;
  halted: boolean;
  feeBps: number;
}

interface DepositInfo {
  account: `0x${string}`;
  config: DepositConfig | null;
  deposits: { id: string; chain: string; symbol: string; amountRaw: string; rateMicro: string; grossMicro: string; feeMicro: string; creditMicro: string; txHash: string; createdAt: string }[];
}

const usd = (micro: string | bigint) => (Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const when = (iso: string) => new Date(iso).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });
const until = (unix: number) => new Date(unix * 1000).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });

function Copy({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button type="button" onClick={copy} className="btn btn-ghost shrink-0" aria-label={`複製${label}`}>
      {copied ? "已複製" : "複製"}
    </button>
  );
}

function Field({ label, value, copyable = true }: { label: string; value: string; copyable?: boolean }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="label">{label}</span>
      <div className="flex flex-wrap items-center gap-2.5">
        <code className="min-w-0 flex-[1_1_260px] break-all rounded-lg bg-mutb px-3.5 py-2.5 font-mono text-[13px]">{value}</code>
        {copyable && <Copy value={value} label={label} />}
      </div>
    </div>
  );
}

/** 輸入想儲值的美元金額，算出要付的 BOLT 與交易內容 */
function PayCard({ cfg, account }: { cfg: DepositConfig; account: `0x${string}` }) {
  const rate = BigInt(cfg.usdMicroPerBolt);
  const min = BigInt(cfg.minDepositUsdMicro);
  const [amount, setAmount] = useState(() => String(Number(min) / 1_000_000));

  const q = useMemo(() => {
    if (rate === 0n || !/^\d+(\.\d{1,6})?$/.test(amount)) return null;
    const [int, frac = ""] = amount.split(".");
    const wantMicro = BigInt(int!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
    const wei = weiForUsdMicro(wantMicro, rate);
    const gross = usdMicroForWei(wei, rate);
    const fee = (gross * BigInt(cfg.feeBps)) / 10_000n;
    return { wantMicro, wei, gross, fee, credit: gross - fee, data: encodeDeposit(account, wantMicro) };
  }, [amount, rate, cfg.feeBps, account]);

  const tooLow = q !== null && q.wantMicro < min;

  return (
    <div className="card min-w-0 flex-[2_1_480px] p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-[650]">以 BOLT 儲值</h2>
        <span className="text-[13px] text-mut">
          牌價 1 BOLT = {rateUsd(rate)} USD，有效至 {until(cfg.rateValidUntil)}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3.5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="dep-usd" className="label">
            儲值金額（USD）
          </label>
          <input id="dep-usd" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.trim())} className="input w-[160px] tabular-nums" aria-describedby="dep-usd-help" />
        </div>
        {q && !tooLow && (
          <dl className="m-0 flex flex-wrap gap-x-6 gap-y-1.5 text-[13px]">
            <Stat label="要付的 BOLT" value={formatBolt(q.wei)} />
            <Stat label={`手續費 ${cfg.feeBps / 100}%`} value={`$${usd(q.fee)}`} />
            <Stat label="入帳額度" value={`$${usd(q.credit)}`} />
          </dl>
        )}
      </div>
      <p id="dep-usd-help" className={`mb-0 mt-2 text-[13px] ${tooLow || !q ? "text-bad" : "text-mut"}`} role={tooLow || !q ? "alert" : undefined}>
        {!q ? "請輸入金額，最多 6 位小數。" : tooLow ? `最低儲值 ${usd(min)} USD。` : "金額是內扣手續費前的數字。"}
      </p>

      {q && !tooLow && (
        <div className="mt-5 flex flex-col gap-3.5 border-t border-line pt-4">
          <p className="m-0 text-mut">
            從任何 BorgChain 錢包或程式送出下面這筆交易。額度會記在你的帳號，不看是哪個地址付款；交易定案後入帳，通常不到一分鐘。
          </p>
          <Field label="合約位址（to）" value={cfg.contract} />
          <Field label="金額（value，單位 wei）" value={q.wei.toString()} />
          <Field label="資料（data）：deposit(你的帳號, 最低折算金額)" value={q.data} />
          <p className="m-0 text-[13px] text-mut">
            chain id {cfg.chainId}，RPC <code className="break-all font-mono">{cfg.rpcUrl}</code>。資料裡已填入你的帳號 <code className="break-all font-mono">{account}</code>，以及這次報價的最低折算金額：交易上鏈前牌價被調低時，交易會失敗而不是少拿額度。
          </p>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-mut">{label}</dt>
      <dd className="m-0 text-[15px] font-[650] tabular-nums">{value}</dd>
    </div>
  );
}

export function DepositPanel() {
  const [info, setInfo] = useState<DepositInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    // 每 20 秒更新牌價與入金紀錄
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [load]);

  const cfg = info?.config;
  const expired = cfg ? cfg.usdMicroPerBolt === "0" || cfg.rateValidUntil * 1000 < Date.now() : false;
  const blocked = cfg ? cfg.paused || expired : false;

  return (
    <div className="flex flex-col gap-[18px]">
      {info === null && !error && <p className="text-mut">載入中…</p>}
      {info && !cfg && <p className="card p-4 text-mut">儲值功能尚未開放。</p>}

      {info && cfg && (
        <>
          {cfg.network !== "mainnet" && <p className="note bg-warnb">目前使用 BorgChain 的{cfg.network === "testnet" ? "測試網" : ` ${cfg.network}`}（chain id {cfg.chainId}）。請確認錢包連接的是同一條鏈。</p>}
          {cfg.paused && (
            <p className="note bg-badb" role="status">
              入金目前暫停中，這時送出的入金交易會失敗，BOLT 會留在你的錢包。
            </p>
          )}
          {!cfg.paused && expired && (
            <p className="note bg-badb" role="status">
              牌價已過期，等待管理者更新。這時送出的入金交易會失敗，BOLT 會留在你的錢包。
            </p>
          )}
          {cfg.halted && (
            <p className="note bg-warnb" role="status">
              入帳暫時停止，管理者正在處理。已經成功的入金交易不會遺失，恢復後會自動入帳。
            </p>
          )}
          <div className="flex flex-wrap gap-4">
            {blocked ? (
              <div className="card min-w-0 flex-[2_1_480px] p-5">
                <h2 className="text-[15px] font-[650]">以 BOLT 儲值</h2>
                <p className="mb-0 mt-2 text-mut">目前無法入金，請稍後再試。</p>
              </div>
            ) : (
              <PayCard cfg={cfg} account={info.account} />
            )}
            <div className="card min-w-0 flex-[1_1_320px] p-5">
              <h2 className="mb-2.5 text-[15px] font-[650]">儲值規則</h2>
              <ul className="m-0 flex list-disc flex-col gap-2 pl-5 text-mut">
                <li>
                  只接受 <strong className="text-ink">BorgChain</strong> 的原生幣 <strong className="text-ink">BOLT</strong>，依交易上鏈當下的牌價折算成美元額度。
                </li>
                <li>最低儲值折合 {usd(cfg.minDepositUsdMicro)} USD；不足的交易會失敗，BOLT 留在你的錢包。</li>
                <li>手續費 {cfg.feeBps / 100}%：折合 100 USD 的 BOLT，入帳 {100 - cfg.feeBps / 100} USD 額度。</li>
                <li>
                  <strong className="text-ink">不要直接轉帳到合約位址</strong>：不帶資料的轉帳會被拒絕。
                </li>
                <li>額度不可退款、不可提領；入帳後 BOLT 的漲跌不影響額度。</li>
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

      {info && info.deposits.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-[15px] font-[650]">入金紀錄</h2>
          <div className="card hidden overflow-x-auto md:block">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col">時間</th>
                  <th scope="col" className="r">轉入</th>
                  <th scope="col" className="r">牌價（USD）</th>
                  <th scope="col" className="r">折算（USD）</th>
                  <th scope="col" className="r">手續費</th>
                  <th scope="col" className="r">入帳額度</th>
                  <th scope="col">交易</th>
                </tr>
              </thead>
              <tbody>
                {info.deposits.map((d) => (
                  <tr key={d.id}>
                    <th scope="row">{when(d.createdAt)}</th>
                    <td className="r">{depositAmount(d)}</td>
                    <td className="r">{rateUsd(d.rateMicro)}</td>
                    <td className="r">{usd(d.grossMicro)}</td>
                    <td className="r">{usd(d.feeMicro)}</td>
                    <td className="r">${usd(d.creditMicro)}</td>
                    <td>
                      <TxLink d={d} explorerUrl={cfg?.explorerUrl} />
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
                <Line label="轉入" value={depositAmount(d)} />
                <Line label="牌價（USD）" value={rateUsd(d.rateMicro)} />
                <Line label="折算（USD）" value={usd(d.grossMicro)} />
                <Line label="手續費" value={usd(d.feeMicro)} />
                <Line label="入帳額度" value={`$${usd(d.creditMicro)}`} />
                <Line label="交易" value={<TxLink d={d} explorerUrl={cfg?.explorerUrl} />} />
              </dl>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function TxLink({ d, explorerUrl }: { d: { chain: string; txHash: string }; explorerUrl: string | null | undefined }) {
  const url = depositTxUrl(d, explorerUrl);
  const short = `${d.txHash.slice(0, 10)}…`;
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
      {short}
    </a>
  ) : (
    <span className="font-mono text-[13px]">{short}</span>
  );
}

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-mut">{label}</span>
      <dd className="m-0 text-right tabular-nums">{value}</dd>
    </div>
  );
}
