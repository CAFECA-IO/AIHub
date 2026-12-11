import { getBalanceMicro, listKeysWithSpend, listRequests, usablePoints, usageSummary } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { REQUEST_COLUMNS, requestRow } from "@/components/requests";
import { Code, DataTable, Kpi, Mono, PageHeader, Section, num, usd } from "@/components/ui";
import { fmtDate, monthStart } from "@/server/cluster";
import { db } from "@/server/db";
import { publicOrigin } from "@/server/env";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "總覽" };

export default async function Dashboard() {
  const s = await getSession();
  if (!s) redirect("/");
  const since = monthStart();
  const [balance, points, month, keys, recent] = await Promise.all([
    getBalanceMicro(db(), s.account),
    usablePoints(db(), s.account),
    usageSummary(db(), { account: s.account, since }),
    listKeysWithSpend(db(), s.account),
    listRequests(db(), { account: s.account, since: new Date(0) }, { limit: 5, offset: 0 }),
  ]);
  const origin = publicOrigin();

  return (
    <>
      <PageHeader
        title="總覽"
        sub="餘額、近期花費與快速開始。"
        actions={
          <>
            <Link href="/deposit" className="btn">
              儲值
            </Link>
            <Link href="/keys" className="btn btn-ghost">
              建立金鑰
            </Link>
          </>
        }
      />
      <div className="flex flex-col gap-[18px]">
        <div className="flex flex-wrap gap-3">
          <Kpi label="可用額度" value={usd(balance, 4)} sub={points.micro > 0n ? `其中優惠點數 ${usd(points.micro, 2)}${points.nextExpiry ? `，${fmtDate(points.nextExpiry)} 起陸續到期` : ""}` : "額度不足時呼叫會回 402"} />
          <Kpi label="本月花費" value={usd(month.costMicro, 4)} sub={`${since.toLocaleDateString("zh-TW", { month: "long", day: "numeric", timeZone: "Asia/Taipei" })}起`} />
          <Kpi label="本月請求" value={num(month.requests)} sub={month.failed > 0 ? `失敗 ${num(month.failed)} 筆，不收費` : "沒有失敗的請求"} />
          <Kpi label="啟用中的金鑰" value={num(keys.length)} />
        </div>

        <Section title="快速開始">
          <div className="card p-4">
            <p className="mb-3 text-mut">
              與 OpenAI 的 Chat Completions 相容：把 base URL 換成 <Mono>{origin}/v1</Mono>。也可以直接使用 Anthropic SDK，詳見 <Link href="/docs">API 文件</Link>。
            </p>
            <Code>{`curl ${origin}/v1/chat/completions \\\n  -H "Authorization: Bearer sk-aihub-…" -H "Content-Type: application/json" \\\n  -d '{"model": "anthropic/claude-haiku-5-5", "max_tokens": 1024,\n       "messages": [{"role": "user", "content": "你好"}]}'`}</Code>
          </div>
        </Section>

        <Section title="最近的請求" right={<Link href="/usage">查看全部用量</Link>}>
          <DataTable
            columns={REQUEST_COLUMNS}
            empty="還沒有呼叫紀錄。"
            rows={recent.map(requestRow)}
          />
        </Section>
      </div>
    </>
  );
}
