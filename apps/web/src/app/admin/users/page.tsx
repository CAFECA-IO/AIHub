import { countUsers, listUsers, type UserListFilter } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { AccountLink, Pager, Select, one, pageOf } from "@/components/admin";
import { Chip, DataTable, PageHeader, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { fmtTime, monthStart } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "使用者" };
const PAGE_SIZE = 50;
const SORTS = { balance: "餘額由高到低", spend: "本月花費由高到低", login: "最後登入" } as const;

export default async function AdminUsers({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const q = one(sp, "q").trim().slice(0, 80);
  const status = one(sp, "status") === "active" || one(sp, "status") === "disabled" ? (one(sp, "status") as "active" | "disabled") : undefined;
  const sort = one(sp, "sort") in SORTS ? (one(sp, "sort") as keyof typeof SORTS) : "balance";
  const page = pageOf(sp.page);
  const filter: UserListFilter = { q: q || undefined, status, sort, monthStart: monthStart() };
  const [total, rows] = await Promise.all([countUsers(db(), filter), listUsers(db(), filter, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  const href = (p: number) => `/admin/users?${new URLSearchParams(Object.entries({ q, status: status ?? "", sort, page: String(p) }).filter(([, v]) => v)).toString()}`;

  return (
    <>
      <PageHeader title="使用者" sub="帳號是 CAFECA 身分地址。點帳號可以查看餘額與用量、手動調整額度、停用帳號。" />
      <div className="flex flex-col gap-[18px]">
        <form method="get" className="card flex flex-wrap items-end gap-3.5 p-4">
          <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
            <label htmlFor="f-q" className="label">
              搜尋
            </label>
            <input id="f-q" name="q" defaultValue={q} maxLength={80} placeholder="帳號地址或代稱" className="input w-full" />
          </div>
          <Select name="status" label="狀態" value={status ?? ""} options={[["", "全部"], ["active", "啟用中"], ["disabled", "已停用"]]} />
          <Select name="sort" label="排序" value={sort} options={Object.entries(SORTS)} />
          <button type="submit" className="btn btn-ghost">
            套用
          </button>
        </form>
        <p className="m-0 text-xs text-mut">共 {num(total)} 個帳號</p>
        <DataTable
          minWidth={900}
          columns={[{ label: "帳號" }, { label: "代稱" }, { label: "餘額", align: "right" }, { label: "本月花費", align: "right" }, { label: "金鑰", align: "right" }, { label: "最後登入" }, { label: "狀態" }, { label: "操作" }]}
          rows={rows.map((u) => [
            <AccountLink key="a" account={u.account} />,
            u.handle ? `@${u.handle}` : "",
            usd(u.balanceMicro, 2),
            usd(u.monthSpendMicro, 2),
            num(u.keys),
            u.lastLoginAt ? fmtTime(u.lastLoginAt) : "從未登入",
            u.disabledAt ? <Chip kind="bad">已停用</Chip> : <Chip kind="ok">啟用中</Chip>,
            <Link key="v" href={`/admin/users/${u.account}`}>
              查看
            </Link>,
          ])}
          empty="沒有符合條件的帳號。"
        />
        <Pager page={page} totalPages={Math.max(1, Math.ceil(total / PAGE_SIZE))} href={href} />
      </div>
    </>
  );
}
