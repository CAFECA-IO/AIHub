import { DEPOSIT_SNAPSHOT_KEY, parseSnapshot } from "@aihub/borgchain";
import { countLedger, depositReconciliation, listAllDeposits, listChainState, listLedger, type LedgerFilter, type LedgerType } from "@aihub/db";
import type { Metadata } from "next";
import { AccountLink, Dl, Pager, Select, one, pageOf } from "@/components/admin";
import { DepositContractAdmin } from "@/components/DepositContractAdmin";
import { depositAmount, depositTxUrl, rateUsd } from "@/components/deposit-format";
import { LEDGER_TYPE, signedUsd } from "@/components/ledger";
import { Chip, DataTable, Kpi, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { fmtTime } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "入金與帳本" };
const PAGE_SIZE = 50;
const cut = (a: string) => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a);

export default async function AdminLedger({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const filter: LedgerFilter = {};
  if (one(sp, "type") in LEDGER_TYPE) filter.type = one(sp, "type") as LedgerType;
  if (/^0x[0-9a-fA-F]{40}$/.test(one(sp, "account"))) filter.account = one(sp, "account").toLowerCase();
  const page = pageOf(sp.page);

  const chain = await listChainState(db());
  const state = new Map(chain.map((c) => [c.key, c]));
  const cfgRow = state.get(DEPOSIT_SNAPSHOT_KEY);
  const cfg = parseSnapshot(cfgRow?.value ?? null);
  const [recon, recent, total, entries] = await Promise.all([
    depositReconciliation(db(), { contract: cfg?.contract }),
    listAllDeposits(db(), 10),
    countLedger(db(), filter),
    listLedger(db(), filter, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
  ]);
  const rateExpired = cfg ? cfg.usdMicroPerBolt === "0" || cfg.rateValidUntil * 1000 < Date.now() : false;
  const address = (a: string) => {
    const url = cfg?.explorerUrl ? `${cfg.explorerUrl.replace(/\/+$/, "")}/address/${a}` : null;
    return url ? (
      <a href={url} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
        {cut(a)}
      </a>
    ) : (
      <Mono>{cut(a)}</Mono>
    );
  };
  const href = (p: number) => `/admin/ledger?${new URLSearchParams(Object.entries({ type: filter.type ?? "", account: filter.account ?? "", page: String(p) }).filter(([, v]) => v)).toString()}`;

  return (
    <>
      <PageHeader title="入金與帳本" sub="鏈上入金的狀態，以及只增不改的帳本分錄。" />
      <div className="flex flex-col gap-[18px]">
        <DepositContractAdmin />
        <div className="flex flex-wrap gap-4">
          <div className="card min-w-0 flex-[1_1_340px] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
              <h2 className="m-0 text-[15px] font-[650]">入帳狀態（chain-worker）</h2>
              {!cfg ? <Chip>未設定</Chip> : cfg.halted ? <Chip kind="bad">入帳已停止</Chip> : cfg.paused ? <Chip kind="warn">已暫停</Chip> : rateExpired ? <Chip kind="bad">牌價已過期</Chip> : <Chip kind="ok">運作中</Chip>}
            </div>
            {cfg ? (
              <>
                {cfg.halted && (
                  <p className="note mb-4 bg-badb" role="status">
                    {cfg.halted}
                  </p>
                )}
                <Dl
                  rows={[
                    ["網路", `BorgChain ${cfg.network}（chain id ${cfg.chainId}）`],
                    ["合約", address(cfg.contract)],
                    ["金庫", address(cfg.treasury)],
                    ["管理者", address(cfg.admin)],
                    ["牌價管理者", /^0x0+$/.test(cfg.rateSetter) ? "未指定" : address(cfg.rateSetter)],
                    ["牌價", cfg.usdMicroPerBolt === "0" ? "尚未設定" : `1 BOLT = ${rateUsd(cfg.usdMicroPerBolt)} USD`],
                    ["牌價有效至", cfg.rateValidUntil > 0 ? fmtTime(new Date(cfg.rateValidUntil * 1000)) : "—"],
                    ["最低儲值", usd(BigInt(cfg.minDepositUsdMicro), 2)],
                    ["合約的入金筆數", num(Number(cfg.seq))],
                    ["已處理到的區塊", cfg.cursorBlock === "-1" ? "尚未開始" : num(Number(cfg.cursorBlock))],
                    ["更新時間", cfgRow ? fmtTime(cfgRow.updatedAt) : "—"],
                  ]}
                />
              </>
            ) : (
              <p className="m-0 text-mut">chain-worker 還沒有在讀取入金：先在上方部署入金合約；已部署的話，確認 chain-worker 正在執行、連得上 BorgChain 的 RPC。</p>
            )}
            <p className="mb-0 mt-4 text-xs text-mut">這裡是 chain-worker 最近一輪讀到的狀態，最多落後 20 秒。</p>
          </div>
          <div className="flex min-w-0 flex-[2_1_460px] flex-col gap-4">
            <div className="flex flex-wrap gap-3">
              <Kpi label="累計入金" value={usd(recon.deposited.grossMicro, 2)} sub={`${num(recon.deposited.count)} 筆，手續費 ${usd(recon.deposited.feeMicro, 2)}`} />
              <Kpi label="入金紀錄與帳本" value={recon.consistent ? "一致" : "不一致"} sub={recon.consistent ? "入金與手續費的總額相符" : `帳本入金 ${usd(recon.ledger.grossMicro, 2)}、手續費 ${usd(recon.ledger.feeMicro, 2)}`} />
              {cfg && <Kpi label="合約筆數與入金紀錄" value={recon.chainCount === Number(cfg.seq) ? "一致" : "處理中或不一致"} sub={`合約 ${num(Number(cfg.seq))} 筆，已入帳 ${num(recon.chainCount)} 筆`} />}
            </div>
          </div>
        </div>

        <Section title="最近的入金">
          <DataTable
            minWidth={980}
            columns={[{ label: "時間" }, { label: "帳號" }, { label: "轉入", align: "right" }, { label: "牌價（USD）", align: "right" }, { label: "折算", align: "right" }, { label: "手續費", align: "right" }, { label: "入帳額度", align: "right" }, { label: "交易" }]}
            rows={recent.map((d) => {
              const url = depositTxUrl(d, cfg?.explorerUrl);
              return [
                fmtTime(d.createdAt),
                <AccountLink key="a" account={d.account} />,
                depositAmount(d),
                rateUsd(d.rateMicro),
                usd(d.grossMicro, 2),
                usd(d.feeMicro, 2),
                usd(d.creditMicro, 2),
                url ? (
                  <a key="t" href={url} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                    {d.txHash.slice(0, 10)}…
                  </a>
                ) : (
                  <Mono key="t">{d.txHash.slice(0, 10)}…</Mono>
                ),
              ];
            })}
            empty="還沒有入金。"
          />
        </Section>

        <Section title="帳本分錄" right={<span className="text-xs text-mut">共 {num(total)} 筆{filter.account ? `，帳號 ${filter.account.slice(0, 6)}…${filter.account.slice(-4)}` : ""}</span>}>
          <form method="get" className="card flex flex-wrap items-end gap-3.5 p-4">
            <Select name="type" label="類型" value={filter.type ?? ""} options={[["", "全部類型"], ...Object.entries(LEDGER_TYPE).map(([k, v]): [string, string] => [k, v.label])]} />
            <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-1.5">
              <label htmlFor="f-account" className="label">
                帳號（選填）
              </label>
              <input id="f-account" name="account" defaultValue={filter.account ?? ""} placeholder="0x…" className="input w-full font-mono" />
            </div>
            <button type="submit" className="btn btn-ghost">
              套用
            </button>
          </form>
          <DataTable
            minWidth={880}
            columns={[{ label: "編號" }, { label: "時間" }, { label: "帳號" }, { label: "類型" }, { label: "金額", align: "right" }, { label: "備註" }]}
            rows={entries.map((l) => [
              String(l.id),
              fmtTime(l.createdAt),
              <AccountLink key="a" account={l.account} />,
              <Chip key="t" kind={LEDGER_TYPE[l.type]?.kind ?? "mute"}>
                {LEDGER_TYPE[l.type]?.label ?? l.type}
              </Chip>,
              signedUsd(l.amountMicro),
              l.note ?? (l.txHash ? `交易 ${l.txHash.slice(0, 10)}…` : l.requestId ? `請求 ${l.requestId.slice(0, 8)}…` : ""),
            ])}
            empty="沒有符合條件的分錄。"
          />
          <Pager page={page} totalPages={Math.max(1, Math.ceil(total / PAGE_SIZE))} href={href} />
        </Section>
      </div>
    </>
  );
}
