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
  { label: "入金與帳本", href: "/admin/ledger", short: "帳本", icon: "book" },
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const s = await requireAdminPage();
  return (
    <Shell items={NAV} session={s} cluster={null} admin navLabel="後臺選單">
      {children}
    </Shell>
  );
}
