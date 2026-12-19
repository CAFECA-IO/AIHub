import Link from "next/link";
import type { ReactNode } from "react";

export const short = (account: string) => `${account.slice(0, 6)}…${account.slice(-4)}`;

/** Info: (20261219 - Luphia) 帳號地址，連到後臺的使用者頁 */
export function AccountLink({ account }: { account: string }) {
  return (
    <Link href={`/admin/users/${account}`} className="font-mono text-[13px]" title={account}>
      {short(account)}
    </Link>
  );
}

export function Pager({ page, totalPages, href }: { page: number; totalPages: number; href: (page: number) => string }) {
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-end gap-2">
      <span className="text-xs text-mut">
        第 {page}／{totalPages} 頁
      </span>
      {page > 1 && (
        <Link href={href(page - 1)} className="btn btn-ghost">
          上一頁
        </Link>
      )}
      {page < totalPages && (
        <Link href={href(page + 1)} className="btn btn-ghost">
          下一頁
        </Link>
      )}
    </div>
  );
}

export function Select({ name, label, value, options }: { name: string; label: string; value: string; options: [string, string][] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`f-${name}`} className="label">
        {label}
      </label>
      <select id={`f-${name}`} name={name} defaultValue={value} className="input">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Dl({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-mut">{k}</dt>
          <dd className="m-0 min-w-0 text-right [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const pageOf = (v: string | string[] | undefined) => Math.max(1, Math.min(100_000, Number.parseInt(typeof v === "string" ? v : "", 10) || 1));
export const one = (sp: Record<string, string | string[] | undefined>, k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
