import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DepositPanel } from "@/components/DepositPanel";
import { PageHeader } from "@/components/ui";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "儲值" };

export default async function Deposit() {
  if (!(await getSession())) redirect("/");
  return (
    <>
      <PageHeader title="儲值" sub="以 Solana 上的 USDC 儲值使用額度。" />
      <DepositPanel />
    </>
  );
}
