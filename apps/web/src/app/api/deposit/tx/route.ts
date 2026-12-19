import { DEPOSIT_SNAPSHOT_KEY, RpcDepositSource, borgchainConfig, parseSnapshot } from "@aihub/borgchain";
import { findDepositsByTx, getChainState } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * Info: (20261219 - Luphia) 主控台以錢包送出入金後查詢狀態：credited（已入帳）、pending（已上鏈、等入帳）、
 * reverted（交易執行失敗）、not_found（還沒上鏈，或不是給這個帳號的入金）。
 */
export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const hash = (new URL(req.url).searchParams.get("hash") ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(hash)) return jsonError(400, "invalid_tx_hash", "交易雜湊格式不對");

  const rows = await findDepositsByTx(db(), s.account, hash);
  if (rows.length > 0) return Response.json({ status: "credited", creditMicro: rows.reduce((a, r) => a + r.creditMicro, 0n).toString() });

  const snap = parseSnapshot(await getChainState(db(), DEPOSIT_SNAPSHOT_KEY));
  if (!snap) return Response.json({ status: "not_found" });
  try {
    const r = await new RpcDepositSource(borgchainConfig(process.env).rpcUrl, snap.contract).transaction(hash as `0x${string}`);
    if (r === null) return Response.json({ status: "not_found" });
    if (r.reverted) return Response.json({ status: "reverted" });
    return Response.json({ status: r.events.some((e) => e.account === s.account) ? "pending" : "not_found" });
  } catch {
    // Info: (20261219 - Luphia) RPC 暫時連不上：當作還沒查到，前端會再試
    return Response.json({ status: "not_found" });
  }
}
