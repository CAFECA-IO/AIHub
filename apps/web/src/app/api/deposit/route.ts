import { DEFAULT_DEPOSIT_POLICY } from "@aihub/billing";
import { getChainState, getVault, listRecentDeposits } from "@aihub/db";
import { db } from "@/server/db";
import { jsonError } from "@/server/http";
import { getSession } from "@/server/session";

export const dynamic = "force-dynamic";

/** 入金資訊：鏈上設定快照（由 chain-worker 寫入）、這個帳號的金庫與最近的入金紀錄 */
export async function GET() {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const [rawConfig, vault, recent] = await Promise.all([getChainState(db(), "deposit_config"), getVault(db(), s.account), listRecentDeposits(db(), s.account, 10)]);

  let config = null;
  if (rawConfig) {
    const c = JSON.parse(rawConfig) as { cluster: string; minSweepMicro: string; paused: boolean };
    config = { cluster: c.cluster, minDepositMicro: c.minSweepMicro, paused: c.paused, feeBps: Number(DEFAULT_DEPOSIT_POLICY.feeBps) };
  }
  return Response.json({
    config,
    vault: vault
      ? {
          ready: vault.openedAt !== null,
          usdtAddress: vault.usdtTokenAccount,
          usdcAddress: vault.usdcTokenAccount,
          pendingUsdtMicro: vault.pendingUsdtMicro.toString(),
          pendingUsdcMicro: vault.pendingUsdcMicro.toString(),
        }
      : null,
    deposits: recent.map((d) => ({ id: d.id, symbol: d.symbol, grossMicro: d.grossMicro.toString(), feeMicro: d.feeMicro.toString(), creditMicro: d.creditMicro.toString(), txSignature: d.txSignature, createdAt: d.createdAt })),
  });
}
