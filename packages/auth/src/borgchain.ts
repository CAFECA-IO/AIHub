import { hkdfSync } from "node:crypto";
import { parseSecretKey } from "./secret";

/** Info: (20261219 - Luphia) secp256k1 的群階；私鑰必須介於 1 與 n − 1 之間 */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * Info: (20261219 - Luphia) AIHub 在 BorgChain 上的系統金鑰（secp256k1 私鑰，0x 開頭的 64 位十六進位）：由主金鑰 AIHUB_SECRET_KEY 導出，
 * 不另外保存。部署入金合約、擔任合約的管理者與牌價管理者，也是預設的金庫。
 *
 * 主金鑰換了就會導出另一把：舊金鑰持有的 BOLT 與合約的管理權都無法再由系統操作。換主金鑰前，
 * 先把金庫與管理者移交給 CAFECA 的帳戶，或備份主金鑰的值。
 */
export function borgchainOperatorKey(masterValue: string | undefined): `0x${string}` {
  const master = parseSecretKey(masterValue);
  // Info: (20261219 - Luphia) 導出的值超出範圍的機率約 2^-128；超出時以下一個計數重導
  for (let i = 0; ; i++) {
    const k = Buffer.from(hkdfSync("sha256", master, "aihub borgchain", `aihub borgchain operator v1 #${i}`, 32));
    const n = BigInt(`0x${k.toString("hex")}`);
    if (n > 0n && n < SECP256K1_N) return `0x${k.toString("hex")}`;
  }
}

/** Info: (20261219 - Luphia) 代理登入（SIWE）的 nonce 以這把金鑰簽章，伺服器不必保存尚未使用的 nonce */
export const signInNonceKey = (masterValue: string | undefined): Buffer =>
  Buffer.from(hkdfSync("sha256", parseSecretKey(masterValue), "aihub data", "aihub sign-in nonce v1", 32));
