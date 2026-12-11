import { DEFAULT_CYCLE_POLICY, MICRO_PER_USD } from "@aihub/billing";
import { redirect } from "next/navigation";
import { LoginButton } from "@/components/LoginButton";
import { walletUrl } from "@/server/env";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

export default async function Home() {
  if (await getSession()) redirect("/dashboard");

  const feePercent = Number(DEFAULT_CYCLE_POLICY.usageFeeBps) / 100;
  const minUsd = Number(DEFAULT_CYCLE_POLICY.minCollateralMicro / MICRO_PER_USD);
  const facts = [
    ["一把金鑰", "OpenAI 相容的 API，改掉 base URL 就能用。"],
    ["原價計費", `模型用量照上游原價，每 ${DEFAULT_CYCLE_POLICY.cycleDays} 日結算一次，出帳時加收 ${feePercent}% 手續費。`],
    ["USDC 保證金", `以 Solana 上的 USDC 存入保證金，最低 ${minUsd} USD；先使用，期末再繳費。`],
  ];


  return (
    <main className="mx-auto max-w-2xl px-6 py-24">
      <p className="font-mono text-sm text-accent">AIHub</p>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight text-balance">以單一 API Key 使用多家 AI 模型</h1>
      <p className="mt-4 text-lg text-zinc-600 dark:text-zinc-400">用 CAFECA 身分登入，不需要註冊帳號或密碼。</p>

      <div className="mt-8">
        <LoginButton wallet={walletUrl()} />
      </div>

      <dl className="mt-16 grid gap-6 sm:grid-cols-3">
        {facts.map(([title, body]) => (
          <div key={title}>
            <dt className="font-medium">{title}</dt>
            <dd className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{body}</dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
