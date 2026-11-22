/** 管理者名單：AIHUB_ADMIN_ACCOUNTS（逗號分隔的 CAFECA 身分合約地址） */
export function isAdmin(account: string): boolean {
  return (process.env.AIHUB_ADMIN_ACCOUNTS ?? "")
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .includes(account.toLowerCase());
}
