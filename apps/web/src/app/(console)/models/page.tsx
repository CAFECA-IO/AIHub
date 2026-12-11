import { MODELS } from "@aihub/providers";
import type { Metadata } from "next";
import Link from "next/link";
import { DataTable, Mono, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "模型與價格" };

const price = (microPerMillion: bigint) => `$${(Number(microPerMillion) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;

export default function Models() {
  // 有級距的模型每個級距一列
  const rows = MODELS.flatMap((m) =>
    m.prices.map((t) => [
      <Mono key="id">{m.id}</Mono>,
      t.minPromptTokens > 0 ? `提示超過 ${(t.minPromptTokens - 1).toLocaleString("en-US")} token` : "",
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
          minWidth={900}
          columns={[{ label: "模型名稱（填入 model 欄位）" }, { label: "適用條件" }, { label: "輸入", align: "right" }, { label: "輸出", align: "right" }, { label: "快取讀取", align: "right" }, { label: "快取寫入 5 分鐘", align: "right" }, { label: "快取寫入 1 小時", align: "right" }]}
          rows={rows}
        />
        <div className="flex flex-wrap gap-4">
          <div className="card min-w-0 flex-[1_1_360px] p-5">
            <h2 className="mb-2 text-[15px] font-[650]">費用怎麼算</h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-mut">
              <li>輸出 token 包含模型的思考 token。</li>
              <li>有「適用條件」的價格，整個請求都改用那一列的單價。</li>
              <li>上游回錯誤時不收費。</li>
              <li>串流中途取消仍以完整回應計費。</li>
            </ul>
          </div>
          <div className="card min-w-0 flex-[1_1_360px] p-5">
            <h2 className="mb-2 text-[15px] font-[650]">兩種介面</h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-mut">
              <li>
                <Mono>/v1/chat/completions</Mono>：OpenAI 相容，文字與圖片、串流。
              </li>
              <li>
                <Mono>/v1/messages</Mono>：Anthropic 原生，另支援工具呼叫與提示快取。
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
