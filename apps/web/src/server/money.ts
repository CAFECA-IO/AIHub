import { usdToMicro } from "@aihub/billing";

/** Info: (20261219 - Luphia) 選填的美元金額：空字串為 null；格式錯誤或超出範圍回傳錯誤訊息字串 */
export function optionalUsd(raw: unknown, label: string): bigint | null | { error: string } {
  const v = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  if (v === "") return null;
  let micro: bigint;
  try {
    micro = usdToMicro(v);
  } catch {
    return { error: `${label}需為數字，最多 6 位小數` };
  }
  if (micro <= 0n || micro > 1_000_000n * 1_000_000n) return { error: `${label}需大於 0，且不超過 1,000,000 USD` };
  return micro;
}
