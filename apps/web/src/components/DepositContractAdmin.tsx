"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useConfirm } from "./ConfirmDialog";
import { rateUsd } from "./deposit-format";

interface State {
  admin: string;
  pendingAdmin: string | null;
  treasury: string;
  pendingTreasury: string | null;
  pendingTreasuryAt: number | null;
  rateSetter: string | null;
  usdMicroPerBolt: string;
  rateValidUntil: number;
  minDepositUsdMicro: string;
  paused: boolean;
  seq: string;
  chainTime: number;
}

interface Status {
  chain: { chainId: number; network: string; rpcUrl: string; explorerUrl: string | null };
  operator: { address: string; balanceWei: string | null; balanceBolt: string | null } | null;
  error: string | null;
  contract: null | { address: string; startBlock: string; deployTx: string; deployedAt: string; deployedBy: string; state: State | null; stateError: string | null };
}

const time = (unix: number) => new Date(unix * 1000).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });
const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-4)}`;
const ONE_BOLT = 10n ** 18n;
/** Info: (20261219 - Luphia) BOLT 數量顯示到小數 6 位（無條件捨去） */
const bolt = (v: string) => {
  const [i, f = ""] = v.split(".");
  const frac = f.slice(0, 6).replace(/0+$/, "");
  return `${Number(i).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
};

export function DepositContractAdmin() {
  const confirm = useConfirm();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rate, setRate] = useState("");
  const [treasury, setTreasury] = useState("");
  const [newAdmin, setNewAdmin] = useState("");

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/deposit-contract");
    const j = (await r.json().catch(() => null)) as Status | null;
    if (!r.ok || !j) throw new Error((j as { error?: { message?: string } } | null)?.error?.message ?? `讀取失敗（${r.status}）`);
    setStatus(j);
    if (j.contract?.state) setRate((v) => v || rateUsd(j.contract!.state!.usdMicroPerBolt).replace(/,/g, ""));
  }, []);

  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
  }, [load]);

  const act = async (action: string, extra: Record<string, unknown> = {}, done?: (j: Record<string, unknown>) => string) => {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const r = await fetch("/api/admin/deposit-contract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
      const j = (await r.json().catch(() => null)) as Record<string, unknown> & { error?: { message?: string } };
      if (!r.ok) throw new Error(j?.error?.message ?? `操作失敗（${r.status}）`);
      setNotice(done ? done(j) : "交易已上鏈。");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const link = (kind: "address" | "tx", v: string): ReactNode => {
    const base = status?.chain.explorerUrl?.replace(/\/+$/, "");
    return base ? (
      <a href={`${base}/${kind}/${v}`} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
        {short(v)}
      </a>
    ) : (
      <code className="font-mono text-[13px]">{short(v)}</code>
    );
  };

  if (!status) {
    return (
      <div className="card p-5">
        <h2 className="m-0 text-[15px] font-[650]">入金合約管理</h2>
        <p className={`mb-0 mt-2 ${error ? "text-bad" : "text-mut"}`} role={error ? "alert" : undefined}>
          {error ?? "讀取鏈上狀態…"}
        </p>
      </div>
    );
  }

  const op = status.operator;
  const c = status.contract;
  const st = c?.state ?? null;
  const isOp = (a: string | null | undefined) => Boolean(op && a && a === op.address);
  const opIsAdmin = isOp(st?.admin);
  const balance = op?.balanceWei ? BigInt(op.balanceWei) : null;
  const who = (a: string) => (isOp(a) ? <span>系統金鑰（{link("address", a)}）</span> : link("address", a));

  const deploy = async (replace: boolean) => {
    const ok = await confirm({
      title: replace ? "重新部署入金合約？" : "部署入金合約？",
      body: replace
        ? "部署一個新的合約並改用它；chain-worker 改讀新合約，舊合約不再入帳。只在測試網換創世、或舊合約不能用時這麼做。"
        : "以系統金鑰部署：系統金鑰同時是管理者、金庫與牌價管理者；最低儲值 100 USD、牌價 1 BOLT = 0.1 USD，有效 7 天。部署後 chain-worker 自動開始讀取入金。",
      confirmLabel: replace ? "重新部署" : "部署",
      danger: replace,
    });
    if (ok) void act("deploy", { replace }, (j) => (j.rateError ? `合約已部署（${String(j.address)}），但牌價設定失敗：${String(j.rateError)}` : `合約已部署：${String(j.address)}。`));
  };

  const submitRate = async (e: FormEvent) => {
    e.preventDefault();
    if (!(await confirm({ title: `把牌價設為 1 BOLT = ${rate} USD？`, body: "有效期限延長為 7 天。單次最多調整 ±20%；牌價不變只會延長有效期限。", confirmLabel: "更新牌價" }))) return;
    void act("set_rate", { rateUsd: rate }, () => "牌價已更新。");
  };
  const submitTreasury = async (e: FormEvent) => {
    e.preventDefault();
    if (!(await confirm({ title: "變更金庫？", body: `新的金庫 ${treasury}。提出後要等 48 小時才能套用；套用前入金仍進舊金庫。系統會先確認這個位址收得下 BOLT。`, confirmLabel: "提出變更" }))) return;
    void act("propose_treasury", { address: treasury }, () => "已提出金庫變更，48 小時後可以套用。");
  };
  const submitAdmin = async (e: FormEvent) => {
    e.preventDefault();
    if (!(await confirm({ title: "移交管理權？", body: `提名 ${newAdmin} 為管理者。對方以自己的帳戶呼叫合約的 acceptAdmin() 後才生效；之後系統金鑰只能在限制內調整牌價，不能再暫停、變更金庫或移交管理權。`, confirmLabel: "提名", danger: true }))) return;
    void act("propose_admin", { address: newAdmin }, () => "已提名，等對方接受。");
  };

  const expired = st ? st.usdMicroPerBolt === "0" || st.chainTime > st.rateValidUntil : false;

  return (
    <div className="card flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-[15px] font-[650]">入金合約管理</h2>
        <span className="text-xs text-mut">
          BorgChain {status.chain.network}（chain id {status.chain.chainId}）
        </span>
      </div>

      {status.error && (
        <p className="note m-0 bg-badb" role="alert">
          {status.error}
        </p>
      )}

      {op && (
        <section className="flex flex-col gap-1.5">
          <h3 className="m-0 text-[13px] font-[650]">系統金鑰</h3>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <code className="break-all font-mono text-[13px]">{op.address}</code>
            <span className="tabular-nums">{op.balanceBolt === null ? "餘額讀取失敗" : `${bolt(op.balanceBolt)} BOLT`}</span>
          </div>
          <p className="m-0 text-xs text-mut">
            由主金鑰 AIHUB_SECRET_KEY 導出，不另外保存。部署與管理交易的手續費從這裡付{balance === 0n ? "；目前沒有 BOLT，請先轉一些到這個位址" : ""}。主金鑰換了就會變成另一把金鑰：換主金鑰前，先把金庫與管理權移交出去。
          </p>
        </section>
      )}

      {op && !c && (
        <section className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="m-0 text-mut">還沒有入金合約。部署後使用者與代理就能以 BOLT 儲值。</p>
          <div>
            <button type="button" className="btn" disabled={busy !== null || Boolean(status.error)} onClick={() => deploy(false)}>
              {busy === "deploy" ? "部署中…（等交易上鏈）" : "部署入金合約"}
            </button>
          </div>
        </section>
      )}

      {c && (
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1.5 text-[13px]">
            <dt className="text-mut">合約</dt>
            <dd className="m-0">{link("address", c.address)}</dd>
            <dt className="text-mut">部署</dt>
            <dd className="m-0">
              區塊 {Number(c.startBlock).toLocaleString("en-US")}，{new Date(c.deployedAt).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" })}，交易 {link("tx", c.deployTx)}
            </dd>
            {st && (
              <>
                <dt className="text-mut">管理者</dt>
                <dd className="m-0">{who(st.admin)}</dd>
                <dt className="text-mut">金庫</dt>
                <dd className="m-0">{who(st.treasury)}</dd>
                <dt className="text-mut">牌價管理者</dt>
                <dd className="m-0">{st.rateSetter ? who(st.rateSetter) : "未指定"}</dd>
                <dt className="text-mut">牌價</dt>
                <dd className={`m-0 ${expired ? "text-bad" : ""}`}>
                  {st.usdMicroPerBolt === "0" ? "尚未設定" : `1 BOLT = ${rateUsd(st.usdMicroPerBolt)} USD，${expired ? "已於" : "有效至"} ${time(st.rateValidUntil)}${expired ? " 過期" : ""}`}
                </dd>
                <dt className="text-mut">入金</dt>
                <dd className="m-0">
                  {st.paused ? "已暫停" : "開放中"}，合約累計 {Number(st.seq).toLocaleString("en-US")} 筆
                </dd>
              </>
            )}
          </dl>
          {c.stateError && (
            <p className="note m-0 bg-badb" role="alert">
              {c.stateError}
            </p>
          )}

          {st && op && (
            <div className="flex flex-col gap-4">
              {(opIsAdmin || isOp(st.rateSetter)) && (
                <form onSubmit={submitRate} className="flex flex-wrap items-end gap-2.5">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="dc-rate" className="label">
                      牌價（1 BOLT 折合多少 USD）
                    </label>
                    <input id="dc-rate" className="input w-[150px] tabular-nums" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.trim())} />
                  </div>
                  <button type="submit" className="btn" disabled={busy !== null || !/^\d+(\.\d{1,6})?$/.test(rate)}>
                    {busy === "set_rate" ? "送出中…" : "更新牌價並延長 7 天"}
                  </button>
                  <span className="basis-full text-xs text-mut">單次最多調整 ±20%{opIsAdmin ? "" : "，且兩次調整數值至少相隔一天（系統金鑰只是牌價管理者）"}。牌價到期後入金交易會全部失敗，至少每週更新一次。</span>
                </form>
              )}

              {opIsAdmin && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={st.paused ? "btn" : "btn btn-danger"} disabled={busy !== null} onClick={async () => {
                    if (!st.paused && !(await confirm({ title: "暫停入金？", body: "暫停期間送出的入金交易會失敗，BOLT 留在付款者手上。", confirmLabel: "暫停", danger: true }))) return;
                    void act(st.paused ? "resume" : "pause", {}, () => (st.paused ? "已恢復入金。" : "已暫停入金。"));
                  }}>
                    {st.paused ? "恢復入金" : "暫停入金"}
                  </button>
                </div>
              )}

              {opIsAdmin && (
                <div className="flex flex-col gap-2">
                  <h3 className="m-0 text-[13px] font-[650]">金庫</h3>
                  {st.pendingTreasury ? (
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span>
                        待生效：{link("address", st.pendingTreasury)}，{st.pendingTreasuryAt && st.chainTime >= st.pendingTreasuryAt ? "已可以套用" : `${time(st.pendingTreasuryAt ?? 0)} 之後可以套用`}
                      </span>
                      <button type="button" className="btn btn-sm" disabled={busy !== null || !st.pendingTreasuryAt || st.chainTime < st.pendingTreasuryAt} onClick={() => act("apply_treasury", {}, () => "金庫已變更。")}>
                        套用
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => act("cancel_treasury", {}, () => "已取消金庫變更。")}>
                        取消
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={submitTreasury} className="flex flex-wrap items-end gap-2.5">
                      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1.5">
                        <label htmlFor="dc-treasury" className="label">
                          新的金庫位址（例如 CAFECA 的帳戶）
                        </label>
                        <input id="dc-treasury" className="input font-mono" placeholder="0x…" value={treasury} onChange={(e) => setTreasury(e.target.value.trim())} />
                      </div>
                      <button type="submit" className="btn" disabled={busy !== null || !/^0x[0-9a-fA-F]{40}$/.test(treasury)}>
                        提出變更（48 小時後生效）
                      </button>
                    </form>
                  )}
                </div>
              )}

              {!isOp(st.treasury) && balance !== null && balance > ONE_BOLT && (
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-mut">系統金鑰還有 {bolt(op.balanceBolt ?? "0")} BOLT（金庫原本是系統金鑰時收到的入金）。</span>
                  <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={async () => {
                    if (!(await confirm({ title: "把 BOLT 轉到金庫？", body: `轉到目前的金庫 ${st.treasury}，留下 1 BOLT 付手續費。只能轉到合約的金庫。`, confirmLabel: "轉出" }))) return;
                    void act("sweep", {}, (j) => `已轉出 ${String(j.amountBolt)} BOLT 到金庫。`);
                  }}>
                    轉到金庫
                  </button>
                </div>
              )}

              {opIsAdmin && (
                <div className="flex flex-col gap-2">
                  <h3 className="m-0 text-[13px] font-[650]">管理權</h3>
                  {st.pendingAdmin ? (
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span>已提名 {link("address", st.pendingAdmin)}，等對方以自己的帳戶呼叫合約的 acceptAdmin()。</span>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => act("cancel_admin", {}, () => "已取消提名。")}>
                        取消提名
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={submitAdmin} className="flex flex-wrap items-end gap-2.5">
                      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1.5">
                        <label htmlFor="dc-admin" className="label">
                          新的管理者（例如 CAFECA 的帳戶）
                        </label>
                        <input id="dc-admin" className="input font-mono" placeholder="0x…" value={newAdmin} onChange={(e) => setNewAdmin(e.target.value.trim())} />
                      </div>
                      <button type="submit" className="btn btn-ghost" disabled={busy !== null || !/^0x[0-9a-fA-F]{40}$/.test(newAdmin)}>
                        提名
                      </button>
                    </form>
                  )}
                </div>
              )}
              {!opIsAdmin && <p className="m-0 text-xs text-mut">管理權已移交，暫停、變更金庫與移交管理權由管理者的帳戶直接對合約操作。</p>}
            </div>
          )}

          {op && (
            <div className="border-t border-line pt-3">
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null || Boolean(status.error)} onClick={() => deploy(true)}>
                {busy === "deploy" ? "部署中…" : "重新部署合約"}
              </button>
              <span className="ml-2.5 text-xs text-mut">測試網換創世、或舊合約不能用時使用。</span>
            </div>
          )}
        </section>
      )}

      {notice && (
        <p className="m-0 text-ok" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="m-0 text-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
