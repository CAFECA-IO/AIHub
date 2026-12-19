import type { ReactNode } from "react";

/**
 * Info: (20261219 - Luphia) 只支援 docs/API.md 用到的 Markdown：#–### 標題、段落、無序與有序清單、表格、
 * 圍欄程式碼、引言，以及行內的 `程式碼`、**粗體**、[連結](網址)。
 * 內容來自 repo 內的文件（建置時帶入），不是使用者輸入；仍然一律輸出為 React 節點，不插入 HTML。
 */
export interface Heading {
  id: string;
  text: string;
  level: number;
}

const slug = (text: string, used: Set<string>): string => {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "section";
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
};

function inline(text: string, key = ""): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}${i++}`;
    if (m[1] !== undefined) out.push(<code key={k} className="rounded-[5px] bg-mutb px-1.5 py-px font-mono text-[13px]">{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k}>{inline(m[2], `${k}-`)}</strong>);
    else if (m[3] !== undefined && m[4] !== undefined) {
      // Info: (20261219 - Luphia) 只接受站內路徑與 http(s) 連結
      const href = /^(https?:\/\/|\/|#)/.test(m[4]) ? m[4] : "#";
      out.push(
        <a key={k} href={href}>
          {inline(m[3], `${k}-`)}
        </a>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export function renderMarkdown(md: string): { nodes: ReactNode[]; headings: Heading[] } {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const nodes: ReactNode[] = [];
  const headings: Heading[] = [];
  const used = new Set<string>();
  let i = 0;
  const key = () => `b${nodes.length}`;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = /^```/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!)) body.push(lines[i++]!);
      i++;
      nodes.push(
        <pre key={key()} className="m-0 overflow-x-auto rounded-[10px] border border-line bg-field px-4 py-3.5 font-mono text-[13px] leading-relaxed text-ink2">
          {body.join("\n")}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      const text = h[2]!.trim();
      const id = slug(text, used);
      headings.push({ id, text, level });
      const content = inline(text);
      if (level === 1) nodes.push(<h1 key={key()} id={id} className="m-0 text-xl font-bold md:text-[22px]">{content}</h1>);
      else if (level === 2) nodes.push(<h2 key={key()} id={id} className="m-0 scroll-mt-4 pt-4 text-lg font-[650]">{content}</h2>);
      else nodes.push(<h3 key={key()} id={id} className="m-0 scroll-mt-4 pt-1 text-[15px] font-[650]">{content}</h3>);
      i++;
      continue;
    }
    if (/^\|/.test(line) && /^\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      // Info: (20261219 - Luphia) 四欄以上的表格在窄螢幕改成逐筆卡片：第一欄當標題，其餘欄以「表頭：內容」列出，不必橫向捲動
      const stack = head.length >= 4;
      nodes.push(
        <div key={key()} className={`card overflow-x-auto ${stack ? "hidden md:block" : ""}`}>
          <table className="tbl [&_th:first-child]:whitespace-nowrap" style={{ minWidth: head.length > 3 ? 640 : undefined }}>
            <thead>
              <tr>
                {head.map((c, j) => (
                  <th key={j} scope="col">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {head.map((_, j) => (
                    <td key={j}>{inline(r[j] ?? "")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      if (stack) {
        nodes.push(
          <ul key={key()} className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
            {rows.map((r, ri) => (
              <li key={ri} className="card px-3.5 py-3">
                <p className="m-0 mb-1.5 text-xs text-mut">
                  {inline(head[0]!)}：<span className="text-[15px] font-semibold text-ink">{inline(r[0] ?? "")}</span>
                </p>
                <dl className="m-0 flex flex-col gap-1.5">
                  {head.slice(1).map((h, j) => (
                    <div key={j} className="flex flex-col">
                      <dt className="text-xs text-mut">{inline(h)}</dt>
                      <dd className="m-0 break-words text-ink2">{inline(r[j + 1] ?? "")}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>,
        );
      }
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) body.push(lines[i++]!.replace(/^>\s?/, ""));
      nodes.push(
        <p key={key()} className="note m-0 bg-warnb">
          {inline(body.join(" "))}
        </p>,
      );
      continue;
    }
    const li = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2]!);
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]!);
        if (m) items.push(m[3]!);
        else if (/^\s{2,}\S/.test(lines[i]!) && items.length) items[items.length - 1] += ` ${lines[i]!.trim()}`;
        else break;
        i++;
      }
      const cls = "m-0 flex flex-col gap-1.5 pl-5 text-ink2";
      const children = items.map((t, j) => <li key={j}>{inline(t)}</li>);
      nodes.push(ordered ? <ol key={key()} className={`${cls} list-decimal`}>{children}</ol> : <ul key={key()} className={`${cls} list-disc`}>{children}</ul>);
      continue;
    }
    // Info: (20261219 - Luphia) 第一行一定收進段落：沒有被上面任何區塊接手的行（例如表格中間多了空行，後半段沒有表頭）
    // Info: (20261219 - Luphia) 若不先收下，迴圈不會前進，會無限產生空段落直到記憶體用完（2026-12-13 正式站 /docs 因此當掉）
    const para: string[] = [lines[i++]!.trim()];
    while (i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,3}\s|```|\||>\s?|\s*([-*]|\d+\.)\s)/.test(lines[i]!)) para.push(lines[i++]!.trim());
    nodes.push(
      <p key={key()} className="m-0 text-ink2">
        {inline(para.join(" "))}
      </p>,
    );
  }
  return { nodes, headings };
}
