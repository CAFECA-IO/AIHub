import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { KeysPanel } from "@/components/KeysPanel";
import { PageHeader } from "@/components/ui";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "API 金鑰" };

export default async function Keys() {
  const s = await getSession();
  if (!s) redirect("/");
  return (
    <>
      <PageHeader title="API 金鑰" sub="金鑰只在建立時顯示一次，請立即保存。" />
      <KeysPanel canCreate={!s.recoveryPending} />
    </>
  );
}
