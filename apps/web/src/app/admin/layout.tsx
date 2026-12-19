import type { ReactNode } from "react";
import type { NavItem } from "@/components/Nav";
import { Shell } from "@/components/Shell";
import { requireAdminPage } from "@/server/admin";

export const dynamic = "force-dynamic";

const NAV: NavItem[] = [
  { label: "營運總覽", href: "/admin", short: "總覽", icon: "home", exact: true },
  { label: "用量統計", href: "/admin/usage", short: "用量", icon: "chart" },
  { label: "供應商與模型", href: "/admin/providers", short: "模型", icon: "cube" },
  { label: "使用者", href: "/admin/users", icon: "users" },
  // Info: (20261219 - Luphia) 手機版收進「更多」
  { label: "成本與收入", href: "/admin/finance" },
  { label: "內部服務金鑰", href: "/admin/internal" },
  { label: "Locutus 節點", href: "/admin/locutus" },
  { label: "優惠券", href: "/admin/coupons" },
  { label: "入金與帳本", href: "/admin/ledger" },
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const s = await requireAdminPage();
  return (
    <Shell items={NAV} session={s} cluster={null} admin navLabel="後臺選單">
      {children}
    </Shell>
  );
}
