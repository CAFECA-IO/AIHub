import { usdToMicro } from "@aihub/billing";
import { adjustBalance, getBilling } from "@aihub/db";
import { isAdmin } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { getSession } from "@/server/session";

const MAX_ADJUST_MICRO = 100_000n * 1_000_000n; // 單次上限 100,000 USD，防止打錯位數

/** 管理者手動調整。正數比照入金（先抵應付金額，其餘計入保證金）；負數記為應付金額。用於測試與人工更正。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  if (!isAdmin(s.account)) return jsonError(403, "forbidden", "需要管理者權限");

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

  // 分錄的備註記下是誰調整的
  const ok = await adjustBalance(db(), { account, amountMicro, note: `${note}（由 ${s.account} 調整）` });
  if (!ok) return jsonError(404, "account_not_found", "找不到這個帳號；對方需要先登入過一次");
  const b = await getBilling(db(), account);
  return Response.json({ account, collateralMicro: b.collateralMicro.toString(), owedMicro: b.owedMicro.toString() });
}
