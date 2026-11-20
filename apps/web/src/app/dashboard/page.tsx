import { getBalanceMicro } from "@aihub/db";
import { redirect } from "next/navigation";
import { KeysPanel } from "@/components/KeysPanel";
import { LogoutButton } from "@/components/LogoutButton";
import { db } from "@/server/db";
import { publicOrigin } from "@/server/env";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

const usd = (micro: bigint) =>
  (Number(micro) / 1_000_000).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 });

export default async function Dashboard() {
  const s = await getSession();
  if (!s) redirect("/");
  const balance = await getBalanceMicro(db(), s.account);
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
          <p className="mt-2 text-sm text-zinc-500">儲值功能即將開放。</p>
        </section>

        <KeysPanel canCreate={!s.recoveryPending} />

        <section aria-labelledby="usage-heading">
          <h2 id="usage-heading" className="text-lg font-semibold">
            驗證金鑰
          </h2>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">建立金鑰後，可用這個指令確認它有效並查看餘額。模型呼叫即將開放。</p>
          <pre className="mt-3 overflow-x-auto rounded-lg bg-zinc-900 p-4 font-mono text-sm text-zinc-100 dark:bg-black">
            {`curl ${baseUrl}/key \\\n  -H "Authorization: Bearer sk-aihub-…"`}
          </pre>
        </section>
      </main>
    </div>
  );
}
