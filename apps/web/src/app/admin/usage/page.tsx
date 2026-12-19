import type { Metadata } from "next";
import { PerformanceReport } from "@/components/PerformanceReport";
import { requireAdminPage } from "@/server/admin";
import type { Search } from "@/server/performance";

export const metadata: Metadata = { title: "用量統計" };

export default async function AdminUsage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdminPage();
  return <PerformanceReport sp={await searchParams} />;
}
