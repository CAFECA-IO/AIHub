import { notFound, redirect } from "next/navigation";
import { jsonError } from "./http";
import { getSession, type Session } from "./session";

/** Info: (20261219 - Luphia) 管理者名單：AIHUB_ADMIN_ACCOUNTS（逗號分隔的 CAFECA 身分合約地址） */
export function isAdmin(account: string): boolean {
  return (process.env.AIHUB_ADMIN_ACCOUNTS ?? "")
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .includes(account.toLowerCase());
}

/**
 * Info: (20261219 - Luphia) 後臺頁面用：未登入轉回首頁；不是管理者回 404，不透露後臺的存在。
 * 後臺的每一頁都要自己呼叫，不能只靠 layout：layout 不會在每次換頁時重新執行。
 */
export async function requireAdminPage(): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/");
  if (!isAdmin(s.account)) notFound();
  return s;
}

/** Info: (20261219 - Luphia) 後臺 API 用：回傳管理者的 session，或應該直接回給呼叫端的錯誤回應 */
export async function requireAdminApi(): Promise<Session | Response> {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  if (!isAdmin(s.account)) return jsonError(403, "forbidden", "需要管理者權限");
  return s;
}

/** Info: (20261219 - Luphia) 管理者的操作留下一行紀錄（誰、對誰、做了什麼），不含任何金鑰或內容 */
export function logAdminAction(actor: string, action: string, detail: Record<string, unknown>): void {
  console.log(JSON.stringify({ event: "admin_action", actor, action, ...detail, at: new Date().toISOString() }));
}
