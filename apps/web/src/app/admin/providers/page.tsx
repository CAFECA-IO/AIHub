import { LocutusCatalog } from "@/components/LocutusCatalog";
import Link from "next/link";
import type { Search } from "@/server/performance";
import { healthLookup, loadHealth, type Health, type ProviderRow, listCatalogEvents, loadCatalog, sameListPrice, SYNC_ACTOR } from "@aihub/db";
import { toCapabilities } from "@aihub/providers";
import type { Metadata } from "next";
import { AccountLink } from "@/components/admin";
import { ProviderCard, ProviderPicker } from "@/components/ProvidersPanel";
import { DataTable, Mono, PageHeader, Section } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { keyState, secretKeyProblem } from "@/server/catalog";
import { fmtTime } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "供應商與模型" };

const ACTION: Record<string, string> = {
  isolate: "自動隔離",
  recover: "自動恢復",
  set_key: "設定金鑰",
  clear_key: "清除金鑰",
  enable_provider: "啟用供應商",
  disable_provider: "停用供應商",
  enable_model: "啟用模型",
  disable_model: "停用模型",
  create_model: "新增模型",
  update_model: "修改模型",
  update_price: "調整報價",
  discover_model: "上游新增模型",
  update_spec: "上游規格更新",
  deprecate_model: "上游排定退役",
  retire_model: "上游已退役",
  missing_model: "上游已移除",
  restore_model: "恢復派送",
  unavailable_model: "上游回報不存在",
  reference_price: "上游牌價變動",
  probe_model: "能力實測",
  sync_anomaly: "清單異常",
};
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export default async function AdminProviders({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const { providers, models } = await loadCatalog(db());
  const p = providers.find((item) => item.id === sp.provider) ?? providers.find((item) => item.enabled && item.kind !== "locutus") ?? providers[0];
  if (!p) return <PageHeader title="供應商與模型" sub="尚未設定供應商。" />;
  const path = (id: string) => "/admin/providers?provider=" + encodeURIComponent(id);
  if (sp.view === "history") {
    const events = await listCatalogEvents(db(), 30);
    return (
      <>
        <PageHeader
          title="供應商異動紀錄"
          sub="所有供應商最近 30 筆異動"
          actions={
            <Link className="btn btn-ghost" href={path(p.id)}>
              返回模型管理
            </Link>
          }
        />
        <Section title="異動紀錄">
          <DataTable
            columns={[{ label: "時間" }, { label: "操作者" }, { label: "對象" }, { label: "動作" }, { label: "說明" }]}
            rows={events.map((e) => [
              fmtTime(e.createdAt),
              e.actor === "gateway" ? "系統自動檢查" : e.actor === SYNC_ACTOR ? "上游同步" : <AccountLink key="a" account={e.actor} />,
              <Mono key="t">{e.target}</Mono>,
              ACTION[e.action] ?? e.action,
              e.detail ?? "",
            ])}
            empty="還沒有異動。"
          />
        </Section>
      </>
    );
  }
  const health = healthLookup(await loadHealth(db()));
  const summary = (row?: Health) => row?.checkedAt ? {
    checked: fmtTime(row.checkedAt), success: row.successAt ? fmtTime(row.successAt) : null,
    latency: row.latencyMs, reason: row.reason, failures: row.failures, isolated: row.isolated,
  } : null;
  const external = providers.filter((item) => item.kind !== "locutus");
  function badge(item: ProviderRow) {
    if (!item.enabled) return "停用";
    if (item.kind === "locutus") return "內部";
    const key = keyState(item);
    if (key === "undecryptable") return "金鑰異常";
    if (key === "none") return "未設金鑰";
    if (health(item)?.isolated) return "供應商隔離";
    const active = models.filter(m => m.providerId === item.id && m.enabled);
    if (!active.length) return "無開放模型";
    // Info: (20270102 - Luphia) 開放中、但上游已退役／移除／回報不存在的模型
    const gone = active.filter(m => !["active", "deprecated"].includes(m.lifecycle)).length;
    if (gone) return gone + " 個已下架";
    if (item.syncOk === false) return "同步失敗";
    const isolated = active.filter(m => health(item, m)?.isolated).length;
    if (isolated) return isolated === active.length ? "全部隔離" : isolated + " 個隔離";
    if (active.some(m => health(item, m)?.reason)) return "模型異常";
    return active.every(m => health(item, m)?.successAt) ? "正常" : "待驗證";
  }
  const enabled = external.filter((item) => item.enabled).length;
  const problem = secretKeyProblem(),
    state = keyState(p);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-1">
        <div>
          <h1 className="text-xl font-bold md:text-[22px]">供應商與模型</h1>
          <p className="text-xs text-mut md:text-sm">
            外部供應商 · {enabled} 家啟用，{external.length - enabled} 家停用
          </p>
        </div>
        <Link className="btn btn-ghost btn-sm" href={path(p.id) + "&view=history"}>
          異動紀錄
        </Link>
      </div>
      <div className="grid grid-cols-1 items-start gap-2 md:gap-4 md:grid-cols-[minmax(185px,23%)_minmax(0,1fr)]">
        <ProviderPicker
          id={p.id}
          options={providers.map((item) => ({
            id: item.id,
            label: item.name + " · " + badge(item),
          }))}
        />
        <nav aria-label="選擇供應商" className="card hidden gap-1 p-2 md:grid">
          {providers.map((item) => {
            const active = item.id === p.id,
              label = badge(item),
              broken = /異常|隔離|未設金鑰|下架|失敗/.test(label);
            return (
              <Link
                key={item.id}
                href={path(item.id)}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-11 items-center gap-1 rounded-lg px-1.5 md:gap-2 md:px-3 py-2 hover:bg-accb ${active ? "bg-accb font-semibold" : "text-ink2"}`}
              >
                <span aria-hidden className={`size-2 shrink-0 rounded-full ${broken ? "bg-bad" : label === "正常" ? "bg-ok" : "bg-mut"}`} />
                {item.name}
                <span className="ml-auto text-xs text-mut">{label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-col gap-3">
          {problem && p.kind !== "locutus" && (
            <p role="alert" className="note m-0 bg-warnb">
              {problem}。設定前無法在這裡儲存上游金鑰。Caloud 上由 compose 檔的 <Mono>{"${CALOUD_GEN_JWT_SECRET}"}</Mono> 自動產生；本機開發請在 <Mono>.env</Mono> 設定（至少 32
              個字元，例如 <Mono>openssl rand -hex 32</Mono> 的輸出）。
            </p>
          )}
          {p.kind === "locutus" ? (
            <LocutusCatalog enabled={p.enabled} history={models.filter((m) => m.providerId === p.id).map((m) => m.upstreamId)} />
          ) : (
            <ProviderCard
              key={p.id}
              canSaveKey={!problem}
              provider={{
                id: p.id,
                name: p.name,
                kind: p.kind,
                baseUrl: p.baseUrl,
                enabled: p.enabled,
                health: summary(health(p)),
                keyLast4: p.keyLast4,
                hasKey: state === "ok" || state === "env",
                envKey: state === "env",
                keyBroken: state === "undecryptable",
                checkedAt: p.checkedAt ? fmtTime(p.checkedAt) : null,
                checkOk: p.checkOk,
                checkMessage: p.checkMessage,
                syncedAt: p.syncedAt ? fmtTime(p.syncedAt) : null,
                syncOk: p.syncOk,
                syncMessage: p.syncMessage,
                syncSource: p.syncSource,
              }}
              models={models
                .filter((m) => m.providerId === p.id)
                .map((m) => ({
                  id: m.id,
                  upstreamId: m.upstreamId,
                  name: m.name,
                  contextWindow: m.contextWindow,
                  maxOutputTokens: m.maxOutputTokens,
                  prices: m.prices,
                  enabled: m.enabled,
                  health: summary(health(p, m)),
                  capabilities: toCapabilities(m.capabilities),
                  lifecycle: m.lifecycle,
                  retiresAt: day(m.retiresAt),
                  missingSince: day(m.missingSince),
                  referencePrices: m.referencePrices,
                  sources: m.specSources as Record<string, "upstream" | "probe" | "builtin" | "default">,
                  probe: m.probe && m.probedAt ? { ok: m.probe.ok, message: m.probe.message, at: fmtTime(m.probedAt) } : null,
                  priceDiffers: Boolean(m.referencePrices && m.prices.length && !sameListPrice(m.prices, m.referencePrices)),
                }))}
            />
          )}

          <div className="flex flex-wrap justify-between gap-2 text-xs text-mut">
            <span>{p.kind === "locutus" ? "節點規格唯讀 · 內部用量不計費" : "報價與開放的異動最慢 15 秒後生效"}</span>
            <Link href={"/admin/usage?provider=" + encodeURIComponent(p.id) + (p.kind === "locutus" ? "&source=internal" : "")}>查看用量 →</Link>
          </div>
        </div>
      </div>
    </>
  );
}
