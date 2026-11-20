import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
/** 金額一律為 micro-USD 整數 */
const micro = (name: string) => bigint(name, { mode: "bigint" });

/** 使用者。主鍵是 CAFECA 身分合約地址（小寫 0x…），換裝置或恢復後不變。 */
export const users = pgTable("users", {
  account: text("account").primaryKey(),
  /** CAFECA 代稱，只用於顯示 */
  handle: text("handle"),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: createdAt(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const sessions = pgTable(
  "sessions",
  {
    /** session token 的 SHA-256，不存明文 */
    tokenHash: text("token_hash").primaryKey(),
    account: text("account").notNull().references(() => users.account),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** 登入當下 CAFECA 身分正在恢復中：這個 session 不可建立 API Key */
    recoveryPending: boolean("recovery_pending").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_account_idx").on(t.account)],
);

/** 登入用的一次性 nonce。登入時以 DELETE … RETURNING 取出，保證只能用一次。 */
export const authNonces = pgTable("auth_nonces", {
  nonce: text("nonce").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    name: text("name").notNull(),
    /** 金鑰的 SHA-256；明文只在建立時顯示一次 */
    keyHash: text("key_hash").notNull(),
    /** 顯示用前綴，例如 sk-aihub-ab12… */
    keyPrefix: text("key_prefix").notNull(),
    /** 這把金鑰的累計花費上限；null 表示不限 */
    limitMicro: micro("limit_micro"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("api_keys_key_hash_uq").on(t.keyHash), index("api_keys_account_idx").on(t.account)],
);

/** 每位使用者在 aihub-deposit 程式下的入金金庫（PDA） */
export const vaults = pgTable(
  "vaults",
  {
    account: text("account").primaryKey().references(() => users.account),
    vaultAddress: text("vault_address").notNull(),
    usdtTokenAccount: text("usdt_token_account").notNull(),
    usdcTokenAccount: text("usdc_token_account").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("vaults_vault_address_uq").on(t.vaultAddress)],
);

/** 已 finalized 的歸集事件（Deposited），一筆事件入帳一次 */
export const deposits = pgTable(
  "deposits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    mint: text("mint").notNull(),
    grossMicro: micro("gross_micro").notNull(),
    feeMicro: micro("fee_micro").notNull(),
    creditMicro: micro("credit_micro").notNull(),
    txSignature: text("tx_signature").notNull(),
    eventIndex: integer("event_index").notNull(),
    slot: bigint("slot", { mode: "bigint" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("deposits_tx_event_uq").on(t.txSignature, t.eventIndex),
    index("deposits_account_idx").on(t.account),
  ],
);

export const ledgerEntryType = pgEnum("ledger_entry_type", ["deposit", "fee", "reserve", "settle", "adjust"]);

/** 只增不改的帳本；餘額 = 某帳號所有分錄 amount_micro 的總和 */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    account: text("account").notNull().references(() => users.account),
    type: ledgerEntryType("type").notNull(),
    /** 正數增加額度，負數減少額度 */
    amountMicro: micro("amount_micro").notNull(),
    depositId: uuid("deposit_id").references(() => deposits.id),
    requestId: uuid("request_id"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("ledger_entries_account_idx").on(t.account, t.id)],
);

export const models = pgTable("models", {
  /** 對外名稱：provider/model */
  id: text("id").primaryKey(),
  provider: text("provider").notNull(),
  /** 上游實際的模型代號 */
  upstreamId: text("upstream_id").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
});

/** 上游原價，單位為每百萬 token 的 micro-USD */
export const modelPrices = pgTable(
  "model_prices",
  {
    modelId: text("model_id").notNull().references(() => models.id),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    inputMicroPerMtok: micro("input_micro_per_mtok").notNull(),
    outputMicroPerMtok: micro("output_micro_per_mtok").notNull(),
  },
  (t) => [primaryKey({ columns: [t.modelId, t.effectiveFrom] })],
);

/** 上游金鑰，以主金鑰加密後保存 */
export const providerKeys = pgTable("provider_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  label: text("label").notNull(),
  ciphertext: text("ciphertext").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: createdAt(),
});

/** 每次 API 呼叫的計量紀錄；不保存請求與回應內容 */
export const requests = pgTable(
  "requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id),
    modelId: text("model_id").notNull(),
    provider: text("provider").notNull(),
    status: text("status").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    costMicro: micro("cost_micro").notNull().default(sql`0`),
    latencyMs: integer("latency_ms"),
    createdAt: createdAt(),
  },
  (t) => [index("requests_account_created_idx").on(t.account, t.createdAt)],
);
