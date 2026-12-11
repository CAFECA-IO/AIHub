import { listInternalKeys, monthCostBySource, usageByModel, usageDaily } from "@aihub/db";
import type { Metadata } from "next";
import { InternalKeysPanel } from "@/components/InternalKeysPanel";
import { Bars, DataTable, Kpi, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { daysAgoStart, fmtTime, monthStart } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "內部服務金鑰" };

export default async function AdminInternal() {
  await requireAdminPage();
  const since = daysAgoStart(6);
  const [keys, month, daily, byModel] = await Promise.all([
    listInternalKeys(db()),
    monthCostBySource(db()),
    usageDaily(db(), { since, source: "internal" }),
    usageByModel(db(), { since: monthStart(), source: "internal" }),
  ]);
  const active = keys.filter((k) => !k.disabledAt).length;
  const total = month.userMicro + month.internalMicro;
  const share = total > 0n ? (Number(month.internalMicro) / Number(total)) * 100 : 0;

  const byDay = new Map(daily.map((d) => [d.day, d]));
  const chart = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(daysAgoStart(6 - i).getTime() + 8 * 3600_000);
    const cost = Number(byDay.get(d.toISOString().slice(0, 10))?.costMicro ?? 0n) / 1_000_000;
    return { label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`, value: cost, display: `$${cost.toFixed(2)}` };
  });

  return (
    <>
      <PageHeader title="內部服務金鑰" sub="給公司內部服務使用的 API Key。不需要儲值，成本由平臺負擔，與使用者用量分開計算。" />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-3">
          <Kpi label="啟用中的金鑰" value={num(active)} sub={`共 ${num(keys.length)} 把`} />
          <Kpi label="本月內部成本" value={usd(month.internalMicro, 2)} sub="上游原價，不收手續費" />
          <Kpi label="本月請求" value={num(month.internalRequests)} />
          <Kpi label="占全站上游成本" value={`${share.toFixed(1)}%`} sub={`使用者用量另計 ${usd(month.userMicro, 2)}`} />
        </div>
        <p className="note m-0 bg-accb">
          內部金鑰的呼叫不扣任何使用者的額度，也不計入「用量統計」預設的使用者數字。成功的呼叫一律保存為知識經驗，管理者可以逐把下載。每把金鑰可以設定每月預算（以台北時間的月份計），用完後當月的呼叫回 403，下個月自動恢復。進行中的請求以預扣額計入預算。
        </p>

        <InternalKeysPanel
          keys={keys.map((k) => ({
            id: k.id,
            name: k.name,
            note: k.note,
            prefix: k.prefix,
            budgetMicro: k.budgetMicro?.toString() ?? null,
            monthCostMicro: k.monthCostMicro.toString(),
            monthUsedMicro: k.monthUsedMicro.toString(),
            monthRequests: k.monthRequests,
            lastUsedAt: k.lastUsedAt ? fmtTime(k.lastUsedAt) : null,
            createdAt: fmtTime(k.createdAt),
            disabled: k.disabledAt !== null,
            knowledge: k.knowledge,
          }))}
        />

        <div className="flex flex-wrap gap-4">
          <div className="min-w-0 flex-[1_1_420px]">
            <Section title="近 7 日內部成本（USD）">
              <div className="card p-4">
                <Bars data={chart} label="近 7 日內部成本" />
              </div>
            </Section>
          </div>
          <div className="min-w-0 flex-[1_1_360px]">
            <Section title="依模型（本月）">
              <DataTable columns={[{ label: "模型" }, { label: "請求數", align: "right" }, { label: "成本", align: "right" }]} rows={byModel.map((m) => [<Mono key="m">{m.modelId}</Mono>, num(m.requests), usd(m.costMicro, 2)])} empty="本月還沒有內部請求。" />
            </Section>
          </div>
        </div>
      </div>
    </>
  );
}
