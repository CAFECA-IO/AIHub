import { countKnowledge, getPlanFeeMicro, getSubscription, isActive, knowledgeModels, knowledgeStats, listKeysWithSpend, listKnowledge, RETENTION_DAYS } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Pager } from "@/components/admin";
import { DeleteKnowledge, KnowledgeToggle } from "@/components/PlanActions";
import { Chip, Code, compact, DataTable, Kpi, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { fmtDate, fmtTime, monthStart } from "@/server/cluster";
import { db } from "@/server/db";
import { openPreview, RANGES } from "@/server/knowledge";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "知識經驗" };
const PAGE = 20;
const SAMPLE = '{"format": "chat", "model": "anthropic/claude-sonnet-5-5", "created": "2026-12-11T06:32:08Z", "messages": [{"role": "user", "content": "把這句話翻成英文：你好"}, {"role": "assistant", "content": "Hello"}]}';

const BENEFITS: [string, string][] = [
  ["不用另外蒐集", "照常呼叫 API 就會累積，不必自己攔截、清理、保存對話。"],
  ["格式可以直接使用", "下載的是 JSONL，每行一筆對話，能直接用於微調、評測或整理成自己的資料集。"],
  ["資料是你的", "只給你自己使用，AIHub 不拿來訓練或分析。隨時可以下載，也可以逐筆或全部刪除。"],
  ["不被綁住", "知識經驗跟著你的帳號，不跟著某一個模型；換模型或換供應商，資料都還在。"],
];

export default async function Knowledge({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await getSession();
  if (!s) redirect("/");
  const sp = await searchParams;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(typeof sp.page === "string" ? sp.page : "", 10) || 1));
  const owner = { account: s.account };
  const [sub, fee, stats] = await Promise.all([getSubscription(db(), s.account), getPlanFeeMicro(db()), knowledgeStats(db(), owner, monthStart())]);
  const active = isActive(sub);
  const recording = active && Boolean(sub?.knowledgeEnabled);

  const benefits = (
    <div className="flex flex-wrap gap-3">
      {BENEFITS.map(([t, d]) => (
        <div key={t} className="card min-w-0 flex-[1_1_220px] p-4">
          <h2 className="m-0 text-[15px] font-[650]">{t}</h2>
          <p className="m-0 mt-1.5 text-mut">{d}</p>
        </div>
      ))}
    </div>
  );

  // Info: (20261219 - Luphia) 沒有方案、也沒有資料：介紹頁
  if (!active && stats.count === 0) {
    return (
      <>
        <PageHeader title="知識經驗" sub="加值服務，需要訂閱月費方案才能使用。訂閱後由你決定是否開啟。" />
        <div className="flex flex-col gap-[18px]">
          <div className="card flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="min-w-0 flex-[1_1_420px]">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="m-0 text-[17px] font-[650]">讓每次呼叫都累積成你的訓練資料</h2>
                <Chip kind="warn">需要月費方案</Chip>
              </div>
              <p className="m-0 mt-1.5 text-mut">你付費換來的不只是當下的回答。訂閱月費方案並開啟知識經驗後，之後每次成功的呼叫都會保存下來，隨時可以下載。</p>
            </div>
            <div className="flex flex-col items-start gap-2">
              <p className="m-0 text-[22px] font-[650]">每月 {usd(fee, 2)}</p>
              <Link href="/plan" className="btn">
                訂閱月費方案
              </Link>
            </div>
          </div>
          {benefits}
          <div className="flex flex-wrap gap-4">
            <div className="card min-w-0 flex-[1_1_360px] p-5">
              <h2 className="m-0 mb-2 text-[15px] font-[650]">怎麼開始</h2>
              <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-mut">
                <li>
                  在<Link href="/plan">方案</Link>頁訂閱月費方案，月費從可用額度扣除。
                </li>
                <li>在加值服務中開啟知識經驗。預設是關閉的，要不要開由你決定。</li>
                <li>照常呼叫 API。開啟之後的呼叫會開始累積，隨時回到這一頁下載。</li>
              </ol>
            </div>
            <div className="card min-w-0 flex-[1_1_360px] p-5">
              <h2 className="m-0 mb-2 text-[15px] font-[650]">沒有開啟時</h2>
              <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-mut">
                <li>AIHub 不保存你的請求與回應內容，只記錄模型、token 數與費用。</li>
                <li>開啟之前的呼叫不會補記，知識經驗從開啟當下開始累積。</li>
                <li>關閉或取消訂閱後，已保存的知識經驗仍可下載與刪除，保留 1 年。</li>
              </ul>
            </div>
          </div>
          <Section title="下載的格式">
            <Code>{SAMPLE}</Code>
            <p className="m-0 text-xs text-mut">每一行是一筆知識經驗。把模型的輸出用於訓練其他模型時，請留意各模型供應商的使用條款。</p>
          </Section>
        </div>
      </>
    );
  }

  const [rows, total, models, keys] = await Promise.all([listKnowledge(db(), owner, { limit: PAGE, offset: (page - 1) * PAGE }), countKnowledge(db(), owner), knowledgeModels(db(), owner), listKeysWithSpend(db(), s.account)]);
  const purgeAt = sub?.lapsedAt ? new Date(sub.lapsedAt.getTime() + RETENTION_DAYS * 86_400_000) : null;
  const status = recording ? <Chip kind="ok">記錄中</Chip> : active ? <Chip>未開啟</Chip> : <Chip kind="warn">方案未訂閱</Chip>;

  return (
    <>
      <PageHeader title="知識經驗" sub="你付費換來的不只是當下的回答：每次成功的呼叫都整理成一筆可用於訓練的知識經驗，持續累積成屬於你的資料。" />
      <div className="flex flex-col gap-[18px]">
        <div className="card flex flex-wrap items-center justify-between gap-4 p-4">
          <div className="min-w-0 flex-[1_1_420px]">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="m-0 text-[15px] font-[650]">知識經驗</h2>
              {status}
            </div>
            <p className="m-0 mt-1 text-mut">
              {active ? "加值服務，包含在你的月費方案內。開啟時，每次成功的呼叫都會保存輸入與輸出的內容；關閉後不再保存，已保存的不受影響。" : "月費方案已到期或取消，不再保存新的呼叫；已保存的仍可下載與刪除。"}
              <Link href="/plan">管理方案</Link>
            </p>
            {purgeAt && <p className="m-0 mt-1 text-sm text-warn">已保存的知識經驗將在 {fmtDate(purgeAt)} 自動刪除；重新訂閱即可保留。</p>}
          </div>
          <KnowledgeToggle enabled={recording} allowed={active} />
        </div>

        <div className="flex flex-wrap gap-3">
          <Kpi label="已累積" value={`${num(stats.count)} 筆`} sub={`本月新增 ${num(stats.month)} 筆`} />
          <Kpi label="內容量" value={`${compact(stats.promptTokens + stats.completionTokens)} token`} sub={`輸入 ${compact(stats.promptTokens)}、輸出 ${compact(stats.completionTokens)}`} />
          <Kpi label="佔用空間" value={stats.bytes >= 1_048_576 ? `${(stats.bytes / 1_048_576).toFixed(1)} MB` : `${Math.ceil(stats.bytes / 1024)} KB`} sub="壓縮並加密後" />
          <Kpi label="最早的紀錄" value={stats.first ? fmtDate(stats.first) : "—"} />
        </div>

        <Section title="下載">
          <form method="get" action="/api/knowledge/export" className="card flex flex-col gap-3.5 p-4">
            <div className="flex flex-wrap items-end gap-3.5">
              <Pick name="range" label="期間" options={Object.entries(RANGES)} />
              <Pick name="model" label="模型" options={[["", "全部模型"], ...models.map((m): [string, string] => [m, m])]} />
              <Pick name="key" label="金鑰" options={[["", "全部金鑰"], ...keys.map((k): [string, string] => [k.id, k.name])]} />
              <Pick name="format" label="格式" options={[["chat", "JSONL：對話格式，可直接用於微調"], ["meta", "JSONL：另含 token 數與中繼資料"]]} />
              <button type="submit" className="btn" disabled={stats.count === 0}>
                下載
              </button>
            </div>
            <p className="m-0 text-xs font-semibold text-mut">每一行是一筆知識經驗：</p>
            <Code>{SAMPLE}</Code>
            <p className="m-0 text-xs text-mut">下載的是即時產生的檔案，只有登入的你能下載。OpenAI 相容介面的紀錄為 chat 格式；Anthropic 原生介面的紀錄為 messages 格式，內容維持 Anthropic 的內容區塊。內嵌的圖片等二進位資料不保存。</p>
          </form>
        </Section>

        <Section title="最近的知識經驗" right={<span className="text-xs text-mut">共 {num(total)} 筆</span>}>
          <DataTable
            minWidth={860}
            columns={[{ label: "時間" }, { label: "模型" }, { label: "輸入開頭" }, { label: "輸入 token", align: "right" }, { label: "輸出 token", align: "right" }, { label: "操作" }]}
            rows={rows.map((r) => [fmtTime(r.createdAt), <Mono key="m">{r.modelId}</Mono>, <span key="p" className="line-clamp-1 break-all">{openPreview(r.id, r.preview) ?? "（無法解開）"}</span>, num(r.promptTokens), num(r.completionTokens), <DeleteKnowledge key="d" id={r.id} />])}
            empty={recording ? "開啟後還沒有成功的呼叫。" : "還沒有知識經驗。"}
          />
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {total > 0 ? <DeleteKnowledge all count={total} /> : <span />}
            <Pager page={page} totalPages={Math.max(1, Math.ceil(total / PAGE))} href={(p) => `/knowledge?page=${p}`} />
          </div>
          <p className="m-0 text-xs text-mut">失敗與中途取消的呼叫不會成為知識經驗。刪除後無法復原。知識經驗只給你自己使用，AIHub 不會拿來訓練、分析或提供給任何人。把模型的輸出用於訓練其他模型時，請留意各模型供應商的使用條款。</p>
        </Section>
      </div>
    </>
  );
}

function Pick({ name, label, options }: { name: string; label: string; options: [string, string][] }) {
  return (
    <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1.5">
      <label htmlFor={`k-${name}`} className="label">
        {label}
      </label>
      <select id={`k-${name}`} name={name} className="input w-full">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}
