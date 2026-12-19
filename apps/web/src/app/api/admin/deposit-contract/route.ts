import { usdToMicro } from "@aihub/billing";
import { AdminActionError, type ContractState, borgchainConfig, formatBolt } from "@aihub/borgchain";
import type { Address } from "viem";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { contractAdmin, deployedContract, saveDeployedContract } from "@/server/borgchain";
import { jsonError, requireSameOrigin } from "@/server/http";

export const dynamic = "force-dynamic";
// Info: (20261219 - Luphia) 部署要等兩筆交易上鏈
export const maxDuration = 300;

const ZERO = "0x0000000000000000000000000000000000000000";

function stateJson(s: ContractState) {
  return {
    admin: s.admin,
    pendingAdmin: s.pendingAdmin === ZERO ? null : s.pendingAdmin,
    treasury: s.treasury,
    pendingTreasury: s.pendingTreasury === ZERO ? null : s.pendingTreasury,
    pendingTreasuryAt: s.pendingTreasuryAt || null,
    rateSetter: s.rateSetter === ZERO ? null : s.rateSetter,
    usdMicroPerBolt: s.usdMicroPerBolt.toString(),
    rateValidUntil: s.rateValidUntil,
    rateChangedAt: s.rateChangedAt,
    minDepositUsdMicro: s.minDepositUsdMicro.toString(),
    paused: s.paused,
    seq: s.seq.toString(),
    chainTime: s.chainTime,
  };
}

/** Info: (20261219 - Luphia) 系統金鑰、鏈與入金合約的即時狀態（直接讀鏈） */
export async function GET() {
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const cfg = borgchainConfig(process.env);
  const chain = { chainId: cfg.chainId, network: cfg.network, rpcUrl: cfg.rpcUrl, explorerUrl: cfg.explorerUrl };

  let admin: ReturnType<typeof contractAdmin>;
  try {
    admin = contractAdmin();
  } catch (e) {
    return Response.json({ chain, operator: null, error: `主金鑰 AIHUB_SECRET_KEY 不可用，無法導出系統金鑰：${(e as Error).message}`, contract: null });
  }
  const deployed = await deployedContract();
  const operator: { address: Address; balanceWei: string | null; balanceBolt: string | null } = { address: admin.operator, balanceWei: null, balanceBolt: null };
  let error: string | null = null;
  try {
    const rpcChainId = await admin.chainId();
    if (rpcChainId !== cfg.chainId) error = `RPC 回報的 chain id 是 ${rpcChainId}，設定的是 ${cfg.chainId}`;
    const b = await admin.balance();
    operator.balanceWei = b.toString();
    operator.balanceBolt = formatBolt(b);
  } catch (e) {
    error = `連不上 BorgChain 的 RPC（${cfg.rpcUrl}）：${(e as Error).message.split("\n")[0]}`;
  }

  let contract = null;
  if (deployed) {
    let state = null;
    let stateError: string | null = null;
    if (deployed.chainId !== cfg.chainId) stateError = `這個合約部署在 chain id ${deployed.chainId}，目前設定的是 ${cfg.chainId}；請重新部署`;
    else if (!error) {
      try {
        state = stateJson(await admin.state(deployed.address));
      } catch (e) {
        stateError = `讀不到合約（鏈可能已換創世，需要重新部署）：${(e as Error).message.split("\n")[0]}`;
      }
    }
    contract = { ...deployed, state, stateError };
  }
  return Response.json({ chain, operator, error, contract });
}

type Body = { action?: unknown; rateUsd?: unknown; address?: unknown; replace?: unknown };

/** Info: (20261219 - Luphia) 以系統金鑰對入金合約送出管理交易 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;
  const body = ((await req.json().catch(() => null)) ?? {}) as Body;
  const action = typeof body.action === "string" ? body.action : "";
  const addressArg = typeof body.address === "string" ? body.address.trim() : "";

  let admin: ReturnType<typeof contractAdmin>;
  try {
    admin = contractAdmin();
  } catch (e) {
    return jsonError(503, "no_operator_key", `主金鑰不可用：${(e as Error).message}`);
  }
  const cfg = borgchainConfig(process.env);

  try {
    if (action === "deploy") {
      const existing = await deployedContract();
      if (existing && body.replace !== true) return jsonError(409, "already_deployed", "已經有入金合約。要改用新合約，請確認後重新送出");
      const rpcChainId = await admin.chainId();
      if (rpcChainId !== cfg.chainId) return jsonError(409, "wrong_chain", `RPC 回報的 chain id 是 ${rpcChainId}，設定的是 ${cfg.chainId}`);
      const r = await admin.deploy();
      await saveDeployedContract(
        { chainId: cfg.chainId, address: r.address, startBlock: r.deploy.blockNumber.toString(), deployTx: r.deploy.hash, deployedAt: new Date().toISOString(), deployedBy: s.account },
        s.account,
      );
      logAdminAction(s.account, "deposit_contract_deploy", { address: r.address, block: r.deploy.blockNumber.toString(), tx: r.deploy.hash, replaced: existing?.address ?? null, rateError: r.rateError });
      return Response.json({ ok: true, address: r.address, tx: r.deploy.hash, rateError: r.rateError });
    }

    const deployed = await deployedContract();
    if (!deployed) return jsonError(409, "not_deployed", "還沒有部署入金合約");
    const c = deployed.address;
    // Info: (20261219 - Luphia) 只回傳交易雜湊（SentTx 的區塊高度是 bigint，不能直接轉 JSON）
    let tx: { hash: string; amountBolt?: string; to?: string };
    const h = (t: { hash: string }) => ({ hash: t.hash });
    switch (action) {
      case "set_rate": {
        let rate: bigint;
        try {
          rate = usdToMicro(String(body.rateUsd ?? "").trim());
        } catch {
          return jsonError(400, "invalid_rate", "牌價需為數字（1 BOLT 折合多少 USD），最多 6 位小數");
        }
        if (rate <= 0n) return jsonError(400, "invalid_rate", "牌價必須大於 0");
        tx = h(await admin.setRate(c, rate));
        logAdminAction(s.account, "deposit_contract_set_rate", { contract: c, usdMicroPerBolt: rate.toString(), tx: tx.hash });
        break;
      }
      case "pause":
      case "resume":
        tx = h(await admin.setPaused(c, action === "pause"));
        logAdminAction(s.account, `deposit_contract_${action}`, { contract: c, tx: tx.hash });
        break;
      case "propose_treasury":
      case "propose_admin": {
        if (!/^0x[0-9a-fA-F]{40}$/.test(addressArg)) return jsonError(400, "invalid_address", "位址需為 0x 開頭的 40 位十六進位");
        tx = h(action === "propose_treasury" ? await admin.proposeTreasury(c, addressArg as Address) : await admin.proposeAdmin(c, addressArg as Address));
        logAdminAction(s.account, `deposit_contract_${action}`, { contract: c, address: addressArg.toLowerCase(), tx: tx.hash });
        break;
      }
      case "apply_treasury":
      case "cancel_treasury":
        tx = h(action === "apply_treasury" ? await admin.applyTreasury(c) : await admin.cancelTreasury(c));
        logAdminAction(s.account, `deposit_contract_${action}`, { contract: c, tx: tx.hash });
        break;
      case "cancel_admin":
        tx = h(await admin.proposeAdmin(c, ZERO));
        logAdminAction(s.account, "deposit_contract_cancel_admin", { contract: c, tx: tx.hash });
        break;
      case "sweep": {
        const r = await admin.sweepToTreasury(c);
        tx = { hash: r.hash, amountBolt: formatBolt(r.amountWei), to: r.to };
        logAdminAction(s.account, "deposit_contract_sweep", { contract: c, to: r.to, amountWei: r.amountWei.toString(), tx: r.hash });
        break;
      }
      default:
        return jsonError(400, "invalid_action", "不支援的操作");
    }
    return Response.json({ ok: true, ...tx });
  } catch (e) {
    if (e instanceof AdminActionError) return jsonError(e.code === "chain_error" ? 502 : 409, e.code, e.message);
    throw e;
  }
}
