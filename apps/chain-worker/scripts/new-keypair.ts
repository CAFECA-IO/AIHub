/**
 * 產生一把新的 Solana 金鑰，用作 chain-worker 的操作金鑰（只付交易費與租金）。
 * 金鑰只印在你的終端機上，不會寫入檔案或送到任何地方。
 *
 *   pnpm --filter @aihub/chain-worker exec tsx scripts/new-keypair.ts
 *
 * 把 secret 那一行設為 Caloud 專案的秘密變數 SOLANA_OPERATOR_KEY，並轉一些 SOL 到 address。
 */
import { generateKeypair } from "@aihub/solana";

const kp = generateKeypair();
console.log(`address: ${kp.address}`);
console.log(`secret:  ${JSON.stringify([...kp.secretKey()])}`);
