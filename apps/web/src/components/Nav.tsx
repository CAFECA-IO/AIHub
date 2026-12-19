"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export interface NavItem {
  label: string;
  href: string;
  /** Info: (20261219 - Luphia) 手機底部分頁列的短標籤與圖示；沒有的項目收在「更多」之下 */
  short?: string;
  /** Info: (20261219 - Luphia) 只在路徑完全相同時標示為目前頁面 */
  exact?: boolean;
  icon?: "home" | "wallet" | "key" | "chart" | "users" | "book" | "cube";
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
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.700.8 2.700 2.5 3 5.2" />
    </>
  ),
  book: (
    <>
      <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" />
      <path d="M5 17a3 3 0 0 1 3-3h11M9 8h6" />
    </>
  ),
  cube: (
    <>
      <path d="M12 3 4 7.5v9L12 21l8-4.500v-9z" />
      <path d="M4 7.5 12 12l8-4.500M12 12v9" />
    </>
  ),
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

/** Info: (20261219 - Luphia) 分頁是否為目前頁面。exact 的項目（例如 /admin）只在路徑完全相同時才算。 */
const isActive = (path: string, i: { href: string; exact?: boolean }) => path === i.href || (!i.exact && path.startsWith(`${i.href}/`));
const tab = (on: boolean) => `whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold hover:no-underline ${on ? "bg-on text-onink" : "text-mut hover:text-ink"}`;

/** Info: (20261219 - Luphia) 桌面：頁首下方的分頁列。手機：「更多」群組的頁面上方顯示該群組的橫向分頁。 */
export function NavTabs({ items, label = "主選單" }: { items: NavItem[]; label?: string }) {
  const path = usePathname();
  const more = items.filter((i) => !i.icon);
  const inMore = more.some((i) => isActive(path, i));
  return (
    <>
      <nav aria-label={label} className="mb-[18px] hidden flex-wrap gap-1 md:flex">
        {items.map((i) => (
          <Link key={i.href} href={i.href} aria-current={isActive(path, i) ? "page" : undefined} className={tab(isActive(path, i))}>
            {i.label}
          </Link>
        ))}
      </nav>
      {inMore && (
        <nav aria-label="更多" className="-mx-4 mb-3.5 flex gap-1 overflow-x-auto px-4 md:hidden">
          {more.map((i) => (
            <Link key={i.href} href={i.href} aria-current={isActive(path, i) ? "page" : undefined} className={`${tab(isActive(path, i))} py-2.5`}>
              {i.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}

/** Info: (20261219 - Luphia) 手機底部的分頁列：有圖示的項目，加上通往其餘頁面的「更多」 */
export function BottomNav({ items, label = "主選單" }: { items: NavItem[]; label?: string }) {
  const path = usePathname();
  const primary = items.filter((i) => i.icon);
  const more = items.filter((i) => !i.icon);
  const cell = (on: boolean) => `flex min-h-11 flex-1 flex-col items-center gap-[3px] rounded-[10px] py-1.5 text-[10.5px] font-semibold hover:no-underline ${on ? "bg-on text-onink" : "text-mut"}`;
  return (
    <nav aria-label={label} className="fixed inset-x-0 bottom-0 z-10 flex gap-1 border-t border-line bg-bg px-2.5 pb-[max(10px,env(safe-area-inset-bottom))] pt-1.5 md:hidden">
      {primary.map((i) => (
        <Link key={i.href} href={i.href} aria-current={isActive(path, i) ? "page" : undefined} className={cell(isActive(path, i))}>
          <Icon name={i.icon!} />
          {i.short ?? i.label}
        </Link>
      ))}
      {more[0] && (
        <Link href={more[0].href} className={cell(more.some((i) => isActive(path, i)))}>
          <Icon name="more" />
          更多
        </Link>
      )}
    </nav>
  );
}
