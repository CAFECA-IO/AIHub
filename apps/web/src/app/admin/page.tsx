import { DEPOSIT_SNAPSHOT_KEY, parseSnapshot } from "@aihub/borgchain";
import { adminOverview, listChainState, loadCatalog, modelRoutable, sameListPrice, usageDaily } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { Bars, Chip, DataTable, Kpi, PageHeader, Section, num, usd } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import { keyState } from "@/server/catalog";
import { daysAgoStart, monthStart } from "@/server/cluster";
import { db } from "@/server/db";

export const metadata: Metadata = { title: "營運總覽" };

const STUCK_MINUTES = 20;
const ago = (d: Date) => {
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  return s < 90 ? `${s} 秒前` : s < 5400 ? `${Math.round(s / 60)} 分鐘前` : s < 172_800 ? `${Math.round(s / 3600)} 小時前` : `${Math.round(s / 86_400)} 天前`;
};

export default async function AdminHome() {
  await requireAdminPage();
  const since = daysAgoStart(6);
  const [o, chain, daily, catalog] = await Promise.all([
    adminOverview(db(), { monthStart: monthStart(), todayStart: daysAgoStart(0), stuckMinutes: STUCK_MINUTES }),
    listChainState(db()),
    usageDaily(db(), { since, source: "user" }),
    loadCatalog(db()),
  ]);
  const enabledProviders = catalog.providers.filter((p) => p.enabled);
  const openModels = (id: string) => catalog.models.filter((m) => m.providerId === id && modelRoutable(m)).length;
  // Info: (20270102 - Luphia) 上游模型清單的狀況：開放中但上游已下架、即將退役、牌價變動、同步失敗
  const providerName = new Map(catalog.providers.map((p) => [p.id, p.name]));
  const providerOf = (id: string) => "/admin/providers?provider=" + encodeURIComponent(id);
  const opened = catalog.models.filter((m) => m.enabled && !m.id.startsWith("locutus/"));
  const gone = opened.filter((m) => !["active", "deprecated"].includes(m.lifecycle));
  const retiring = opened.filter((m) => m.lifecycle === "deprecated");
  const repriced = opened.filter((m) => m.referencePrices && m.prices.length && !sameListPrice(m.prices, m.referencePrices));
  const syncFailed = enabledProviders.filter((p) => p.kind !== "locutus" && p.syncOk === false);
  const list = (ms: typeof opened) => ms.slice(0, 5).map((m) => m.id).join("、") + (ms.length > 5 ? ` 等 ${ms.length} 個` : "");

  const byDay = new Map(daily.map((d) => [d.day, d]));
  const chart = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(daysAgoStart(6 - i).getTime() + 8 * 3600_000);
    const cost = Number(byDay.get(d.toISOString().slice(0, 10))?.costMicro ?? 0n) / 1_000_000;
    return { label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`, value: cost, display: `$${cost.toFixed(2)}` };
  });

  const state = new Map(chain.map((c) => [c.key, c]));
  const cfg = parseSnapshot(state.get(DEPOSIT_SNAPSHOT_KEY)?.value ?? null);
  const rateLeftHours = cfg ? (cfg.rateValidUntil * 1000 - Date.now()) / 3600_000 : 0;
  const rateState: "ok" | "soon" | "expired" = !cfg ? "ok" : cfg.usdMicroPerBolt === "0" || rateLeftHours < 0 ? "expired" : rateLeftHours < 48 ? "soon" : "ok";
  // Info: (20261219 - Luphia) chain-worker 每輪都會更新某一筆狀態；最近一次更新的時間代表它最後一次運作
  const lastSeen = chain.reduce<Date | null>((m, c) => (!m || c.updatedAt > m ? c.updatedAt : m), null);
  const workerStale = lastSeen ? Date.now() - lastSeen.getTime() > 10 * 60_000 : true;

  const errorRate = o.lastHour.requests > 0 ? (o.lastHour.failed / o.lastHour.requests) * 100 : 0;
  const attention: [string, string, React.ReactNode][] = [];
  if (o.stuckRequests > 0) attention.push(["卡住的請求", `${num(o.stuckRequests)} 筆請求進行中超過 ${STUCK_MINUTES} 分鐘；30 分鐘後會自動退回預扣`, <Link key="l" href="/admin/usage">查看</Link>]);
  if (cfg?.halted) attention.push(["入帳已停止", cfg.halted, <Link key="l" href="/admin/ledger">查看</Link>]);
  if (rateState === "expired") attention.push(["牌價已過期", "入金交易會全部失敗，直到管理者或牌價管理者更新牌價", <Link key="l" href="/admin/ledger">查看</Link>]);
  if (rateState === "soon") attention.push(["牌價即將到期", `還有 ${Math.max(1, Math.floor(rateLeftHours))} 小時到期；到期後入金交易會失敗`, <Link key="l" href="/admin/ledger">查看</Link>]);
  if (o.lastHour.requests >= 20 && errorRate >= 5) attention.push(["錯誤率升高", `過去一小時 ${num(o.lastHour.requests)} 筆請求中有 ${errorRate.toFixed(1)}% 失敗`, <Link key="l" href="/admin/usage">查看</Link>]);
  if (gone.length) attention.push(["上游已下架的模型", `${list(gone)} 已被上游退役、移除或回報不存在，已自動停止派送；使用者呼叫會收到說明原因的 404`, <Link key="l" href={providerOf(gone[0]!.providerId)}>查看</Link>]);
  if (retiring.length) attention.push(["即將退役的模型", retiring.slice(0, 5).map((m) => `${m.id}（${m.retiresAt ? m.retiresAt.toISOString().slice(0, 10) : "日期未定"}）`).join("、") + "；到期前仍可呼叫，回應會附 Sunset 標頭", <Link key="l" href={providerOf(retiring[0]!.providerId)}>查看</Link>]);
  if (repriced.length) attention.push(["上游牌價變動", `${list(repriced)} 的上游牌價與目前報價不同，請確認是否調整`, <Link key="l" href={providerOf(repriced[0]!.providerId)}>查看</Link>]);
  for (const p of syncFailed) attention.push(["模型清單同步失敗", `${providerName.get(p.id) ?? p.id}：${p.syncMessage ?? "原因不明"}；目錄維持上次同步的結果`, <Link key="l" href={providerOf(p.id)}>查看</Link>]);
  if (cfg && workerStale) attention.push(["chain-worker 沒有回報", `最後一次更新是${lastSeen ? ago(lastSeen) : "很久以前"}，入金可能沒有在處理`, <Link key="l" href="/admin/ledger">查看</Link>]);

  return (
    <>
      <PageHeader title="營運總覽" sub="全站的使用者、用量與金流狀態。" />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-3">
          <Kpi label="使用者" value={num(o.users)} sub={`本月新增 ${num(o.newUsers)}`} />
          <Kpi label="全站可用額度" value={usd(o.totalBalanceMicro, 2)} sub="使用者尚未用掉的預收款" />
          <Kpi label="今日上游成本" value={usd(o.today.costMicro, 2)} sub={`使用者請求 ${num(o.today.requests)} 筆${o.todayInternal.requests > 0 ? `；內部服務另計 ${usd(o.todayInternal.costMicro, 2)}` : ""}`} />
          <Kpi label="本月手續費收入" value={usd(o.month.feeMicro, 2)} sub={`入金 ${usd(o.month.grossMicro, 2)}，${num(o.month.deposits)} 筆`} />
        </div>

        <div className="flex flex-wrap gap-4">
          <div className="card min-w-0 flex-[1_1_320px] p-5">
            <h2 className="mb-3.5 text-[15px] font-[650]">系統狀態</h2>
            <div className="flex flex-col gap-3">
              <Status label="入金功能" chip={!cfg ? <Chip>未設定</Chip> : cfg.halted ? <Chip kind="bad">入帳已停止</Chip> : cfg.paused ? <Chip kind="warn">已暫停</Chip> : rateState === "expired" ? <Chip kind="bad">牌價已過期</Chip> : <Chip kind="ok">運作中 · {cfg.network}</Chip>} />
              <Status label="chain-worker" chip={!cfg ? <Chip>待命</Chip> : workerStale ? <Chip kind="bad">沒有回報</Chip> : <Chip kind="ok">正常 · {ago(lastSeen!)}更新</Chip>} />
              <Status label="過去一小時的請求" chip={<Chip kind={o.lastHour.requests >= 20 && errorRate >= 5 ? "warn" : "mute"}>{num(o.lastHour.requests)} 筆 · 失敗 {errorRate.toFixed(1)}%</Chip>} />
            </div>
            <h3 className="mb-2.5 mt-4 border-t border-line pt-3.5 text-[13px] font-[650] text-mut">上游供應商</h3>
            <div className="flex flex-col gap-3">
              {enabledProviders.length === 0 && <p className="m-0 text-[13px] text-mut">沒有啟用的供應商。</p>}
              {enabledProviders.map((p) => (
                <Status
                  key={p.id}
                  label={`${p.name}（${openModels(p.id)} 個模型）`}
                  chip={keyState(p) === "undecryptable" ? <Chip kind="bad">金鑰無法解開</Chip> : keyState(p) === "none" ? <Chip kind="warn">未設定金鑰</Chip> : p.checkOk === null ? <Chip>未測試</Chip> : p.checkOk ? <Chip kind="ok">連線正常</Chip> : <Chip kind="bad">連線失敗</Chip>}
                />
              ))}
            </div>
            <p className="mb-0 mt-3.5 text-xs text-mut">
              連線狀態是在 <Link href="/admin/providers">供應商與模型</Link> 頁最後一次測試的結果。
            </p>
          </div>
          <div className="card min-w-0 flex-[2_1_480px] p-5">
            <h2 className="mb-3.5 text-[15px] font-[650]">近 7 日上游成本（USD，不含內部服務）</h2>
            <Bars data={chart} label="近 7 日上游成本" />
          </div>
        </div>

        <Section title="需要留意">
          <DataTable columns={[{ label: "項目" }, { label: "內容" }, { label: "處理" }]} rows={attention} empty="目前沒有需要留意的事項。" />
        </Section>
      </div>
    </>
  );
}

function Status({ label, chip }: { label: string; chip: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span>{label}</span>
      {chip}
    </div>
  );
}
