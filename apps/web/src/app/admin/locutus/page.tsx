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
  const registered = new Set(catalog.models.filter((m) => m.providerId === "locutus").map((m) => m.upstreamId));
  const linked = nodes.filter((n) => n.enabled && online.has(n.address));
  const slots = linked.reduce((a, n) => a + (online.get(n.address)?.slots ?? 0), 0);
  const inFlight = linked.reduce((a, n) => a + (online.get(n.address)?.inFlight ?? 0), 0);
  const invalid = nodes.reduce((a, n) => a + n.invalidReceipts, 0);
  const open = catalog.models.filter((m) => m.providerId === "locutus" && m.enabled).length;
  const names = new Map(nodes.map((n) => [n.address, n.name]));

  return (
    <>
      <PageHeader title="Locutus 節點" sub="自有的地端模型：節點主動連到閘道，閘道把內部服務金鑰的請求派給它。只有登錄在這裡的地址可以接單。" />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-3">
          <Kpi label="連線中的節點" value={hub.ok ? num(linked.length) : "—"} sub={`登錄 ${num(nodes.length)} 個`} />
          <Kpi label="進行中／槽位" value={hub.ok ? `${num(inFlight)} ／ ${num(slots)}` : "—"} sub="每個節點另可排隊 3 個" />
          <Kpi label="開放的模型" value={num(open)} sub={provider?.enabled ? "供應商已啟用" : "供應商未啟用"} />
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
        <p className="note m-0 bg-accb">Locutus 的模型不對外：不列在模型清單與 API 文件，一般使用者的金鑰呼叫會得到「模型不存在」。內部服務金鑰的呼叫照常記錄用量，價格為 0。請求的內容會送到節點，所以只登錄平臺自己營運的節點。</p>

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
              models: (live?.models ?? []).map((m) => ({ id: m.id, context: m.context, vision: m.vision, formats: m.formats, registered: registered.has(m.id) })),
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
