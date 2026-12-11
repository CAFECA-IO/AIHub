import Link from "next/link";
import type { ReactNode } from "react";
import { Brand } from "@/components/Brand";
import { LogoutButton } from "@/components/LogoutButton";
import { BottomNav, NavTabs, type NavItem } from "@/components/Nav";
import { ThemeToggle } from "@/components/ThemeToggle";
import { isAdmin } from "@/server/admin";
import { depositCluster } from "@/server/cluster";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

const NAV: NavItem[] = [
  { label: "總覽", href: "/dashboard", icon: "home" },
  { label: "儲值", href: "/deposit", icon: "wallet" },
  { label: "API 金鑰", href: "/keys", short: "金鑰", icon: "key" },
  { label: "用量", href: "/usage", icon: "chart" },
  { label: "模型與價格", href: "/models" },
  { label: "API 文件", href: "/docs" },
];
const PUBLIC_NAV: NavItem[] = NAV.filter((i) => i.href === "/models" || i.href === "/docs");

/** 主控台的外框。模型與價格、API 文件不需要登入也能看；其餘頁面各自檢查登入。 */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const [s, cluster] = await Promise.all([getSession(), depositCluster()]);
  const admin = s ? isAdmin(s.account) : false;
  const items = s ? (admin ? [...NAV, { label: "管理", href: "/admin" }] : NAV) : PUBLIC_NAV;

  return (
    <div className="min-h-dvh">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-2.5 md:px-6">
        <Brand cluster={cluster} href={s ? "/dashboard" : "/"} />
        <div className="flex items-center gap-3">
          <ThemeToggle />
          {s ? (
            <>
              <span className="hidden text-[13px] text-ink2 sm:inline" title={s.account}>
                {s.handle ? `@${s.handle} ` : ""}
                <span className="font-mono text-xs text-mut">
                  {s.account.slice(0, 6)}…{s.account.slice(-4)}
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
        <NavTabs items={items} />
        {children}
      </main>
      {s && <BottomNav items={items} />}
    </div>
  );
}
