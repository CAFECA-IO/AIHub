import { couponTotals, listCoupons, listRedemptions, type CouponStatus } from "@aihub/db";
import type { Metadata } from "next";
import { AccountLink, Select, one } from "@/components/admin";
import { CouponCreate, DisableCoupon } from "@/components/CouponsPanel";
import { Chip, DataTable, Kpi, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { fmtDate, fmtTime } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "優惠券" };

const STATUS: Record<CouponStatus, [string, "ok" | "mute" | "bad"]> = { active: ["啟用中", "ok"], closed: ["已截止", "mute"], disabled: ["已停用", "bad"] };
const FILTERS = { active: "啟用中", disabled: "已停用", closed: "已截止" } as const;

export default async function AdminCoupons({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const status = one(sp, "status") in FILTERS ? (one(sp, "status") as CouponStatus) : undefined;
  const [all, list, totals, redemptions] = await Promise.all([listCoupons(db()), status ? listCoupons(db(), status) : null, couponTotals(db()), listRedemptions(db(), 50)]);
  const coupons = list ?? all;
  const now = Date.now();

  return (
    <>
      <PageHeader title="優惠券" sub="建立優惠券代碼。使用者輸入後獲得額外的使用點數，點數可以設定使用期限。" />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-3">
          <Kpi label="啟用中的優惠券" value={num(all.filter((c) => c.status === "active").length)} sub={`共 ${num(all.length)} 張`} />
          <Kpi label="已發出的點數" value={usd(totals.issuedMicro, 2)} sub={`兌換 ${num(totals.redemptions)} 次`} />
          <Kpi label="已使用" value={usd(totals.usedMicro, 2)} sub="平臺負擔的上游成本" />
          <Kpi label="尚未使用" value={usd(totals.unusedMicro, 2)} sub="未來可能發生的成本" />
          <Kpi label="已過期失效" value={usd(totals.expiredMicro, 2)} />
        </div>

        <Section title="建立優惠券">
          <CouponCreate />
        </Section>

        <Section
          title="優惠券"
          right={
            <form method="get" className="flex items-end gap-2">
              <Select name="status" label="狀態" value={status ?? ""} options={[["", "全部"], ...Object.entries(FILTERS)]} />
              <button type="submit" className="btn btn-ghost">
                套用
              </button>
            </form>
          }
        >
          <DataTable
            minWidth={980}
            columns={[{ label: "代碼" }, { label: "點數", align: "right" }, { label: "已兌換／上限", align: "right" }, { label: "兌換截止" }, { label: "點數使用期限" }, { label: "備註" }, { label: "狀態" }, { label: "操作" }]}
            rows={coupons.map((c) => [
              <Mono key="c">{c.code}</Mono>,
              usd(c.amountMicro, 2),
              `${num(c.redeemed)}／${c.maxRedemptions === null ? "不限" : num(c.maxRedemptions)}`,
              c.redeemUntil ? fmtDate(c.redeemUntil) : "不設截止",
              c.validDays ? `兌換後 ${c.validDays} 天` : c.expiresAt ? `固定 ${fmtDate(c.expiresAt)}` : "不設期限",
              c.note ?? "",
              <Chip key="s" kind={STATUS[c.status][1]}>
                {STATUS[c.status][0]}
              </Chip>,
              c.disabledAt ? "" : <DisableCoupon key="d" id={c.id} code={c.code} />,
            ])}
            empty={status ? "沒有符合條件的優惠券。" : "還沒有優惠券。"}
          />
        </Section>

        <Section title="兌換紀錄" right={<span className="text-xs text-mut">最近 50 筆</span>}>
          <DataTable
            minWidth={860}
            columns={[{ label: "兌換時間" }, { label: "帳號" }, { label: "優惠券" }, { label: "獲得", align: "right" }, { label: "已使用", align: "right" }, { label: "剩餘", align: "right" }, { label: "到期日" }]}
            rows={redemptions.map((r) => {
              const expired = r.expiresAt !== null && r.expiresAt.getTime() <= now;
              const left = r.amountMicro - r.usedMicro - (r.expiredMicro ?? 0n);
              const lost = r.expiredMicro ?? (expired ? left : 0n);
              return [fmtTime(r.createdAt), <AccountLink key="a" account={r.account} />, <Mono key="c">{r.code}</Mono>, usd(r.amountMicro, 2), usd(r.usedMicro, 2), expired ? `已失效 ${usd(lost, 2)}` : usd(left, 2), r.expiresAt ? fmtDate(r.expiresAt) : "不會到期"];
            })}
            empty="還沒有人兌換。"
          />
        </Section>
      </div>
    </>
  );
}
