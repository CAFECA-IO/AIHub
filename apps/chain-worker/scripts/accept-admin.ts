/**
 * 接受入金程式的管理權。管理權移交分兩段：現任管理者提名，被提名者以自己的金鑰執行這支腳本接受。
 *
 *   SOLANA_RPC_URL=https://api.devnet.solana.com AIHUB_DEPOSIT_PROGRAM=<程式 ID> ADMIN_KEY="$(cat <被提名者的金鑰檔>)" \
 *     pnpm --filter @aihub/chain-worker exec tsx scripts/accept-admin.ts
 */
import { assertAddress, deposit, parseKeypair } from "@aihub/solana";
import { DepositChain } from "../src/chain";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

const nominee = parseKeypair(need("ADMIN_KEY"));
const chain = new DepositChain(need("SOLANA_RPC_URL"), assertAddress(need("AIHUB_DEPOSIT_PROGRAM")), nominee);
const before = await chain.config();
if (before.admin === nominee.address) {
  console.log(`${nominee.address} is already the admin`);
} else if (before.pendingAdmin !== nominee.address) {
  throw new Error(`${nominee.address} has not been nominated; the pending admin is ${before.pendingAdmin}`);
} else {
  const signature = await chain.send([deposit.acceptAdmin({ program: chain.program, newAdmin: nominee.address })]);
  console.log(`admin is now ${(await chain.config()).admin} (${signature})`);
}
