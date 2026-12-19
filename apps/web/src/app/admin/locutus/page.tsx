import { getProvider, listLocutusNodesWithStats, loadCatalog, recentLocutusReceipts } from "@aihub/db";
import type { Metadata } from "next";
import { short } from "@/components/admin";
import { LocutusPanel } from "@/components/LocutusPanel";
import { Chip, DataTable, Kpi, Mono, PageHeader, Section, num } from "@/components/ui";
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
  const [nodes, hub, provider, catalog, receipts] = await Promise.all([listLocutusNodesWithStats(db()), hubStatus(), getProvider(db(), "locutus"), loadCatalog(db()), recentLocutusReceipts(db(), 20)]);
  const online = new Map(hub.ok ? hub.nodes.map((n) => [n.address, n]) : []);
  const registered = new Map(catalog.models.filter((m) => m.providerId === "locutus").map((m) => [m.upstreamId, m]));
  const linked = nodes.filter((n) => n.enabled && online.has(n.address));
  const slots = linked.reduce((a, n) => a + (online.get(n.address)?.slots ?? 0), 0);
  const inFlight = linked.reduce((a, n) => {
    const live = online.get(n.address)!;
    return a + Math.min(live.inFlight, live.slots);
  }, 0);
  const queued = linked.reduce((a, n) => a + online.get(n.address)!.inFlight, 0) - inFlight;
  const invalid = nodes.reduce((a, n) => a + n.invalidReceipts, 0);
  const available = new Set<string>();
  if (provider?.enabled) {
    for (const node of linked) {
      const live = online.get(node.address);
      if (!live?.accepting) continue;
      for (const m of live.models) if (m.formats.includes("openai") && registered.get(m.id)?.enabled) available.add(m.id);
    }
  }
  const names = new Map(nodes.map((n) => [n.address, n.name]));

  return (
    <>
      <PageHeader title="Locutus 節點" sub="自有的地端模型：節點主動連到閘道，閘道把內部服務金鑰的請求派給它。只有登錄在這裡的地址可以接單。" />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-3">
          <Kpi label="連線中的節點" value={hub.ok ? num(linked.length) : "—"} sub={`登錄 ${num(nodes.length)} 個`} />
          <Kpi label="進行中／槽位" value={hub.ok ? `${num(inFlight)} ／ ${num(slots)}` : "—"} sub={hub.ok ? `排隊 ${num(queued)} 筆，每節點上限 3 筆` : "連線狀態不明"} />
          <Kpi label="內部可用模型" value={hub.ok ? num(available.size) : "—"} sub={provider?.enabled ? "供應商已啟用" : "供應商未啟用"} />
          <Kpi label="無效收據" value={num(invalid)} sub="簽章或內容與派出去的請求不符" />
        </div>
        {!hub.ok && (
          <p role="alert" className="note m-0 bg-warnb">
            讀不到節點的連線狀態（{hub.reason}）。下面只顯示登錄資料；登錄與停用仍然可以操作。
          </p>
        )}
        {!provider && (
          <p role="alert" className="note m-0 bg-badb">
            資料庫還沒有 Locutus 供應商，請確認閘道已套用 migration 0019。
          </p>
        )}
        <p className="note m-0 bg-accb">只有內部服務金鑰能在 <code>/v1/models</code> 查到可接單的 Locutus 模型。用量照常記錄，費用為 0。請求會送到節點，請只登錄自營節點。</p>

        <LocutusPanel
          providerEnabled={provider?.enabled ?? false}
          canSync={hub.ok && linked.length > 0 && Boolean(provider)}
          hubName={hubName()}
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
              models: (live?.models ?? []).flatMap((m) => {
                const model = registered.get(m.id);
                if (!live?.accepting || !m.formats.includes("openai") || !available.has(m.id) || !model) return [];
                return [{ id: model.id, context: model.contextWindow, vision: m.vision }];
              }),
              lastSeenAt: n.lastSeenAt ? fmtTime(n.lastSeenAt) : null,
              linkedSince: live ? fmtTime(new Date(live.linkedAt)) : null,
              receipts: n.receipts,
              invalidReceipts: n.invalidReceipts,
            };
          })}
        />

        <Section title="最近的收據">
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
        </Section>
      </div>
    </>
  );
}
