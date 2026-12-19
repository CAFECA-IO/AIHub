import Link from "next/link";
import type { ReactNode } from "react";
import { Brand } from "./Brand";
import { LogoutButton } from "./LogoutButton";
import { BottomNav, NavTabs, type NavItem } from "./Nav";
import { ThemeToggle } from "./ThemeToggle";

/** Info: (20261219 - Luphia) 前臺與後臺共用的外框：頂部列、分頁列、手機的底部分頁列 */
export function Shell({
  items,
  session,
  cluster,
  admin = false,
  navLabel,
  children,
}: {
  items: NavItem[];
  session: { account: string; handle: string | null } | null;
  cluster: string | null;
  /** Info: (20261219 - Luphia) 後臺：字標旁改標示「管理後臺」，並提供回到使用者介面的連結 */
  admin?: boolean;
  navLabel?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-dvh">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-2.5 md:px-6">
        <div className="flex items-center gap-2.5">
          <Brand cluster={admin ? null : cluster} href={admin ? "/admin" : session ? "/dashboard" : "/"} />
          {admin && <span className="rounded-full border border-line2 px-2 py-px text-[11px] font-semibold tracking-[.04em] text-warn">管理後臺</span>}
        </div>
        <div className="flex items-center gap-3">
          {admin && (
            <Link href="/dashboard" className="text-[13px]">
              使用者介面
            </Link>
          )}
          <ThemeToggle />
          {session ? (
            <>
              <span className="hidden text-[13px] text-ink2 sm:inline" title={session.account}>
                {session.handle ? `@${session.handle} ` : ""}
                <span className="font-mono text-xs text-mut">
                  {session.account.slice(0, 6)}…{session.account.slice(-4)}
                </span>
              </span>
              <LogoutButton />
            </>
          ) : (
            <Link href="/" className="btn btn-sm">
              登入
            </Link>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-[1280px] px-4 pb-28 pt-4 md:px-6 md:pb-12 md:pt-5">
        <NavTabs items={items} label={navLabel} />
        {children}
      </main>
      {session && <BottomNav items={items} label={navLabel} />}
    </div>
  );
}
