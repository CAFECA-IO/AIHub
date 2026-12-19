export class ConfigError extends Error {}

/** Info: (20261219 - Luphia) AIHub 對外的 origin；CAFECA 登入簽章會綁定它，必須與瀏覽器網址列完全相同 */
export function publicOrigin(): string {
  const o = process.env.AIHUB_PUBLIC_ORIGIN;
  if (!o) throw new ConfigError("尚未設定 AIHUB_PUBLIC_ORIGIN");
  return new URL(o).origin;
}

export const walletUrl = (): string => new URL(process.env.CAFECA_WALLET_URL ?? "https://cafeca.io").origin;
