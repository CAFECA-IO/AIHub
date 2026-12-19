import { usdToMicro } from "@aihub/billing";
import { adjustBalance, getBalanceMicro } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";

const MAX_ADJUST_MICRO = 100_000n * 1_000_000n; // Info: (20261219 - Luphia) 單次上限 100,000 USD，防止打錯位數

/** Info: (20261219 - Luphia) 管理者手動調整額度（正數加值、負數扣回）。在入金功能上線前用來測試，之後用於人工更正。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  const body = (await req.json().catch(() => null)) as { account?: unknown; amountUsd?: unknown; note?: unknown } | null;
  const account = typeof body?.account === "string" ? body.account.trim().toLowerCase() : "";
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  if (!/^0x[0-9a-f]{40}$/.test(account)) return jsonError(400, "invalid_account", "帳號需為 0x 開頭的 40 位十六進位地址");
  if (note.length < 1 || note.length > 200) return jsonError(400, "invalid_note", "請填寫 1 到 200 字的原因");

  let amountMicro: bigint;
  try {
    amountMicro = usdToMicro(String(body?.amountUsd ?? "").trim());
  } catch {
    return jsonError(400, "invalid_amount", "金額需為數字，最多 6 位小數");
  }
  if (amountMicro === 0n || amountMicro > MAX_ADJUST_MICRO || amountMicro < -MAX_ADJUST_MICRO) return jsonError(400, "invalid_amount", "金額不可為 0，且單次不可超過 100,000 USD");

  // Info: (20261219 - Luphia) 分錄的備註記下是誰調整的
  const ok = await adjustBalance(db(), { account, amountMicro, note: `${note}（由 ${s.account} 調整）` });
  if (!ok) return jsonError(404, "account_not_found", "找不到這個帳號；對方需要先登入過一次");
  logAdminAction(s.account, "adjust_balance", { account, amountMicro: amountMicro.toString() });
  return Response.json({ account, balanceMicro: (await getBalanceMicro(db(), account)).toString() });
}
