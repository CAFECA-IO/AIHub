import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminCredit } from "@/components/AdminCredit";
import { PageHeader } from "@/components/ui";
import { isAdmin } from "@/server/admin";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "管理" };

/** 管理後臺的其餘頁面（供應商與模型、用量統計、成本與收入等）尚未實作，目前只有手動調整額度 */
export default async function Admin() {
  const s = await getSession();
  if (!s) redirect("/");
  if (!isAdmin(s.account)) notFound();
  return (
    <>
      <PageHeader title="管理" sub="目前只提供手動調整額度；其餘後臺功能陸續加入。" />
      <AdminCredit self={s.account} />
    </>
  );
}
