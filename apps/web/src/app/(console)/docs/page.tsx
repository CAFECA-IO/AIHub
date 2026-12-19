import type { Metadata } from "next";
import { DocsToc, type TocGroup } from "@/components/DocsToc";
import { API_DOC } from "@/generated/api-doc";
import { renderMarkdown } from "@/lib/markdown";

export const metadata: Metadata = { title: "API 文件" };

/**
 * Info: (20261219 - Luphia) 目錄的分組，依 docs/API.md 的第二層標題文字對應。
 * 沒列在這裡的新章節會放進「其他」，不會從目錄消失；新增章節時記得補進來。
 */
const GROUPS: { label: string; sections: string[] }[] = [
  { label: "入門", sections: ["開始使用", "驗證", "端點一覽"] },
  { label: "呼叫模型", sections: ["模型與價格", "Chat Completions", "Messages（Anthropic 原生）", "串流"] },
  { label: "帳號與付款", sections: ["金鑰資訊", "代理自行開帳號", "儲值", "計費與額度", "月費方案與加值服務"] },
  { label: "參考", sections: ["錯誤"] },
];

function buildToc(headings: { id: string; text: string; level: number }[]): TocGroup[] {
  const sections: { id: string; text: string; subs: { id: string; text: string }[] }[] = [];
  for (const h of headings) {
    if (h.level === 2) sections.push({ id: h.id, text: h.text, subs: [] });
    else if (h.level === 3 && sections.length) sections[sections.length - 1]!.subs.push({ id: h.id, text: h.text });
  }
  const used = new Set<string>();
  const groups: TocGroup[] = GROUPS.map((g) => ({
    label: g.label,
    sections: g.sections.flatMap((t) => {
      const s = sections.find((x) => x.text === t);
      if (!s) return [];
      used.add(s.id);
      return [s];
    }),
  }));
  const rest = sections.filter((s) => !used.has(s.id));
  if (rest.length) groups.push({ label: "其他", sections: rest });
  return groups.filter((g) => g.sections.length);
}

/** Info: (20261219 - Luphia) 內容來自 repo 的 docs/API.md（建置時帶入），那是 API 文件的單一來源 */
export default function Docs() {
  const { nodes, headings } = renderMarkdown(API_DOC);
  return (
    <div id="top" className="md:grid md:grid-cols-[240px_minmax(0,1fr)] md:items-start md:gap-10">
      <DocsToc groups={buildToc(headings)} />
      {/* Info: (20261219 - Luphia) 手機上標題要讓出頂端固定的章節列 */}
      <article className="flex min-w-0 flex-col gap-3.5 [&_h2]:scroll-mt-16 [&_h3]:scroll-mt-16 md:[&_h2]:scroll-mt-4 md:[&_h3]:scroll-mt-4">{nodes}</article>
    </div>
  );
}
