import { listLocutusNodesWithStats, loadCatalog, recentLocutusReceipts } from "@aihub/db";
import type { Metadata } from "next";
import { short } from "@/components/admin";
import { LocutusPanel } from "@/components/LocutusPanel";
import { Chip, DataTable, Mono, num } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { fmtTime } from "@/server/cluster";
import { db } from "@/server/db";
import { publicOrigin } from "@/server/env";
import { hubStatus } from "@/server/locutus";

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
  const [nodes, hub, catalog, receipts] = await Promise.all([listLocutusNodesWithStats(db()), hubStatus(), loadCatalog(db()), recentLocutusReceipts(db(), 20)]);
  const online = new Map(hub.ok ? hub.nodes.map((n) => [n.address, n]) : []);
  const registered = new Map(catalog.models.filter((m) => m.providerId === "locutus").map((m) => [m.upstreamId, m]));
  const provider = catalog.providers.find((p) => p.id === "locutus");
  const linked = nodes.flatMap((n) => {
    const live = online.get(n.address);
    return n.enabled && live ? [live] : [];
  });
  const models = new Map<string, { id: string; context: number | null }>();
  let compatible = false;
  let configured = false;
  for (const live of linked) {
    for (const m of live.models) {
      if (!m.formats.includes("openai")) continue;
      compatible = true;
      const model = registered.get(m.id);
      if (!model?.enabled) continue;
      configured = true;
      if (provider?.enabled && live.accepting) models.set(model.id, { id: model.id, context: model.contextWindow });
    }
  }

  function emptyReason() {
    if (!hub.ok) return `無法確認模型可用性（${hub.reason}）。仍可登錄或停用節點。`;
    if (!provider) return "找不到 Locutus 供應商，請確認已套用 migration 0019。";
    if (!provider.enabled) return "請先啟用 Locutus 供應商。";
    if (!nodes.length) return "請展開「管理節點與同步模型」登錄自營節點。";
    if (!linked.length) return "沒有連線中的節點，請檢查節點開關與服務狀態。";
    if (!compatible) return "節點未提供 Chat Completions 所需的 OpenAI 格式。";
    if (!configured) return "請同步模型，再到「供應商與模型」啟用模型。";
    return "可提供模型的節點佇列已滿，請稍後重新整理。";
  }

  const names = new Map(nodes.map((n) => [n.address, n.name]));

  return (
    <div className="flex min-w-0 flex-col gap-[18px]">
      <LocutusPanel
        providerEnabled={provider?.enabled ?? null}
        hubName={hubName()}
        hubOk={hub.ok}
        updatedAt={fmtTime(new Date())}
        models={[...models.values()]}
        emptyReason={emptyReason()}
        nodes={nodes.map((n) => {
          const live = n.enabled ? online.get(n.address) : undefined;
          return {
            address: n.address,
            name: n.name,
            enabled: n.enabled,
            online: hub.ok ? Boolean(live) : null,
            agent: live?.agent ?? n.agent,
            slots: live?.slots ?? null,
            inFlight: live?.inFlight ?? null,
            lastSeenAt: n.lastSeenAt ? fmtTime(n.lastSeenAt) : null,
            linkedSince: live ? fmtTime(new Date(live.linkedAt)) : null,
            receipts: n.receipts,
            invalidReceipts: n.invalidReceipts,
          };
        })}
      />

      <details className="card min-w-0 px-4 sm:px-6">
        <summary className="cursor-pointer py-4 font-semibold text-mut">最近的收據 · {num(receipts.length)} 筆</summary>
        <div className="pb-5">
          <DataTable
            columns={[{ label: "時間" }, { label: "節點" }, { label: "模型" }, { label: "收據的輸入／輸出", align: "right" }, { label: "計費的輸入／輸出", align: "right" }, { label: "狀態" }]}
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
