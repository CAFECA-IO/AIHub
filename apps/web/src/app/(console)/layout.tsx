import type { ReactNode } from "react";
import type { NavItem } from "@/components/Nav";
import { Shell } from "@/components/Shell";
import { isAdmin } from "@/server/admin";
import { depositCluster } from "@/server/cluster";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

const NAV: NavItem[] = [
  { label: "總覽", href: "/dashboard", icon: "home" },
  { label: "儲值", href: "/deposit", icon: "wallet" },
  { label: "API 金鑰", href: "/keys", short: "金鑰", icon: "key" },
  { label: "用量", href: "/usage", icon: "chart" },
  { label: "方案", href: "/plan" },
  { label: "知識經驗", href: "/knowledge" },
  { label: "模型與價格", href: "/models" },
  { label: "API 文件", href: "/docs" },
];
const PUBLIC_NAV: NavItem[] = NAV.filter((i) => i.href === "/models" || i.href === "/docs");

/** Info: (20261219 - Luphia) 主控台的外框。模型與價格、API 文件不需要登入也能看；其餘頁面各自檢查登入。 */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const [s, cluster] = await Promise.all([getSession(), depositCluster()]);
  const items = s ? (isAdmin(s.account) ? [...NAV, { label: "管理後臺", href: "/admin" }] : NAV) : PUBLIC_NAV;
  return (
    <Shell items={items} session={s} cluster={cluster}>
      {children}
    </Shell>
  );
}
