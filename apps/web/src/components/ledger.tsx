export const LEDGER_TYPE: Record<string, { label: string; kind: "ok" | "warn" | "mute" | "acc" }> = {
  deposit: { label: "入金", kind: "ok" },
  fee: { label: "手續費", kind: "warn" },
  reserve: { label: "預扣", kind: "mute" },
  settle: { label: "結算", kind: "mute" },
  adjust: { label: "手動調整", kind: "acc" },
  coupon: { label: "優惠券", kind: "ok" },
  coupon_expire: { label: "點數失效", kind: "warn" },
  plan_fee: { label: "月費", kind: "acc" },
};

/** Info: (20261219 - Luphia) 帶正負號的金額：+$1.00、−$0.042 */
export function signedUsd(micro: bigint): string {
  const abs = micro < 0n ? -micro : micro;
  const text = (Number(abs) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return `${micro < 0n ? "−" : "+"}$${text}`;
}
