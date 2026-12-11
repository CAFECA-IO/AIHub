import { getUserDetail, listKeysWithSpend, listLedger, listRequests, usablePoints } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Dl } from "@/components/admin";
import { LEDGER_TYPE, signedUsd } from "@/components/ledger";
import { REQUEST_COLUMNS, requestRow } from "@/components/requests";
import { Chip, DataTable, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { UserActions } from "@/components/UserActions";
import { requireAdminPage } from "@/server/admin";
import { fmtDate, fmtTime } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "使用者" };
const date = (d: Date | null) => (d ? d.toLocaleString("zh-TW", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Taipei" }) : "—");

export default async function AdminUser({ params }: { params: Promise<{ account: string }> }) {
  const s = await requireAdminPage();
  const account = (await params).account.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(account)) notFound();
  const u = await getUserDetail(db(), account);
  if (!u) notFound();
  const [keys, ledger, recent, points] = await Promise.all([listKeysWithSpend(db(), account), listLedger(db(), { account }, { limit: 15, offset: 0 }), listRequests(db(), { account, since: new Date(0) }, { limit: 10, offset: 0 }), usablePoints(db(), account)]);

  return (
    <>
      <PageHeader
        title={u.handle ? `@${u.handle}` : "使用者"}
        sub={<span className="break-all font-mono text-[13px]">{u.account}</span>}
        actions={
          <Link href="/admin/users" className="btn btn-ghost">
            回到使用者列表
          </Link>
        }
      />
      <div className="flex flex-col gap-[18px]">
        <div className="card flex flex-wrap gap-8 p-5">
          <div className="min-w-0 flex-[1_1_280px]">
            <Dl
              rows={[
                ["狀態", u.disabledAt ? <Chip kind="bad">已停用 · {date(u.disabledAt)}</Chip> : <Chip kind="ok">啟用中</Chip>],
                ["餘額", usd(u.balanceMicro)],
                ["其中優惠點數", points.micro > 0n ? `${usd(points.micro, 2)}${points.nextExpiry ? `（${fmtDate(points.nextExpiry)} 起到期）` : ""}` : "—"],
                ["累計入金", usd(u.depositedMicro, 2)],
                ["累計花費", `${usd(u.spentMicro)}（${num(u.requests)} 筆請求）`],
                ["金鑰", `${num(u.keys.total)} 把（有效 ${num(u.keys.active)}）`],
                ["建立時間", date(u.createdAt)],
                ["最後登入", date(u.lastLoginAt)],
              ]}
            />
          </div>
          <div className="min-w-0 flex-[1_1_360px]">
            <UserActions account={u.account} disabled={u.disabledAt !== null} isSelf={u.account === s.account.toLowerCase()} />
          </div>
        </div>

        <Section title="有效的金鑰">
          <DataTable
            columns={[{ label: "名稱" }, { label: "金鑰" }, { label: "花費上限", align: "right" }, { label: "已花費", align: "right" }, { label: "最後使用" }]}
            rows={keys.map((k) => [k.name, <Mono key="p">{k.prefix}…</Mono>, k.limitMicro === null ? "不限" : usd(k.limitMicro, 2), usd(k.spentMicro), k.lastUsedAt ? fmtTime(k.lastUsedAt) : "尚未使用"])}
            empty="沒有有效的金鑰。"
          />
        </Section>

        <Section title="最近的帳本分錄" right={<Link href={`/admin/ledger?account=${u.account}`}>查看全部</Link>}>
          <DataTable
            columns={[{ label: "編號" }, { label: "時間" }, { label: "類型" }, { label: "金額", align: "right" }, { label: "備註" }]}
            rows={ledger.map((l) => [String(l.id), fmtTime(l.createdAt), <Chip key="t" kind={LEDGER_TYPE[l.type]?.kind ?? "mute"}>{LEDGER_TYPE[l.type]?.label ?? l.type}</Chip>, signedUsd(l.amountMicro), l.note ?? (l.txSignature ? `交易 ${l.txSignature.slice(0, 8)}…` : l.requestId ? `請求 ${l.requestId.slice(0, 8)}…` : "")])}
            empty="沒有帳本分錄。"
          />
        </Section>

        <Section title="最近的請求">
          <DataTable columns={REQUEST_COLUMNS} rows={recent.map(requestRow)} empty="沒有呼叫紀錄。" />
        </Section>
      </div>
    </>
  );
}
