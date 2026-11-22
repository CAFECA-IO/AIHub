/**
 * 測試用：從一個錢包把測試代幣轉進某個代幣帳戶，模擬使用者入金。
 *
 *   SOLANA_RPC_URL=… FROM_KEY="$(cat wallet.json)" MINT=<mint> TO=<入金位址> AMOUNT_USD=120 \
 *     pnpm --filter @aihub/chain-worker exec tsx scripts/send-test-tokens.ts
 */
import { SolanaRpc, assertAddress, findTokenAccount, parseKeypair, transferChecked } from "@aihub/solana";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const from = parseKeypair(need("FROM_KEY"));
const mint = assertAddress(need("MINT"));
const amount = BigInt(Math.round(Number(need("AMOUNT_USD")) * 1_000_000));
const rpc = new SolanaRpc(need("SOLANA_RPC_URL"));
const signature = await rpc.sendAndConfirm({
  feePayer: from,
  instructions: [transferChecked({ source: findTokenAccount(from.address, mint), mint, destination: assertAddress(need("TO")), owner: from.address, amount, decimals: 6 })],
});
console.log(`sent ${need("AMOUNT_USD")} to ${need("TO")}: ${signature}`);
