import { listInternalKeys, recentInternalKeyEvents, monthCostBySource, usageByModel, usageDaily } from "@aihub/db";
import type { Metadata } from "next";
import { InternalKeysPanel } from "@/components/InternalKeysPanel";
import { Bars, DataTable, Mono, Section, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { daysAgoStart, fmtTime, monthStart } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "內部服務金鑰" };

export default async function AdminInternal() {
  await requireAdminPage();
  const since = daysAgoStart(6);
  const [keys, month, daily, byModel, events] = await Promise.all([
    listInternalKeys(db()),
    monthCostBySource(db()),
    usageDaily(db(), { since, source: "internal" }),
    usageByModel(db(), { since: monthStart(), source: "internal" }),
    recentInternalKeyEvents(db()),
  ]);
  const active = keys.filter((k) => !k.disabledAt && !k.pausedAt).length;
  const paused = keys.filter((k) => k.pausedAt).length;
  const labels: Record<string, string> = { create: "建立", pause: "暫停", resume: "恢復", delete: "刪除", set_budget: "修改預算" };
  const total = month.userMicro + month.internalMicro;
  const share = total > 0n ? (Number(month.internalMicro) / Number(total)) * 100 : 0;

  const byDay = new Map(daily.map((d) => [d.day, d]));
  const chart = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(daysAgoStart(6 - i).getTime() + 8 * 3600_000);
    const cost = Number(byDay.get(d.toISOString().slice(0, 10))?.costMicro ?? 0n) / 1_000_000;
    return { label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`, value: cost, display: `$${cost.toFixed(2)}` };
  });

  return (
    <div className="flex min-w-0 flex-col gap-[18px]">
      <InternalKeysPanel
        updatedAt={fmtTime(new Date())}
        metrics={[
          ["已啟用 / 全部", `${num(active)} / ${num(keys.length)}`, `暫停 ${paused} · 永久停用 ${keys.length - active - paused}`],
          ["本月內部成本", usd(month.internalMicro, 2), "USD · 上游原價"],
          ["本月請求", num(month.internalRequests), "台北時間 · 不含閘道拒絕"],
          ["占全站上游成本", `${share.toFixed(1)}%`, `使用者成本 ${usd(month.userMicro, 2)}`],
        ]}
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
          pausedAt: k.pausedAt ? fmtTime(k.pausedAt) : null,
          recent: k.recent,
          previous: k.previous,
          rejected: k.rejected,
          pausedRejects: k.pausedRejects,
          lastReject: k.lastReject,
          knowledge: k.knowledge,
        }))}
      />
      <details className="card min-w-0 px-4 sm:px-6">
        <summary className="cursor-pointer py-4 font-semibold text-mut">操作與排查紀錄 · 各最近 20 筆</summary>
        <div className="grid min-w-0 gap-4 pb-5">
          <Section title="拒絕請求">
            <DataTable columns={[{ label: "時間" }, { label: "金鑰" }, { label: "HTTP" }, { label: "請求 ID" }]}
              rows={events.rejections.map((e) => [fmtTime(e.createdAt), `${e.name} · ${e.prefix}…`, e.status, <code key="id" className="select-all break-all">{e.requestId}</code>])}
              empty="尚無拒絕紀錄。" />
          </Section>
          <Section title="管理操作">
            <DataTable columns={[{ label: "時間" }, { label: "金鑰" }, { label: "操作" }, { label: "管理者" }]}
              rows={events.actions.map((e) => [fmtTime(e.createdAt), `${e.name} · ${e.prefix}…`, labels[e.action] ?? e.action, <code key="actor" className="break-all">{e.actor}</code>])}
              empty="尚無操作紀錄。" />
          </Section>
        </div>
      </details>
      <details className="card min-w-0 px-4 sm:px-6">
        <summary className="cursor-pointer py-4 font-semibold text-mut">用量分析 · 近 7 日成本與本月模型用量</summary>
        <div className="flex flex-wrap gap-4 pb-5">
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
      </details>
      <details className="card px-4 sm:px-6">
        <summary className="cursor-pointer py-4 font-semibold text-mut">計費與知識經驗保存規則</summary>
        <p className="pb-4 text-mut">內部服務不需儲值，與使用者用量分開計算。成功的推論會保存為知識經驗，可由管理者逐把下載。每月預算依台北時間重算，留空代表不限額。手動暫停不會因跨月解除。</p>
      </details>
    </div>
  );
}
