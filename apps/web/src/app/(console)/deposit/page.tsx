import { listGrants, usablePoints } from "@aihub/db";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CouponRedeem } from "@/components/CouponRedeem";
import { DepositPanel } from "@/components/DepositPanel";
import { Chip, DataTable, Mono, PageHeader, Section, usd } from "@/components/ui";
import { fmtDate, fmtTime } from "@/server/cluster";
import { db } from "@/server/db";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "儲值與優惠券" };

export default async function Deposit() {
  const s = await getSession();
  if (!s) redirect("/");
  const [grants, points] = await Promise.all([listGrants(db(), s.account), usablePoints(db(), s.account)]);
  const now = Date.now();

  return (
    <>
      <PageHeader title="儲值與優惠券" sub="以 BorgChain 的 BOLT 儲值，或輸入優惠券取得額外的使用點數。" />
      <div className="flex flex-col gap-[18px]">
        <DepositPanel />
        <Section title="兌換優惠券">
          <CouponRedeem />
        </Section>
        {grants.length > 0 && (
          <Section title="我的優惠點數" right={<span className="text-[13px] text-mut">可使用 {usd(points.micro, 2)}</span>}>
            <DataTable
              minWidth={820}
              columns={[{ label: "優惠券" }, { label: "兌換時間" }, { label: "獲得", align: "right" }, { label: "已使用", align: "right" }, { label: "剩餘", align: "right" }, { label: "到期日" }, { label: "狀態" }]}
              rows={grants.map((g) => {
                const expired = g.expiresAt !== null && g.expiresAt.getTime() <= now;
                const left = g.amountMicro - g.usedMicro - (g.expiredMicro ?? 0n);
                const lost = g.expiredMicro ?? (expired ? left : 0n);
                const status = expired ? (lost > 0n ? <Chip kind="bad">已過期，{usd(lost, 2)} 失效</Chip> : <Chip>已過期</Chip>) : left <= 0n ? <Chip>已用完</Chip> : <Chip kind="ok">可使用</Chip>;
                return [<Mono key="c">{g.code}</Mono>, fmtTime(g.createdAt), usd(g.amountMicro, 2), usd(g.usedMicro, 2), expired ? usd(0n, 2) : usd(left, 2), g.expiresAt ? fmtDate(g.expiresAt) : "不會到期", status];
              })}
            />
          </Section>
        )}
      </div>
    </>
  );
}
