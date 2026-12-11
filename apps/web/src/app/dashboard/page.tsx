import { getBalanceMicro, listRecentRequests } from "@aihub/db";
import { redirect } from "next/navigation";
import { AdminCredit } from "@/components/AdminCredit";
import { DepositPanel } from "@/components/DepositPanel";
import { KeysPanel } from "@/components/KeysPanel";
import { LogoutButton } from "@/components/LogoutButton";
import { isAdmin } from "@/server/admin";
import { db } from "@/server/db";
import { publicOrigin } from "@/server/env";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

const usd = (micro: bigint) =>
  (Number(micro) / 1_000_000).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 });

const STATUS: Record<string, string> = { ok: "完成", error: "失敗", aborted: "已中斷", pending: "進行中" };

export default async function Dashboard() {
  const s = await getSession();
  if (!s) redirect("/");
  const [balance, recent] = await Promise.all([getBalanceMicro(db(), s.account), listRecentRequests(db(), s.account, 20)]);
  const short = `${s.account.slice(0, 6)}…${s.account.slice(-4)}`;
  const baseUrl = `${publicOrigin()}/v1`;

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <header className="flex items-center justify-between gap-4">
        <p className="font-mono text-sm text-accent">AIHub</p>
        <div className="flex items-center gap-4 text-sm">
          <span title={s.account}>
            {s.handle ? <span className="font-medium">@{s.handle}</span> : null} <span className="font-mono text-zinc-500">{short}</span>
          </span>
          <LogoutButton />
        </div>
      </header>

      <main className="mt-10 space-y-10">
        <section aria-labelledby="balance-heading" className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 id="balance-heading" className="text-sm text-zinc-500">
            可用額度
          </h2>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{usd(balance)}</p>
          <p className="mt-2 text-sm text-zinc-500">模型用量依上游原價從額度扣除。</p>
        </section>

        <DepositPanel />

        <KeysPanel canCreate={!s.recoveryPending} />

        <section aria-labelledby="try-heading">
          <h2 id="try-heading" className="text-lg font-semibold">
            呼叫 API
          </h2>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            與 OpenAI 的 Chat Completions 相容：把 base URL 換成 <code className="font-mono">{baseUrl}</code> 即可。可用模型與價格見{" "}
            <a href="/v1/models" className="text-accent underline underline-offset-4">
              /v1/models
            </a>
            。
          </p>
          <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-900 p-4 font-mono text-sm text-zinc-100 dark:bg-black">
            {`curl ${baseUrl}/chat/completions \\\n  -H "Authorization: Bearer sk-aihub-…" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "anthropic/claude-haiku-5-5", "max_tokens": 1024,\n       "messages": [{"role": "user", "content": "你好"}]}'`}
          </pre>
          <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-400">
            也可以直接使用 Anthropic SDK（支援工具呼叫與提示快取）：把 base URL 設為 <code className="font-mono">{publicOrigin()}</code>，API key 填 AIHub 金鑰。
          </p>
          <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-900 p-4 font-mono text-sm text-zinc-100 dark:bg-black">
            {`curl ${baseUrl}/messages \\\n  -H "x-api-key: sk-aihub-…" -H "anthropic-version: 2023-06-01" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "claude-haiku-5-5", "max_tokens": 1024,\n       "messages": [{"role": "user", "content": "你好"}]}'`}
          </pre>
        </section>

        <section aria-labelledby="usage-heading">
          <h2 id="usage-heading" className="text-lg font-semibold">
            最近用量
          </h2>
          <div className="mt-4 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            {recent.length === 0 ? (
              <p className="p-4 text-sm text-zinc-500">還沒有呼叫紀錄。</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">時間</th>
                    <th scope="col" className="px-4 py-2 font-medium">模型</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">輸入</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">輸出</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">費用</th>
                    <th scope="col" className="px-4 py-2 font-medium">狀態</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {recent.map((r) => (
                    <tr key={r.id}>
                      <td className="whitespace-nowrap px-4 py-2 text-zinc-500">{r.createdAt.toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Taipei" })}</td>
                      <td className="whitespace-nowrap px-4 py-2 font-mono">{r.modelId.replace(/^anthropic\//, "")}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.promptTokens.toLocaleString("en-US")}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.completionTokens.toLocaleString("en-US")}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{usd(r.costMicro)}</td>
                      <td className="whitespace-nowrap px-4 py-2">{STATUS[r.status] ?? r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p className="mt-2 text-xs text-zinc-500">顯示最近 20 筆。輸入與輸出為 token 數；輸出包含模型的思考 token。</p>
        </section>

        {isAdmin(s.account) && <AdminCredit self={s.account} />}
      </main>
    </div>
  );
}
