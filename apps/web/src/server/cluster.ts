import { getChainState } from "@aihub/db";
import { db } from "./db";

/** chain-worker 寫入的鏈上設定快照中的網路名稱；入金功能未設定時為 null */
export async function depositCluster(): Promise<string | null> {
  try {
    const raw = await getChainState(db(), "deposit_config");
    return raw ? ((JSON.parse(raw) as { cluster?: string }).cluster ?? null) : null;
  } catch {
    return null;
  }
}

/** 本月一日 00:00（台北時間）對應的時間點 */
export function monthStart(now = new Date()): Date {
  const tpe = new Date(now.getTime() + 8 * 3600_000);
  return new Date(Date.UTC(tpe.getUTCFullYear(), tpe.getUTCMonth(), 1) - 8 * 3600_000);
}

/** n 天前的 00:00（台北時間）；n = 0 為今天 */
export function daysAgoStart(n: number, now = new Date()): Date {
  const tpe = new Date(now.getTime() + 8 * 3600_000);
  return new Date(Date.UTC(tpe.getUTCFullYear(), tpe.getUTCMonth(), tpe.getUTCDate() - n) - 8 * 3600_000);
}

export const fmtTime = (d: Date) => d.toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "Asia/Taipei" });
/** 台北時間的日期，例如 2027/01/10 */
export const fmtDate = (d: Date) => d.toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Taipei" });
