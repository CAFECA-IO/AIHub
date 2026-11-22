/**
 * Solana 用戶端。不依賴任何第三方 Solana 套件：base58、PDA 衍生、交易序列化與簽署、
 * JSON-RPC 都在這個套件內以 Node 內建模組實作，只涵蓋本專案需要的部分。
 */
export * from "./address";
export * from "./base58";
export * from "./ed25519";
export * from "./programs";
export * from "./rpc";
export * from "./transaction";
export * as deposit from "./deposit";
export type { DepositConfig, DepositedEvent } from "./deposit";
