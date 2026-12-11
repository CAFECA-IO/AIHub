/**
 * 調整入金程式的最低歸集金額，由管理者以自己的金鑰執行。
 * 採每 30 日結算後，帳單金額可能很小，建議設為 1 USDC。
 *
 *   SOLANA_RPC_URL=https://api.devnet.solana.com AIHUB_DEPOSIT_PROGRAM=<程式 ID> ADMIN_KEY="$(cat <管理者的金鑰檔>)" MIN_SWEEP_USD=1 \
 *     pnpm --filter @aihub/chain-worker exec tsx scripts/set-min-sweep.ts
 */
import { assertAddress, deposit, parseKeypair } from "@aihub/solana";
import { DepositChain } from "../src/chain";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

const usd = need("MIN_SWEEP_USD");
if (!/^[1-9]\d{0,5}$/.test(usd)) throw new Error("MIN_SWEEP_USD must be a whole number of USD between 1 and 999999");
const minSweepAmount = BigInt(usd) * 1_000_000n;

const admin = parseKeypair(need("ADMIN_KEY"));
const chain = new DepositChain(need("SOLANA_RPC_URL"), assertAddress(need("AIHUB_DEPOSIT_PROGRAM")), admin);
const before = await chain.config();
if (before.admin !== admin.address) throw new Error(`${admin.address} is not the admin; the admin is ${before.admin}`);
if (before.minSweepAmount === minSweepAmount) {
  console.log(`minimum sweep amount is already ${usd} USD`);
} else {
  const signature = await chain.send([deposit.setMinSweepAmount({ program: chain.program, admin: admin.address, minSweepAmount })]);
  console.log(`minimum sweep amount is now ${(await chain.config()).minSweepAmount / 1_000_000n} USD (${signature})`);
}
