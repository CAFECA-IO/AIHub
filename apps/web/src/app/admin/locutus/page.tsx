import { locutusCapacity, locutusDiagnostics } from "@aihub/providers";
import { listLocutusNodesWithStats, getProvider, recentLocutusReceipts, recentLocutusTimings } from "@aihub/db";
import type { Metadata } from "next";
import { short } from "@/components/admin";
import { LocutusTimings } from "@/components/LocutusTimings";
import { LocutusPanel } from "@/components/LocutusPanel";
import { Chip, DataTable, Mono, num } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { fmtTime } from "@/server/cluster";
import { db } from "@/server/db";
import { publicOrigin } from "@/server/env";
import { SupplySummary, sourceStatus } from "@/components/LocutusCatalog";
import { liveSupply } from "@/server/locutus";

export const metadata: Metadata = { title: "Locutus 節點" };

function hubName(): string {
  if (process.env.LOCUTUS_HUB_NAME) return process.env.LOCUTUS_HUB_NAME;
  try {
    return new URL(publicOrigin()).hostname;
  } catch {
    return "（對外網址的主機名稱）";
  }
}

export default async function AdminLocutus() {
  await requireAdminPage();
  const registered = listLocutusNodesWithStats(db());
  const [nodes, provider, receipts, rows] = await Promise.all([registered, getProvider(db(), "locutus"), recentLocutusReceipts(db(), 20), recentLocutusTimings(db())]);
  const data = await liveSupply(Boolean(provider?.enabled), registered);
  const { hub, online } = data;
  const names = new Map(nodes.map((n) => [n.address, n.name]));

  return (
    <div className="flex min-w-0 flex-col gap-[18px]">
      <LocutusPanel
        providerEnabled={provider?.enabled ?? null}
        hubName={hubName()}
        updatedAt={data.updatedAt}
        summary={<SupplySummary data={data} />}
        performance={<LocutusTimings data={data} rows={rows} names={names} />}
        nodes={nodes.map((n) => {
          const live = n.enabled ? online.get(n.address) : undefined;
          return {
            address: n.address,
            reported: live?.reportedAt
              ? fmtTime(new Date(live.reportedAt))
              : live?.reportedAt === null && live.models.some((m) => m.state === "loading")
                ? "等待首次回報"
                : "僅連線宣告",
            models: live
              ? data.supply
                  .filter((g) => g.sources.some((x) => x.node.address === n.address))
                  .map((g) => {
                    const report = g.sources.find((x) => x.node.address === n.address)!.model;
                    const status = sourceStatus(g, n.address, Boolean(provider?.enabled));
                    return { id: "locutus/" + g.id, status, starting: report.state === "loading" && !!report.startup, engineVersion: report.engineVersion, test: g.test, ...locutusDiagnostics(report), mismatch: report.state !== "expired" && report.issue === "id_mismatch" };
                  })
              : [],
            name: n.name,
            enabled: n.enabled,
            online: hub.ok ? Boolean(live) : null,
            agent: live?.agent ?? n.agent,
            queue: live?.queue,
            tokenizer: live?.tokenizer,
            capacity: live ? locutusCapacity([live]) : null,
            lastSeenAt: n.lastSeenAt ? fmtTime(n.lastSeenAt) : null,
            linkedSince: live ? fmtTime(new Date(live.linkedAt)) : null,
            receipts: n.receipts,
            invalidReceipts: n.invalidReceipts,
          };
        })}
      />

      {hub.ok && (
        <details className="card min-w-0 px-4 sm:px-6">
          <summary className="cursor-pointer py-4 font-semibold text-mut">節點事件 · 本次閘道啟動後最近 {hub.events.length} 筆</summary>
          {hub.events.map((e, index) => (
            <div key={index} className="flex flex-wrap gap-x-4 border-t border-line py-3 text-sm [overflow-wrap:anywhere]">
              <span className="text-mut">{fmtTime(new Date(e.at))}</span>
              <strong>{names.get(e.address) ?? short(e.address)}</strong>
              <span>{e.message}</span>
            </div>
          ))}
        </details>
      )}
      <details className="card min-w-0 px-4 sm:px-6">
        <summary className="cursor-pointer py-4 font-semibold text-mut">最近的收據 · {num(receipts.length)} 筆</summary>
        <div className="pb-5">
          <DataTable
            columns={[
              { label: "時間" },
              { label: "節點" },
              { label: "模型" },
              { label: "收據的輸入／輸出", align: "right" },
              { label: "計費的輸入／輸出", align: "right" },
              { label: "狀態" },
            ]}
            rows={receipts.map((r) => {
              const differs = r.billedPromptTokens !== null && (r.billedPromptTokens !== r.promptTokens || r.billedCompletionTokens !== r.outputTokens);
              return [
                fmtTime(r.createdAt),
                <span key="n" title={r.nodeAddress}>
                  {names.get(r.nodeAddress) ?? short(r.nodeAddress)}
                </span>,
                <Mono key="m">{r.model}</Mono>,
                `${num(r.promptTokens)} ／ ${num(r.outputTokens)}`,
                r.billedPromptTokens === null ? "—" : `${num(r.billedPromptTokens)} ／ ${num(r.billedCompletionTokens ?? 0)}`,
                !r.valid ? (
                  <Chip key="s" kind="bad" title={r.invalidReason ?? undefined}>
                    無效
                  </Chip>
                ) : differs ? (
                  <Chip key="s" kind="warn" title="收據的 token 數與閘道解析的不同；計費以閘道為準">
                    數量不同
                  </Chip>
                ) : (
                  <Chip key="s" kind="ok">
                    有效
                  </Chip>
                ),
              ];
            })}
            empty="還沒有收據。節點每完成一個請求會簽一張，記錄請求的雜湊、模型與 token 數。"
          />
        </div>
      </details>
    </div>
  );
}
