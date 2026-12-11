import type { Metadata } from "next";
import { API_DOC } from "@/generated/api-doc";
import { renderMarkdown } from "@/lib/markdown";

export const metadata: Metadata = { title: "API 文件" };

/** 內容來自 repo 的 docs/API.md（建置時帶入），那是 API 文件的單一來源 */
export default function Docs() {
  const { nodes, headings } = renderMarkdown(API_DOC);
  const toc = headings.filter((h) => h.level === 2);
  return (
    <div className="flex flex-wrap-reverse items-start gap-x-10 gap-y-4">
      <article className="flex min-w-0 flex-[999_1_520px] flex-col gap-3.5">{nodes}</article>
      <nav aria-label="本頁目錄" className="flex flex-[1_0_180px] flex-col gap-0.5 md:sticky md:top-4">
        <p className="mb-1.5 text-xs font-semibold text-mut">本頁內容</p>
        {toc.map((h) => (
          <a key={h.id} href={`#${h.id}`} className="flex min-h-8 items-center text-mut hover:text-ink">
            {h.text}
          </a>
        ))}
      </nav>
    </div>
  );
}
