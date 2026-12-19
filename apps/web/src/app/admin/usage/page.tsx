import type { Metadata } from "next";
import { PerformanceReport } from "@/components/PerformanceReport";
import { PageHeader } from "@/components/ui";
import { requireAdminPage } from "@/server/admin";
import type { Search } from "@/server/performance";

export const metadata: Metadata = { title: "用量統計" };

export default async function AdminUsage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdminPage();
  return (
    <>
      <PageHeader title="用量統計" sub="比較用量與活躍帳號，查看供應商及模型的獲利貢獻。預設排除內部服務。" />
      <PerformanceReport sp={await searchParams} />
    </>
  );
}
