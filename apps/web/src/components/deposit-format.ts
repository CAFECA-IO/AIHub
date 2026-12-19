import { formatUnits } from "viem";

/** Info: (20261219 - Luphia) 入金紀錄的顯示：鏈上數量與交易連結。BOLT 是 18 位小數；舊的 USDC 測試紀錄是 6 位。 */
export function depositAmount(d: { symbol: string; amountRaw: string | bigint }): string {
  const text = formatUnits(BigInt(d.amountRaw), d.symbol === "USDC" ? 6 : 18);
  const [int, frac = ""] = text.split(".");
  const shown = frac.slice(0, 6).replace(/0+$/, "");
  return `${Number(int).toLocaleString("en-US")}${shown ? `.${shown}` : ""} ${d.symbol}`;
}

/** Info: (20261219 - Luphia) 交易在區塊鏈瀏覽器的網址；沒有可用的瀏覽器時回傳 null */
export function depositTxUrl(d: { chain: string; txHash: string }, explorerUrl: string | null | undefined): string | null {
  if (d.chain.startsWith("solana:")) return `https://explorer.solana.com/tx/${d.txHash}?cluster=${encodeURIComponent(d.chain.slice(7))}`;
  return explorerUrl ? `${explorerUrl.replace(/\/+$/, "")}/tx/${d.txHash}` : null;
}

/** Info: (20261219 - Luphia) 牌價（一個完整單位折合多少 micro-USD）→ USD，最多 6 位小數 */
export const rateUsd = (rateMicro: string | bigint): string => (Number(rateMicro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
