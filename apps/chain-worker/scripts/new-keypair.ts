/**
 * 產生一把新的 Solana 金鑰，用作 chain-worker 的操作金鑰（只付交易費與租金）。
 * 金鑰只印在你的終端機上，不會寫入檔案或送到任何地方。
 *
 *   pnpm --filter @aihub/chain-worker exec tsx scripts/new-keypair.ts
 *
 * 把 secret 那一行設為 Caloud 專案的秘密變數 SOLANA_OPERATOR_KEY，並轉一些 SOL 到 address。
 */
import { webcrypto } from "node:crypto";
import { getAddressDecoder } from "@solana/kit";

const { privateKey, publicKey } = (await webcrypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", publicKey));
// PKCS#8 的最後 32 bytes 是 Ed25519 的私鑰種子；solana-keygen 的格式是「種子 + 公鑰」共 64 bytes
const seed = new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", privateKey)).slice(-32);
console.log(`address: ${getAddressDecoder().decode(pub)}`);
console.log(`secret:  ${JSON.stringify([...seed, ...pub])}`);
