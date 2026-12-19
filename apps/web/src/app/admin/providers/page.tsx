import Link from "next/link";
import { PerformanceReport } from "@/components/PerformanceReport";
import type { Search } from "@/server/performance";
import { listCatalogEvents, loadCatalog } from "@aihub/db";
import { toCapabilities } from "@aihub/providers";
import type { Metadata } from "next";
import { AccountLink } from "@/components/admin";
import { ProviderCard } from "@/components/ProvidersPanel";
import { DataTable, Mono, PageHeader, Section } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { keyState, secretKeyProblem } from "@/server/catalog";
import { fmtTime } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "供應商與模型" };

const ACTION: Record<string, string> = {
  set_key: "設定金鑰",
  clear_key: "清除金鑰",
  enable_provider: "啟用供應商",
  disable_provider: "停用供應商",
  enable_model: "啟用模型",
  disable_model: "停用模型",
  create_model: "新增模型",
  update_model: "修改模型",
};

export default async function AdminProviders({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const settings = sp.view === "settings";
  const header = (
    <PageHeader
      title="供應商與模型"
      sub={settings ? "管理上游金鑰、價格及開放模型。異動最慢 15 秒後生效。" : "比較使用者流量、服務品質與估算獲利。內部服務另計。"}
      actions={
        <>
          <Link href="/admin/providers" className={settings ? "btn btn-ghost" : "btn"}>
            營運表現
          </Link>
          <Link href="/admin/providers?view=settings" className={settings ? "btn" : "btn btn-ghost"}>
            供應商設定
          </Link>
        </>
      }
    />
  );
  if (!settings)
    return (
      <>
        {header}
        <PerformanceReport sp={sp} providerPage />
      </>
    );
  const [{ providers, models }, events] = await Promise.all([loadCatalog(db()), listCatalogEvents(db(), 30)]);
  const problem = secretKeyProblem();

  return (
    <>
      {header}
      <div className="flex flex-col gap-[18px]">
        {problem && (
          <p role="alert" className="note m-0 bg-warnb">
            {problem}。設定前無法在這裡儲存上游金鑰。Caloud 上由 compose 檔的 <Mono>{"${CALOUD_GEN_JWT_SECRET}"}</Mono> 自動產生；本機開發請在{" "}
            <Mono>.env</Mono> 設定（至少 32 個字元，例如 <Mono>openssl rand -hex 32</Mono> 的輸出）。
          </p>
        )}
        {providers.some((p) => keyState(p) === "undecryptable") && (
          <p role="alert" className="note m-0 bg-badb">
            有供應商的金鑰無法以目前的主金鑰解開，通常是主金鑰（AIHUB_SECRET_KEY）換過了。這些供應商的模型目前無法呼叫，請重新輸入它們的金鑰。
          </p>
        )}
        {providers.map((p) => (
          <div key={p.id} id={"provider-" + p.id} className="scroll-mt-20">
            <ProviderCard
              canSaveKey={!problem}
              provider={{
                id: p.id,
                name: p.name,
                kind: p.kind,
                baseUrl: p.baseUrl,
                enabled: p.enabled,
                keyLast4: p.keyLast4,
                hasKey: keyState(p) === "ok" || keyState(p) === "env",
                envKey: keyState(p) === "env",
                keyBroken: keyState(p) === "undecryptable",
                checkedAt: p.checkedAt ? fmtTime(p.checkedAt) : null,
                checkOk: p.checkOk,
                checkMessage: p.checkMessage,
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
                  note: m.note,
                  capabilities: toCapabilities(m.capabilities),
                }))}
            />
          </div>
        ))}
        <Section title="異動紀錄">
          <DataTable
            columns={[{ label: "時間" }, { label: "操作者" }, { label: "對象" }, { label: "動作" }, { label: "說明" }]}
            rows={events.map((e) => [
              fmtTime(e.createdAt),
              <AccountLink key="a" account={e.actor} />,
              <Mono key="t">{e.target}</Mono>,
              ACTION[e.action] ?? e.action,
              e.detail ?? "",
            ])}
            empty="還沒有異動。"
          />
        </Section>
      </div>
    </>
  );
}
