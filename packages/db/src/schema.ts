import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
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
  /** 保證金：不會被用量消耗，只在逾期未繳時扣抵 */
  collateralMicro: micro("collateral_micro").notNull().default(sql`0`),
  /** 信用等級（1 起算），決定每期上限；準時繳清升一級，逾期降一級 */
  tier: integer("tier").notNull().default(1),
  /** 目前計費週期的起點；null 表示沒有進行中的週期（保證金不足，或帳單尚未繳清） */
  cycleStartedAt: timestamp("cycle_started_at", { withTimezone: true }),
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

/**
 * 每位使用者在 aihub-deposit 程式下的入金金庫。
 * 使用者在主控台要求入金位址時建立這一列；chain-worker 在鏈上建好 USDC 代幣帳戶後填入位址與 opened_at。
 */
export const vaults = pgTable(
  "vaults",
  {
    account: text("account").primaryKey().references(() => users.account),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    /** 金庫 PDA（代幣帳戶的擁有者） */
    vaultAddress: text("vault_address"),
    /** 使用者轉入 USDC 的代幣帳戶位址（入金位址） */
    usdcTokenAccount: text("usdc_token_account"),
    /** 鏈上代幣帳戶建立完成的時間；null 表示尚未就緒 */
    openedAt: timestamp("opened_at", { withTimezone: true }),
    /** 已到帳但尚未歸集入帳的餘額（低於最低儲值門檻時會停在這裡） */
    pendingUsdcMicro: micro("pending_usdc_micro").notNull().default(sql`0`),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("vaults_vault_address_uq").on(t.vaultAddress)],
);

/** chain-worker 的處理進度與鏈上設定快照（供主控台顯示，不需要自己連 RPC） */
export const chainState = pgTable("chain_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 已 finalized 的歸集事件（Deposited），一筆事件入帳一次 */
export const deposits = pgTable(
  "deposits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    mint: text("mint").notNull(),
    /** 代幣代號；目前只接受 USDC */
    symbol: text("symbol").notNull(),
    grossMicro: micro("gross_micro").notNull(),
    feeMicro: micro("fee_micro").notNull(),
    creditMicro: micro("credit_micro").notNull(),
    /** 這筆入金有多少計入保證金；其餘用來繳清當時的應付金額 */
    collateralMicro: micro("collateral_micro").notNull().default(sql`0`),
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

/**
 * 只增不改的帳本。某帳號所有分錄的總和是它的淨部位：存入與繳費為正，用量與手續費為負。
 * 應付金額 = 保證金 − 淨部位。
 */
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

/**
 * 每次 API 呼叫的計量紀錄；不保存請求與回應內容。
 * status：pending（已預扣、進行中）→ ok／error／aborted（已結算）。
 */
export const requests = pgTable(
  "requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id),
    /** 對外模型名稱，例如 anthropic/claude-sonnet-5-5（模型目錄在程式碼中，見 @aihub/providers） */
    modelId: text("model_id").notNull(),
    provider: text("provider").notNull(),
    status: text("status").notNull(),
    stream: boolean("stream").notNull().default(false),
    /** 提示 token 總數（含快取讀寫） */
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    /** 呼叫前預扣的額度上限（含手續費） */
    reserveMicro: micro("reserve_micro").notNull().default(sql`0`),
    /** 結算後的實際成本（上游原價） */
    costMicro: micro("cost_micro").notNull().default(sql`0`),
    /** 這筆用量的手續費 */
    feeMicro: micro("fee_micro").notNull().default(sql`0`),
    latencyMs: integer("latency_ms"),
    /** 上游回傳的訊息代號，供對帳與除錯 */
    upstreamId: text("upstream_id"),
    errorCode: text("error_code"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("requests_account_created_idx").on(t.account, t.createdAt),
    index("requests_api_key_idx").on(t.apiKeyId),
    index("requests_pending_idx").on(t.createdAt).where(sql`${t.status} = 'pending'`),
  ],
);

/**
 * 每期的帳單。週期結束時產生，記下該期的用量與手續費，以及出帳當下尚未繳的金額。
 * status：open（待繳）→ paid（已繳清）或 seized（逾期，已從保證金扣抵）。
 */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    cycleStart: timestamp("cycle_start", { withTimezone: true }).notNull(),
    cycleEnd: timestamp("cycle_end", { withTimezone: true }).notNull(),
    /** 該期用量（上游原價） */
    usageMicro: micro("usage_micro").notNull(),
    feeMicro: micro("fee_micro").notNull(),
    /** 出帳當下尚未繳的金額（用量加手續費，減去期中已提前繳的部分） */
    dueMicro: micro("due_micro").notNull(),
    status: text("status").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** 逾期時從保證金扣抵的金額 */
    seizedMicro: micro("seized_micro").notNull().default(sql`0`),
  },
  (t) => [
    index("invoices_account_idx").on(t.account, t.issuedAt),
    // 每個帳號同時最多一張待繳帳單
    uniqueIndex("invoices_open_uq").on(t.account).where(sql`${t.status} = 'open'`),
  ],
);
