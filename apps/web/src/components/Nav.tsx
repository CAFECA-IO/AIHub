"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export interface NavItem {
  label: string;
  href: string;
  /** 手機底部分頁列的短標籤與圖示；沒有的項目收在「更多」之下 */
  short?: string;
  icon?: "home" | "wallet" | "key" | "chart";
}

const ICON: Record<string, ReactNode> = {
  home: (
    <>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20h5v-6h4v6h5V9.5" />
    </>
  ),
  wallet: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M3 10h18M16 14.5h2" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 9-9M16 7l3 3" />
    </>
  ),
  chart: <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.4" />
      <circle cx="12" cy="12" r="1.4" />
      <circle cx="19" cy="12" r="1.4" />
    </>
  ),
};

const Icon = ({ name }: { name: string }) => (
  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICON[name]}
  </svg>
);

const isActive = (path: string, href: string) => path === href || path.startsWith(`${href}/`);
const tab = (on: boolean) => `whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold hover:no-underline ${on ? "bg-on text-onink" : "text-mut hover:text-ink"}`;

/** 桌面：頁首下方的分頁列。手機：「更多」群組的頁面上方顯示該群組的橫向分頁。 */
export function NavTabs({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const more = items.filter((i) => !i.icon);
  const inMore = more.some((i) => isActive(path, i.href));
  return (
    <>
      <nav aria-label="主選單" className="mb-[18px] hidden flex-wrap gap-1 md:flex">
        {items.map((i) => (
          <Link key={i.href} href={i.href} aria-current={isActive(path, i.href) ? "page" : undefined} className={tab(isActive(path, i.href))}>
            {i.label}
          </Link>
        ))}
      </nav>
      {inMore && (
        <nav aria-label="更多" className="-mx-4 mb-3.5 flex gap-1 overflow-x-auto px-4 md:hidden">
          {more.map((i) => (
            <Link key={i.href} href={i.href} aria-current={isActive(path, i.href) ? "page" : undefined} className={`${tab(isActive(path, i.href))} py-2.5`}>
              {i.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}

/** 手機底部的分頁列：有圖示的項目，加上通往其餘頁面的「更多」 */
export function BottomNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const primary = items.filter((i) => i.icon);
  const more = items.filter((i) => !i.icon);
  const cell = (on: boolean) => `flex min-h-11 flex-1 flex-col items-center gap-[3px] rounded-[10px] py-1.5 text-[10.5px] font-semibold hover:no-underline ${on ? "bg-on text-onink" : "text-mut"}`;
  return (
    <nav aria-label="主選單" className="fixed inset-x-0 bottom-0 z-10 flex gap-1 border-t border-line bg-bg px-2.5 pb-[max(10px,env(safe-area-inset-bottom))] pt-1.5 md:hidden">
      {primary.map((i) => (
        <Link key={i.href} href={i.href} aria-current={isActive(path, i.href) ? "page" : undefined} className={cell(isActive(path, i.href))}>
          <Icon name={i.icon!} />
          {i.short ?? i.label}
        </Link>
      ))}
      {more[0] && (
        <Link href={more[0].href} className={cell(more.some((i) => isActive(path, i.href)))}>
          <Icon name="more" />
          更多
        </Link>
      )}
    </nav>
  );
}
