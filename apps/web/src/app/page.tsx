import { DEFAULT_DEPOSIT_POLICY, MICRO_PER_USD } from "@aihub/billing";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/Brand";
import { LoginButton } from "@/components/LoginButton";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Code, DataTable, Mono, Section } from "@/components/ui";
import { availableModels, priceLabel } from "@/server/catalog";
import { depositCluster } from "@/server/cluster";
import { publicOrigin, walletUrl } from "@/server/env";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";


export default async function Home() {
  if (await getSession()) redirect("/dashboard");
  const models = await availableModels();
  const cluster = await depositCluster();
  const origin = publicOrigin();
  const feePercent = Number(DEFAULT_DEPOSIT_POLICY.feeBps) / 100;
  const minUsd = Number(DEFAULT_DEPOSIT_POLICY.minDepositMicro / MICRO_PER_USD);
  const facts = [
    ["一把金鑰", "OpenAI 相容的 API，也可以直接搭配 Anthropic SDK。支援工具呼叫與結構化輸出，同一段對話可以換模型。"],
    ["原價計費", `模型用量照上游原價，不加成。只在儲值時收 ${feePercent}% 手續費。上游回錯誤不收費。`],
    ["BOLT 儲值", `以 BorgChain 的 BOLT 儲值，一筆交易完成、定案後入帳，最低折合 ${minUsd} USD。程式與 AI 代理可以自行儲值。`],
  ];

  return (
    <div className="min-h-dvh">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line px-4 py-2.5 md:px-6">
        <Brand cluster={cluster} />
        <nav aria-label="網站" className="flex flex-wrap items-center gap-1">
          <Link href="/models" className="rounded-lg px-3.5 py-2 font-semibold text-mut hover:text-ink hover:no-underline">
            模型與價格
          </Link>
          <Link href="/docs" className="rounded-lg px-3.5 py-2 font-semibold text-mut hover:text-ink hover:no-underline">
            API 文件
          </Link>
          <ThemeToggle />
        </nav>
      </header>
      <main className="mx-auto flex max-w-[1280px] flex-col gap-7 px-4 pb-10 pt-7 md:gap-11 md:px-6 md:pb-16 md:pt-14">
        <div className="flex flex-wrap items-center gap-12">
          <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-5">
            <h1 className="m-0 text-3xl font-extrabold leading-tight md:text-[40px]">
              以單一 API Key
              <br />
              使用多家 AI 模型
            </h1>
            <p className="m-0 max-w-[30em] text-[17px] text-mut">改掉 base URL 就能用。模型用量照上游原價計費，以 BorgChain 的 BOLT 儲值。</p>
            <div className="flex flex-wrap items-start gap-3">
              <LoginButton wallet={walletUrl()} />
              <Link href="/docs" className="btn btn-ghost">
                閱讀 API 文件
              </Link>
            </div>
            <p className="m-0 text-[13px] text-mut">以 Passkey 簽署登入，不需要密碼，也不要求實名。</p>
          </div>
          <div className="min-w-0 flex-[1_1_420px]">
            <Code>{`curl ${origin}/v1/chat/completions \\\n  -H "Authorization: Bearer sk-aihub-…" \\\n  -H "Content-Type: application/json" \\\n  -d '{\n    "model": "anthropic/claude-sonnet-5-5",\n    "max_tokens": 1024,\n    "messages": [\n      {"role": "user", "content": "你好"}\n    ]\n  }'`}</Code>
          </div>
        </div>

        <div className="flex flex-wrap gap-5">
          {facts.map(([title, body]) => (
            <div key={title} className="card min-w-0 flex-[1_1_220px] p-6">
              <h2 className="m-0 text-[17px] font-[650]">{title}</h2>
              <p className="mb-0 mt-2 text-mut">{body}</p>
            </div>
          ))}
        </div>

        <Section title="目前可用的模型" right={<Link href="/models">完整價格</Link>}>
          <DataTable
            columns={[{ label: "模型" }, { label: "供應商" }, { label: "輸入（每百萬 token）", align: "right" }, { label: "輸出（每百萬 token）", align: "right" }]}
            rows={models.map((m) => {
              const base = m.prices.find((t) => t.minPromptTokens === 0) ?? m.prices[0]!;
              return [<Mono key="id">{m.id}</Mono>, m.providerName, priceLabel(base.input), priceLabel(base.output)];
            })}
            empty="目前沒有開放的模型。"
          />
        </Section>
      </main>
    </div>
  );
}
