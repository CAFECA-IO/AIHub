import { countLedger, depositReconciliation, listAllDeposits, listChainState, listLedger, listPendingVaults, type LedgerFilter, type LedgerType } from "@aihub/db";
import type { Metadata } from "next";
import { AccountLink, Dl, Pager, Select, one, pageOf } from "@/components/admin";
import { LEDGER_TYPE, signedUsd } from "@/components/ledger";
import { Chip, DataTable, Kpi, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { fmtTime } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "入金與帳本" };
const PAGE_SIZE = 50;
const usdc = (micro: bigint) => (Number(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const cut = (a: string) => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a);
const explorer = (sig: string, cluster: string) => `https://explorer.solana.com/tx/${sig}${cluster === "mainnet-beta" ? "" : `?cluster=${encodeURIComponent(cluster)}`}`;

interface Snapshot {
  cluster?: string;
  program?: string;
  treasury?: string;
  mint?: string;
  minSweepMicro?: string;
  paused?: boolean;
}

export default async function AdminLedger({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const filter: LedgerFilter = {};
  if (one(sp, "type") in LEDGER_TYPE) filter.type = one(sp, "type") as LedgerType;
  if (/^0x[0-9a-fA-F]{40}$/.test(one(sp, "account"))) filter.account = one(sp, "account").toLowerCase();
  const page = pageOf(sp.page);

  const [chain, recon, pending, recent, total, entries] = await Promise.all([
    listChainState(db()),
    depositReconciliation(db()),
    listPendingVaults(db()),
    listAllDeposits(db(), 10),
    countLedger(db(), filter),
    listLedger(db(), filter, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
  ]);
  const state = new Map(chain.map((c) => [c.key, c]));
  const cfgRow = state.get("deposit_config");
  const cfg = cfgRow ? (JSON.parse(cfgRow.value) as Snapshot) : null;
  const cluster = cfg?.cluster ?? "devnet";
  const program = cfg?.program ?? state.get("deposit_program")?.value;
  const min = cfg?.minSweepMicro ? BigInt(cfg.minSweepMicro) : null;
  const href = (p: number) => `/admin/ledger?${new URLSearchParams(Object.entries({ type: filter.type ?? "", account: filter.account ?? "", page: String(p) }).filter(([, v]) => v)).toString()}`;

  return (
    <>
      <PageHeader title="入金與帳本" sub="鏈上入金的狀態，以及只增不改的帳本分錄。" />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-4">
          <div className="card min-w-0 flex-[1_1_340px] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
              <h2 className="m-0 text-[15px] font-[650]">鏈上設定</h2>
              {cfg ? <Chip kind={cfg.paused ? "warn" : "ok"}>{cfg.paused ? "已暫停" : "運作中"}</Chip> : <Chip>未設定</Chip>}
            </div>
            {cfg ? (
              <Dl
                rows={[
                  ["網路", `Solana ${cluster}`],
                  ["入金程式", program ? <Mono>{cut(program)}</Mono> : "—"],
                  ["金庫錢包", cfg.treasury ? <Mono>{cut(cfg.treasury)}</Mono> : "—"],
                  ["接受的代幣", cfg.mint ? <Mono>{cut(cfg.mint)}</Mono> : "USDC"],
                  ["最低歸集金額", min === null ? "—" : `${usdc(min)} USDC`],
                  ["設定更新時間", cfgRow ? fmtTime(cfgRow.updatedAt) : "—"],
                ]}
              />
            ) : (
              <p className="m-0 text-mut">chain-worker 尚未寫入鏈上設定。請確認入金相關的環境變數已設定。</p>
            )}
            <p className="mb-0 mt-4 text-xs text-mut">暫停、變更金庫等操作不在後臺進行，需以管理金鑰離線執行。</p>
          </div>
          <div className="flex min-w-0 flex-[2_1_460px] flex-col gap-4">
            <div className="flex flex-wrap gap-3">
              <Kpi label="累計入金" value={usd(recon.deposited.grossMicro, 2)} sub={`${num(recon.deposited.count)} 筆，手續費 ${usd(recon.deposited.feeMicro, 2)}`} />
              <Kpi label="入金紀錄與帳本" value={recon.consistent ? "一致" : "不一致"} sub={recon.consistent ? "入金與手續費的總額相符" : `帳本入金 ${usd(recon.ledger.grossMicro, 2)}、手續費 ${usd(recon.ledger.feeMicro, 2)}`} />
            </div>
            <Section title="待入帳的入金位址">
              <DataTable
                columns={[{ label: "帳號" }, { label: "已到帳", align: "right" }, { label: "還差", align: "right" }, { label: "最後檢查" }]}
                rows={pending.map((v) => [<AccountLink key="a" account={v.account} />, usdc(v.pendingUsdcMicro), min !== null && min > v.pendingUsdcMicro ? usdc(min - v.pendingUsdcMicro) : "—", v.checkedAt ? fmtTime(v.checkedAt) : "—"])}
                empty="沒有待入帳的餘額。"
              />
            </Section>
          </div>
        </div>

        <Section title="最近的入金">
          <DataTable
            minWidth={820}
            columns={[{ label: "時間" }, { label: "帳號" }, { label: "轉入（USDC）", align: "right" }, { label: "手續費", align: "right" }, { label: "入帳額度", align: "right" }, { label: "交易" }]}
            rows={recent.map((d) => [
              fmtTime(d.createdAt),
              <AccountLink key="a" account={d.account} />,
              usdc(d.grossMicro),
              usdc(d.feeMicro),
              usd(d.creditMicro, 2),
              <a key="t" href={explorer(d.txSignature, cluster)} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                {d.txSignature.slice(0, 8)}…
              </a>,
            ])}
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
              l.note ?? (l.txSignature ? `交易 ${l.txSignature.slice(0, 8)}…` : l.requestId ? `請求 ${l.requestId.slice(0, 8)}…` : ""),
            ])}
            empty="沒有符合條件的分錄。"
          />
          <Pager page={page} totalPages={Math.max(1, Math.ceil(total / PAGE_SIZE))} href={href} />
        </Section>
      </div>
    </>
  );
}
