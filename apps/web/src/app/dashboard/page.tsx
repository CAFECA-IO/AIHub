import { DEFAULT_CYCLE_POLICY } from "@aihub/billing";
import { getBilling, listInvoices, listRecentRequests } from "@aihub/db";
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
const INVOICE_STATUS: Record<string, string> = { open: "待繳", paid: "已繳清", seized: "逾期，已從保證金扣抵" };
const date = (d: Date) => d.toLocaleDateString("zh-TW", { dateStyle: "medium", timeZone: "Asia/Taipei" });
const FEE_PERCENT = Number(DEFAULT_CYCLE_POLICY.usageFeeBps) / 100;

export default async function Dashboard() {
  const s = await getSession();
  if (!s) redirect("/");
  const [billing, invoiceList, recent] = await Promise.all([getBilling(db(), s.account), listInvoices(db(), s.account, 6), listRecentRequests(db(), s.account, 20)]);
  const owed = billing.owedMicro > 0n ? billing.owedMicro : 0n;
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
        <section aria-labelledby="billing-heading" className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 id="billing-heading" className="text-sm text-zinc-500">
            本期可用額度
          </h2>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{usd(billing.availableMicro)}</p>

          {billing.status === "no_collateral" && (
            <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40">
              保證金達到 {usd(DEFAULT_CYCLE_POLICY.minCollateralMicro)} 後才能呼叫模型。目前保證金 {usd(billing.collateralMicro)}。
            </p>
          )}
          {billing.status === "closing" && (
            <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40">本期已結束，正在產生帳單，通常幾分鐘內完成。出帳並繳清後才能繼續呼叫。</p>
          )}
          {billing.status === "payment_due" && billing.invoice && (
            <p role="alert" className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm dark:border-red-800 dark:bg-red-950/40">
              有一張待繳帳單，<strong>待繳 {usd(owed)}</strong>，繳清前無法呼叫模型。把 USDC 轉到下方的入金位址即可。
              {date(billing.invoice.onTimeUntil)} 前繳清，等級提高一級；{date(billing.invoice.overdueAt)} 仍未繳清，會從保證金扣抵並降一級。
            </p>
          )}

          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-zinc-500">本期上限</dt>
              <dd className="mt-0.5 font-medium tabular-nums">{usd(billing.limitMicro)}</dd>
            </div>
            <div>
              <dt className="text-zinc-500">應付金額</dt>
              <dd className="mt-0.5 font-medium tabular-nums">{usd(owed)}</dd>
            </div>
            <div>
              <dt className="text-zinc-500">保證金</dt>
              <dd className="mt-0.5 font-medium tabular-nums">{usd(billing.collateralMicro)}</dd>
            </div>
            <div>
              <dt className="text-zinc-500">等級</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {billing.tier}（上限 {usd(DEFAULT_CYCLE_POLICY.tierLimitsMicro[billing.tier - 1] ?? 0n)}）
              </dd>
            </div>
          </dl>
          <p className="mt-4 text-sm text-zinc-500">
            模型用量依上游原價計算，另加 {FEE_PERCENT}% 手續費，兩者都計入本期上限。本期上限是等級上限與保證金的較小者。
            {billing.status === "active" && billing.cycleEndsAt ? ` 本期在 ${date(billing.cycleEndsAt)} 結束並出帳；期中轉入 USDC 可以提前繳費、釋出額度。` : ""}
          </p>
        </section>

        {invoiceList.length > 0 && (
          <section aria-labelledby="invoices-heading">
            <h2 id="invoices-heading" className="text-lg font-semibold">
              帳單
            </h2>
            <div className="mt-4 overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">期間</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">用量</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">手續費</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">出帳時待繳</th>
                    <th scope="col" className="px-4 py-2 font-medium">狀態</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {invoiceList.map((v) => (
                    <tr key={v.id}>
                      <td className="whitespace-nowrap px-4 py-2 text-zinc-500">
                        {date(v.cycleStart)} – {date(v.cycleEnd)}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">{usd(v.usageMicro)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{usd(v.feeMicro)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{usd(v.dueMicro)}</td>
                      <td className="whitespace-nowrap px-4 py-2">{INVOICE_STATUS[v.status] ?? v.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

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
