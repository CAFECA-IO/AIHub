import { borgchainOperatorKey } from "@aihub/auth";
import { DEPOSIT_CONTRACT_SETTING, type DeployedContract, DepositContractAdmin, borgchainConfig, parseDeployedContract } from "@aihub/borgchain";
import { getSetting, putSetting } from "@aihub/db";
import { db } from "./db";

let cached: { key: string; admin: DepositContractAdmin } | null = null;

/**
 * Info: (20261219 - Luphia) 以系統金鑰操作入金合約。金鑰由主金鑰 AIHUB_SECRET_KEY 導出，只在這個程序的記憶體裡；
 * 同一個程序共用一個實例，交易依序送出。主金鑰不可用時丟出錯誤。
 */
export function contractAdmin(): DepositContractAdmin {
  const cfg = borgchainConfig(process.env);
  const key = `${process.env.AIHUB_SECRET_KEY ?? ""}|${cfg.rpcUrl}|${cfg.chainId}`;
  if (cached?.key !== key) cached = { key, admin: new DepositContractAdmin(borgchainOperatorKey(process.env.AIHUB_SECRET_KEY), cfg) };
  return cached.admin;
}

export async function deployedContract(): Promise<DeployedContract | null> {
  return parseDeployedContract(await getSetting(db(), DEPOSIT_CONTRACT_SETTING));
}

export async function saveDeployedContract(d: DeployedContract, actor: string): Promise<void> {
  await putSetting(db(), DEPOSIT_CONTRACT_SETTING, JSON.stringify(d), actor);
}
