import type { Metadata } from "next";
import Link from "next/link";
import { DataTable, Mono, PageHeader } from "@/components/ui";
import { availableModels, priceLabel as price } from "@/server/catalog";

export const metadata: Metadata = { title: "模型與價格" };

export const dynamic = "force-dynamic";

export default async function Models() {
  // Info: (20261219 - Luphia) 有級距的模型每個級距一列
  const rows = (await availableModels()).flatMap((m) =>
    [...m.prices]
      .sort((a, b) => a.minPromptTokens - b.minPromptTokens)
      .map((t, i) => [
      <span key="id">
        <Mono>{m.id}</Mono>
        {/* Info: (20270102 - Luphia) 上游已排定退役的模型：提醒使用者改用其他模型 */}
        {i === 0 && m.lifecycle === "deprecated" && (
          <span className="chip chip-warn ml-2">預定 {m.retiresAt ? m.retiresAt.toISOString().slice(0, 10) : "近期"} 退役</span>
        )}
      </span>,
      m.providerName,
      t.minPromptTokens > 0 ? `提示達 ${t.minPromptTokens.toLocaleString("en-US")} token` : "",
      price(t.input),
      price(t.output),
      price(t.cacheRead),
      price(t.cacheWrite5m),
      price(t.cacheWrite1h),
    ]),
  );
  return (
    <>
      <PageHeader title="模型與價格" sub="照上游原價計費，單位為每百萬 token 的美元價格。" />
      <div className="flex flex-col gap-[18px]">
        <DataTable
          minWidth={1000}
          columns={[{ label: "模型名稱（填入 model 欄位）" }, { label: "供應商" }, { label: "適用條件" }, { label: "輸入", align: "right" }, { label: "輸出", align: "right" }, { label: "快取讀取", align: "right" }, { label: "快取寫入（短）", align: "right" }, { label: "快取寫入（長）", align: "right" }]}
          rows={rows}
          empty="目前沒有開放的模型。"
        />
        <div className="flex flex-wrap gap-4">
          <div className="card min-w-0 flex-[1_1_360px] p-5">
            <h2 className="mb-2 text-[15px] font-[650]">費用怎麼算</h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-mut">
              <li>輸出 token 包含模型的思考 token。</li>
              <li>快取寫入只有部分供應商收費：Anthropic 分 5 分鐘與 1 小時，OpenAI 分 30 分鐘與 12 小時；其餘供應商與一般輸入同價。</li>
              <li>有「適用條件」的價格，整個請求都改用那一列的單價。</li>
              <li>上游回錯誤時不收費。</li>
              <li>串流中途取消仍以完整回應計費。</li>
              <li>上游退役或移除的模型會自動從這裡下架；即將退役的模型會標示日期，API 回應也會附 <Mono>Sunset</Mono> 標頭。</li>
            </ul>
          </div>
          <div className="card min-w-0 flex-[1_1_360px] p-5">
            <h2 className="mb-2 text-[15px] font-[650]">兩種介面</h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-mut">
              <li>
                <Mono>/v1/chat/completions</Mono>：OpenAI 相容，所有模型都能用，支援工具呼叫與結構化輸出，同一段對話可以換模型。
              </li>
              <li>
                <Mono>/v1/messages</Mono>：Anthropic 原生，只適用 Anthropic 的模型，支援思考區塊與提示快取等原生功能。
              </li>
              <li>
                參數與錯誤碼見 <Link href="/docs">API 文件</Link>。
              </li>
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}
