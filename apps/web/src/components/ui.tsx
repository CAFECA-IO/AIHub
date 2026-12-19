import type { ReactNode } from "react";

export const usd = (micro: bigint, maxFraction = 6) =>
  (Number(micro) / 1_000_000).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: maxFraction });
export const num = (n: number) => n.toLocaleString("en-US");
/** Info: (20261219 - Luphia) 1,234 → 1,234；1,840,000 → 1.84M */
export const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 10_000 ? `${(n / 1000).toFixed(1)}K` : num(n));

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-[18px] flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="m-0 text-xl font-bold md:text-[22px]">{title}</h1>
        {sub && <p className="mt-1 text-mut">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Kpi({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="card min-w-0 flex-[1_1_140px] px-4 py-3.5 md:flex-[1_1_170px]">
      <p className="text-xs text-mut">{label}</p>
      <p className="mt-0.5 text-[19px] font-[650] tabular-nums md:text-[22px]">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-mut">{sub}</p>}
    </div>
  );
}

export function Chip({ kind = "mute", title, children }: { kind?: "ok" | "warn" | "bad" | "mute" | "acc"; title?: string; children: ReactNode }) {
  return (
    <span className={`chip chip-${kind}`} title={title}>
      {children}
    </span>
  );
}

export function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-[650]">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export interface Column {
  label: string;
  align?: "right";
}

/**
 * Info: (20261219 - Luphia) 資料表。寬螢幕是表格；手機上四欄以上的表格改成逐筆的清單（每筆第一欄為標題，其餘為「欄位名 … 值」）。
 * rows 的每一列需與 columns 等長。
 */
export function DataTable({ columns, rows, foot, empty, minWidth = 640 }: { columns: Column[]; rows: ReactNode[][]; foot?: ReactNode[]; empty?: string; minWidth?: number }) {
  if (rows.length === 0) return <p className="card p-4 text-mut">{empty ?? "沒有資料。"}</p>;
  const asList = columns.length > 3;
  const tr = (cells: ReactNode[], key: string | number) => (
    <tr key={key}>
      {cells.map((c, i) =>
        i === 0 ? (
          <th key={i} scope="row" className={columns[i]?.align === "right" ? "r" : undefined}>
            {c}
          </th>
        ) : (
          <td key={i} className={columns[i]?.align === "right" ? "r" : undefined}>
            {c}
          </td>
        ),
      )}
    </tr>
  );
  const item = (cells: ReactNode[], key: string | number, first: boolean, bold = false) => (
    <div key={key} className={`flex flex-col gap-1.5 px-3.5 py-3 ${first ? "" : "border-t border-line"}`}>
      <div className="font-[650] [overflow-wrap:anywhere]">{cells[0]}</div>
      {cells.slice(1).map((c, i) =>
        c === "" || c === null || c === undefined ? null : (
          <div key={i} className="flex items-center justify-between gap-3">
            <span className="whitespace-nowrap text-xs text-mut">{columns[i + 1]?.label}</span>
            <span className={`min-w-0 text-right tabular-nums [overflow-wrap:anywhere] ${bold ? "font-[650]" : ""}`}>{c}</span>
          </div>
        ),
      )}
    </div>
  );
  return (
    <>
      <div className={`card overflow-x-auto ${asList ? "hidden md:block" : ""}`}>
        <table className="tbl" style={asList ? { minWidth } : undefined}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.label} scope="col" className={c.align === "right" ? "r" : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{rows.map((r, i) => tr(r, i))}</tbody>
          {foot && <tfoot className="font-[650]">{tr(foot, "foot")}</tfoot>}
        </table>
      </div>
      {asList && (
        <div className="card md:hidden">
          {rows.map((r, i) => item(r, i, i === 0))}
          {foot && item(foot, "foot", false, true)}
        </div>
      )}
    </>
  );
}

/** Info: (20261219 - Luphia) 長條圖。手機上只顯示最後 7 筆。 */
export function Bars({ data, label }: { data: { label: string; value: number; display: string }[]; label: string }) {
  const max = Math.max(...data.map((d) => d.value), 0);
  const summary = data.map((d) => `${d.label} ${d.display}`).join("、");
  return (
    <div role="img" aria-label={`${label}：${summary}`} className="flex h-40 items-end gap-2.5">
      {data.map((d, i) => (
        <div key={d.label} className={`min-w-0 flex-1 flex-col items-center gap-1.5 ${i < data.length - 7 ? "hidden md:flex" : "flex"}`}>
          <span className="text-[11px] tabular-nums text-mut">{d.display}</span>
          <div className="w-full max-w-11 rounded-t-[3px] bg-bar" style={{ height: max > 0 ? Math.max(4, Math.round((d.value / max) * 110)) : 4 }} />
          <span className="text-[11px] text-mut">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Code({ children }: { children: string }) {
  return <pre className="m-0 overflow-x-auto rounded-[10px] border border-line bg-field px-4 py-3.5 font-mono text-[13px] leading-relaxed text-ink2">{children}</pre>;
}

export const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono text-[13px]">{children}</span>;
