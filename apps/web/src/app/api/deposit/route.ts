import { DEFAULT_DEPOSIT_POLICY } from "@aihub/billing";
import { DEPOSIT_SNAPSHOT_KEY, parseSnapshot } from "@aihub/borgchain";
import { getChainState, listRecentDeposits } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

/** Info: (20261219 - Luphia) 入金資訊：入金合約的設定快照（由 chain-worker 寫入）與這個帳號最近的入金紀錄 */
export async function GET() {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const [raw, recent] = await Promise.all([getChainState(db(), DEPOSIT_SNAPSHOT_KEY), listRecentDeposits(db(), s.account, 10)]);
  const c = parseSnapshot(raw);
  return Response.json({
    account: s.account,
    config: c
      ? {
          network: c.network,
          chainId: c.chainId,
          rpcUrl: c.rpcUrl,
          explorerUrl: c.explorerUrl,
          contract: c.contract,
          usdMicroPerBolt: c.usdMicroPerBolt,
          rateValidUntil: c.rateValidUntil,
          minDepositUsdMicro: c.minDepositUsdMicro,
          paused: c.paused,
          halted: c.halted !== null,
          feeBps: Number(DEFAULT_DEPOSIT_POLICY.feeBps),
        }
      : null,
    deposits: recent.map((d) => ({
      id: d.id,
      chain: d.chain,
      symbol: d.symbol,
      amountRaw: d.amountRaw.toString(),
      rateMicro: d.rateMicro.toString(),
      grossMicro: d.grossMicro.toString(),
      feeMicro: d.feeMicro.toString(),
      creditMicro: d.creditMicro.toString(),
      txHash: d.txHash,
      createdAt: d.createdAt,
    })),
  });
}
