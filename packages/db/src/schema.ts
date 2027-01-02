import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  customType,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
/** Info: (20261219 - Luphia) 金額一律為 micro-USD 整數 */
const micro = (name: string) => bigint(name, { mode: "bigint" });

/** Info: (20261219 - Luphia) 使用者。主鍵是 CAFECA 身分合約地址（小寫 0x…），換裝置或恢復後不變。 */
export const users = pgTable("users", {
  account: text("account").primaryKey(),
  /** Info: (20261219 - Luphia) CAFECA 代稱，只用於顯示 */
  handle: text("handle"),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: createdAt(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const sessions = pgTable(
  "sessions",
  {
    /** Info: (20261219 - Luphia) session token 的 SHA-256，不存明文 */
    tokenHash: text("token_hash").primaryKey(),
    account: text("account").notNull().references(() => users.account),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Info: (20261219 - Luphia) 登入當下 CAFECA 身分正在恢復中：這個 session 不可建立 API Key */
    recoveryPending: boolean("recovery_pending").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_account_idx").on(t.account)],
);

/** Info: (20261219 - Luphia) 登入用的一次性 nonce。登入時以 DELETE … RETURNING 取出，保證只能用一次。 */
export const authNonces = pgTable("auth_nonces", {
  nonce: text("nonce").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  /**
   * Info: (20261226 - Luphia) 跨裝置 QR 登入：手機上的錢包把簽章送到 /api/auth/qr，驗證後的結果先存在這裡，
   * 等持有這個 nonce cookie 的電腦瀏覽器來取走並建立 session。null 表示還在等手機。
   */
  qrResult: jsonb("qr_result").$type<QrSignInResult>(),
});

export type QrSignInResult =
  | { ok: true; account: string; handle: string | null; recoveryPending: boolean }
  | { ok: false; code: string; message: string };

/**
 * Info: (20261219 - Luphia) 代理以自己的金鑰登入（SIWE）時已使用過的 nonce，防止同一則簽好的訊息被重送。
 * nonce 本身由伺服器簽出、不需要先存；到期後的列可以刪除。
 */
export const usedSignInNonces = pgTable("used_sign_in_nonces", {
  nonce: text("nonce").primaryKey(),
  account: text("account").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    name: text("name").notNull(),
    /** Info: (20261219 - Luphia) 金鑰的 SHA-256；明文只在建立時顯示一次 */
    keyHash: text("key_hash").notNull(),
    /** Info: (20261219 - Luphia) 顯示用前綴，例如 sk-aihub-ab12… */
    keyPrefix: text("key_prefix").notNull(),
    /** Info: (20261219 - Luphia) 這把金鑰的累計花費上限；null 表示不限 */
    limitMicro: micro("limit_micro"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("api_keys_key_hash_uq").on(t.keyHash), index("api_keys_account_idx").on(t.account)],
);

/**
 * Info: (20261219 - Luphia) 內部服務金鑰：給公司內部服務使用，不屬於任何使用者、不需儲值，上游成本由平臺負擔。
 * 可設每月預算（以 Asia/Taipei 的月份計），用完後當月的呼叫回 403。停用後不能恢復。
 */
export const internalKeys = pgTable(
  "internal_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    note: text("note"),
    keyHash: text("key_hash").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    /** Info: (20261219 - Luphia) 每月預算；null 表示不限 */
    budgetMicro: micro("budget_micro"),
    /** Info: (20261219 - Luphia) 建立者（管理者帳號） */
    createdBy: text("created_by").notNull(),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("internal_keys_key_hash_uq").on(t.keyHash)],
);

/** Info: (20261219 - Luphia) 只記錄內部金鑰的管理操作與閘道拒絕結果，不儲存金鑰、請求內容或網址參數。 */
export const internalKeyEvents = pgTable(
  "internal_key_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keyId: uuid("key_id").notNull().references(() => internalKeys.id),
    action: text("action").notNull(),
    actor: text("actor"),
    requestId: uuid("request_id"),
    status: integer("status"),
    createdAt: createdAt(),
  },
  (t) => [
    index("internal_key_events_key_time_idx").on(t.keyId, t.createdAt),
    index("internal_key_events_time_idx").on(t.createdAt),
  ],
);

/** Info: (20261219 - Luphia) chain-worker 的處理進度與入金合約的設定快照（供主控台顯示，不需要自己連 RPC） */
export const chainState = pgTable("chain_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Info: (20261219 - Luphia) 已入帳的鏈上入金，一筆 `Deposited` 事件一列、入帳一次。
 * 2026-12-14 起是 BorgChain 入金合約的事件（BOLT）；更早的列是 Solana devnet 的 USDC 測試紀錄。
 */
export const deposits = pgTable(
  "deposits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    /** Info: (20261219 - Luphia) 入金所在的鏈（CAIP-2）：`eip155:28222` 是 BorgChain 測試網；`solana:devnet` 是舊的 USDC 測試紀錄 */
    chain: text("chain").notNull(),
    /** Info: (20261219 - Luphia) 入金合約的位址（小寫）；Solana 版的舊紀錄是代幣的 mint */
    contract: text("contract").notNull(),
    /** Info: (20261219 - Luphia) 資產代號：BOLT；舊紀錄是 USDC */
    symbol: text("symbol").notNull(),
    /** Info: (20261219 - Luphia) 鏈上收到的數量，以該資產的最小單位計（BOLT 是 wei，18 位小數） */
    amountRaw: numeric("amount_raw", { precision: 78, scale: 0, mode: "bigint" }).notNull(),
    /** Info: (20261219 - Luphia) 折算用的牌價：一個完整單位（1 BOLT）折合多少 micro-USD */
    rateMicro: numeric("rate_micro", { precision: 78, scale: 0, mode: "bigint" }).notNull(),
    /** Info: (20261219 - Luphia) 付款的地址；舊紀錄沒有 */
    payer: text("payer"),
    /** Info: (20261219 - Luphia) 入金合約的序號（從 1 開始逐筆遞增）；舊紀錄沒有 */
    seq: bigint("seq", { mode: "bigint" }),
    /** Info: (20261219 - Luphia) 折算後的金額（內扣手續費前） */
    grossMicro: micro("gross_micro").notNull(),
    feeMicro: micro("fee_micro").notNull(),
    creditMicro: micro("credit_micro").notNull(),
    txHash: text("tx_hash").notNull(),
    /** Info: (20261219 - Luphia) 事件在區塊中的 log 位置；舊紀錄是事件在交易中的位置 */
    logIndex: integer("log_index").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("deposits_event_uq").on(t.chain, t.contract, t.txHash, t.logIndex),
    index("deposits_account_idx").on(t.account),
  ],
);

/** Info: (20261219 - Luphia) coupon：兌換優惠券得到的點數；coupon_expire：到期未用完而失效的點數（負數）；plan_fee：月費方案的月費（負數） */
export const ledgerEntryType = pgEnum("ledger_entry_type", ["deposit", "fee", "reserve", "settle", "adjust", "coupon", "coupon_expire", "plan_fee"]);

/** Info: (20261219 - Luphia) 只增不改的帳本；餘額 = 某帳號所有分錄 amount_micro 的總和 */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    account: text("account").notNull().references(() => users.account),
    type: ledgerEntryType("type").notNull(),
    /** Info: (20261219 - Luphia) 正數增加額度，負數減少額度 */
    amountMicro: micro("amount_micro").notNull(),
    depositId: uuid("deposit_id").references(() => deposits.id),
    requestId: uuid("request_id"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("ledger_entries_account_idx").on(t.account, t.id)],
);

/** Info: (20270102 - Luphia) 僅存計量。派送、首段、可見回答是相對請求起點的時間，其餘為各階段耗時。 */
export interface LocutusTiming {
  lane: "interactive" | "batch";
  source: "strata" | "estimate";
  inputTokens: number;
  nodeAddress?: string;
  tokenizeMs?: number;
  queueMs?: number;
  dispatchedMs?: number;
  firstOutputMs?: number;
  firstVisibleMs?: number;
  prefillMs?: number;
  decodeMs?: number;
  decodeTokensPerSecond?: number;
  wrapupMs?: number;
  reasoningTokens?: number;
  cachedTokens?: number;
}

/**
 * Info: (20261219 - Luphia) 每次 API 呼叫的計量紀錄；不保存請求與回應內容。
 * status：pending（已預扣、進行中）→ ok／error／aborted（已結算）。
 */
export const requests = pgTable(
  "requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Info: (20261219 - Luphia) 使用者的請求才有帳號；內部服務金鑰的請求為 null */
    account: text("account").references(() => users.account),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id),
    /** Info: (20261219 - Luphia) 內部服務金鑰；有值表示這是內部請求，不扣任何人的額度 */
    internalKeyId: uuid("internal_key_id").references(() => internalKeys.id),
    /** Info: (20261219 - Luphia) 對外模型名稱，例如 anthropic/claude-sonnet-5-5（模型目錄見 models 資料表） */
    modelId: text("model_id").notNull(),
    provider: text("provider").notNull(),
    status: text("status").notNull(),
    stream: boolean("stream").notNull().default(false),
    /** Info: (20261219 - Luphia) 提示 token 總數（含快取讀寫） */
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    /** Info: (20261219 - Luphia) 呼叫前預扣的額度上限 */
    reserveMicro: micro("reserve_micro").notNull().default(sql`0`),
    /** Info: (20261219 - Luphia) 結算後的實際成本（上游原價） */
    costMicro: micro("cost_micro").notNull().default(sql`0`),
    /** Info: (20261219 - Luphia) 實際成本中由優惠點數支付的部分（結算時依「先到期先用」分配） */
    pointsMicro: micro("points_micro").notNull().default(sql`0`),
    latencyMs: integer("latency_ms"),
    locutusTiming: jsonb("locutus_timing").$type<LocutusTiming>(),
    /** Info: (20261219 - Luphia) 上游回傳的訊息代號，供對帳與除錯 */
    upstreamId: text("upstream_id"),
    errorCode: text("error_code"),
    /**
     * Info: (20261219 - Luphia) 模型怎麼結束這次回應（只有完成的請求才有）：stop、length（輸出上限用完）、tool_calls、content_filter，
     * 以及 empty（正常結束卻沒有任何文字或工具呼叫）、length_empty（上限被思考用完，沒有輸出任何內容）。
     */
    finishReason: text("finish_reason"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("requests_locutus_completed_idx").on(t.completedAt).where(sql`${t.locutusTiming} is not null`),
    index("requests_account_created_idx").on(t.account, t.createdAt),
    index("requests_api_key_idx").on(t.apiKeyId),
    index("requests_pending_idx").on(t.createdAt).where(sql`${t.status} = 'pending'`),
    // Info: (20261219 - Luphia) 每筆請求恰好屬於一位使用者或一把內部金鑰
    check("requests_owner_ck", sql`(${t.account} is null) <> (${t.internalKeyId} is null)`),
    index("requests_internal_key_created_idx").on(t.internalKeyId, t.createdAt).where(sql`${t.internalKeyId} is not null`),
  ],
);

/** Info: (20261219 - Luphia) 上游價格級距；金額是「每百萬 token 的美元價」字串（最多 6 位小數），避免浮點誤差 */
/** Info: (20270102 - Luphia) 能力實測結果：每一項測試的 HTTP 狀態（0 為連線失敗）與推得的能力 */
export interface ModelProbe {
  ok: boolean;
  message: string;
  tests: Record<string, number>;
  capabilities?: { tools?: boolean; toolChoice?: "any" | "required" | "auto"; responseFormat?: "json_schema" | "json_object" | "none" };
}

export interface PriceTierRow {
  minPromptTokens: number;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite5m: string;
  cacheWrite1h: string;
}

/**
 * Info: (20261219 - Luphia) 上游供應商。固定七家加自有的 Locutus 節點，由 migration 建立；後臺只能設定金鑰與啟用狀態，不能新增供應商或改網址。
 * 金鑰以 AES-256-GCM 加密後存放（主金鑰在環境變數 AIHUB_SECRET_KEY），畫面只顯示末四碼。
 * Locutus（kind = locutus）沒有網址與金鑰：請求經閘道的集線器派給節點，模型只有內部服務金鑰可以呼叫。
 */
export const providers = pgTable("providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Info: (20261219 - Luphia) 上游協定：anthropic（Messages API）、openai（Chat Completions 相容）或 locutus（經集線器的 Chat Completions） */
  kind: text("kind").notNull(),
  baseUrl: text("base_url").notNull(),
  /** Info: (20261219 - Luphia) 沒指定輸出上限時，用哪個欄位把上限送給上游 */
  maxTokensParam: text("max_tokens_param").notNull().default("max_tokens"),
  keyCipher: text("key_cipher"),
  keyLast4: text("key_last4"),
  enabled: boolean("enabled").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  checkOk: boolean("check_ok"),
  checkMessage: text("check_message"),
  /** Info: (20270102 - Luphia) 最近一次向上游同步模型清單的時間、結果與查詢的端點 */
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  syncOk: boolean("sync_ok"),
  syncMessage: text("sync_message"),
  syncSource: text("sync_source"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Info: (20261219 - Luphia) 模型目錄。id 是對外名稱 provider/model；價格是上游原價（不加成）。 */
export const models = pgTable(
  "models",
  {
    id: text("id").primaryKey(),
    providerId: text("provider_id").notNull().references(() => providers.id),
    /** Info: (20261219 - Luphia) 上游實際的模型代號 */
    upstreamId: text("upstream_id").notNull(),
    name: text("name").notNull(),
    contextWindow: integer("context_window"),
    maxOutputTokens: integer("max_output_tokens"),
    prices: jsonb("prices").$type<PriceTierRow[]>().notNull(),
    enabled: boolean("enabled").notNull().default(false),
    sort: integer("sort").notNull().default(0),
    /** Info: (20261219 - Luphia) 給管理者看的備註（價格來源、促銷期限等） */
    note: text("note"),
    /**
     * Info: (20261219 - Luphia) 工具呼叫、結構化輸出等能力；只存與預設值不同的欄位（見 @aihub/providers 的 ModelCapabilities）。
     * 閘道依此轉換 tool_choice、response_format，/v1/models 依此列出 supported_parameters。
     */
    capabilities: jsonb("capabilities").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Info: (20270102 - Luphia) 上游狀態：active、deprecated（仍可呼叫、已排定退役）可派送；
     * retired（上游已退役）、missing（上游清單已沒有）、unavailable（上游拒絕並回報模型不存在）不派送。由同步與閘道設定，管理者不能改。
     */
    lifecycle: text("lifecycle").notNull().default("active"),
    deprecatedAt: timestamp("deprecated_at", { withTimezone: true }),
    retiresAt: timestamp("retires_at", { withTimezone: true }),
    /** Info: (20270102 - Luphia) 最近一次在上游清單看到的時間；從清單消失的時間 */
    upstreamSeenAt: timestamp("upstream_seen_at", { withTimezone: true }),
    missingSince: timestamp("missing_since", { withTimezone: true }),
    /** Info: (20270102 - Luphia) 上游公布的牌價（只用來預填報價）；上游沒有公布時為 null */
    referencePrices: jsonb("reference_prices").$type<PriceTierRow[]>(),
    /** Info: (20270102 - Luphia) 每個規格與能力欄位的來源：upstream、probe、builtin、default；空物件表示尚未同步（舊資料） */
    specSources: jsonb("spec_sources").$type<Record<string, string>>().notNull().default({}),
    /** Info: (20270102 - Luphia) 最近一次能力實測的結果 */
    probe: jsonb("probe").$type<ModelProbe>(),
    probedAt: timestamp("probed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("models_provider_idx").on(t.providerId)],
);

/** Info: (20261219 - Luphia) 供應商與模型的異動紀錄（誰、何時、改了什麼）；不含金鑰 */
export const catalogEvents = pgTable(
  "catalog_events",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    actor: text("actor").notNull(),
    /** Info: (20261219 - Luphia) 供應商 id 或模型 id */
    target: text("target").notNull(),
    action: text("action").notNull(),
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [index("catalog_events_created_idx").on(t.createdAt)],
);

/**
 * Info: (20261219 - Luphia) 優惠券。點數金額與期限建立後不能修改，只能停用；停用後不能再兌換，已兌換的點數不受影響。
 * 點數期限三種：兌換後起算天數（validDays）、固定到期日（expiresAt）、不設期限（兩者皆 null）。
 */
export const coupons = pgTable("coupons", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Info: (20261219 - Luphia) 大寫英數字與連字號，全站唯一 */
  code: text("code").notNull().unique(),
  amountMicro: micro("amount_micro").notNull(),
  /** Info: (20261219 - Luphia) 可兌換次數上限；null 表示不限 */
  maxRedemptions: integer("max_redemptions"),
  /** Info: (20261219 - Luphia) 兌換截止時間；null 表示不設截止 */
  redeemUntil: timestamp("redeem_until", { withTimezone: true }),
  validDays: integer("valid_days"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  /** Info: (20261219 - Luphia) 只有管理者看得到 */
  note: text("note"),
  createdBy: text("created_by").notNull(),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * Info: (20261219 - Luphia) 一次兌換得到的點數。可用點數 = amount − used − expired。
 * 結算時依到期日由近到遠分配成本（used 增加）；到期後由排程把剩餘點數寫成 coupon_expire 分錄並填 expired。
 */
export const couponGrants = pgTable(
  "coupon_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    couponId: uuid("coupon_id").notNull().references(() => coupons.id),
    account: text("account").notNull().references(() => users.account),
    amountMicro: micro("amount_micro").notNull(),
    usedMicro: micro("used_micro").notNull().default(sql`0`),
    /** Info: (20261219 - Luphia) null 表示不會到期 */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Info: (20261219 - Luphia) 到期處理後填入：失效的點數與處理時間 */
    expiredMicro: micro("expired_micro"),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("coupon_grants_coupon_account_uq").on(t.couponId, t.account),
    index("coupon_grants_account_idx").on(t.account),
    index("coupon_grants_expiry_idx").on(t.expiresAt).where(sql`${t.expiredAt} is null and ${t.expiresAt} is not null`),
    check("coupon_grants_used_ck", sql`${t.usedMicro} >= 0 and ${t.usedMicro} + coalesce(${t.expiredMicro}, 0) <= ${t.amountMicro}`),
  ],
);

/**
 * Info: (20261219 - Luphia) 系統設定（鍵值）。目前用於成本估算參數：
 * fx_rate_percent（換匯成本率，%）、fx_base（upstream｜deposits）、hw_monthly_usd（每月硬體成本）。
 */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Info: (20261219 - Luphia) 以 AI 重新估算成本參數的紀錄。status：pending（尚未決定）→ applied／discarded。 */
export const financeEstimates = pgTable(
  "finance_estimates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Info: (20261219 - Luphia) 管理者提供的補充資訊 */
    context: text("context"),
    modelId: text("model_id").notNull(),
    fxRatePercent: text("fx_rate_percent").notNull(),
    fxReason: text("fx_reason").notNull(),
    hwMonthlyUsd: text("hw_monthly_usd").notNull(),
    hwReason: text("hw_reason").notNull(),
    /** Info: (20261219 - Luphia) 估算當下的參數，供對照 */
    previous: jsonb("previous").$type<Record<string, string>>().notNull(),
    status: text("status").notNull().default("pending"),
    createdBy: text("created_by").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("finance_estimates_created_idx").on(t.createdAt)],
);

/**
 * Info: (20261219 - Luphia) 月費方案的訂閱，每個帳號一列。
 * 有效 = periodEnd 在未來。取消後用到 periodEnd，不再續扣；續扣時額度不足則 pastDue，加值服務暫停，補足後自動恢復。
 * lapsedAt：方案失效（到期未續）的時間；知識經驗在失效滿一年後刪除。重新訂閱時清除。
 */
export const subscriptions = pgTable("subscriptions", {
  account: text("account").primaryKey().references(() => users.account),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  /** Info: (20261219 - Luphia) 使用者取消的時間；有值表示到期後不再續扣 */
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  /** Info: (20261219 - Luphia) 續扣失敗（額度不足）的時間；補足後續扣成功時清除 */
  pastDueAt: timestamp("past_due_at", { withTimezone: true }),
  lapsedAt: timestamp("lapsed_at", { withTimezone: true }),
  /** Info: (20261219 - Luphia) 加值服務：知識經驗（預設關閉） */
  knowledgeEnabled: boolean("knowledge_enabled").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Info: (20261219 - Luphia) 每一次月費扣款；pointsMicro 是其中以優惠點數支付的部分 */
export const planCharges = pgTable(
  "plan_charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    account: text("account").notNull().references(() => users.account),
    amountMicro: micro("amount_micro").notNull(),
    pointsMicro: micro("points_micro").notNull().default(sql`0`),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("plan_charges_account_idx").on(t.account, t.createdAt), index("plan_charges_created_idx").on(t.createdAt)],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/**
 * Info: (20261219 - Luphia) 知識經驗：成功呼叫的輸入與輸出，gzip 壓縮後以 AES-256-GCM 加密（金鑰由主金鑰以 HKDF 導出，與上游金鑰的不同）。
 * 只給帳號本人（內部金鑰則給管理者）下載與刪除；平臺不使用這些資料。
 */
export const knowledgeItems = pgTable(
  "knowledge_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Info: (20261219 - Luphia) 使用者的帳號；內部金鑰的紀錄為 null */
    account: text("account").references(() => users.account),
    internalKeyId: uuid("internal_key_id").references(() => internalKeys.id),
    apiKeyId: uuid("api_key_id"),
    requestId: uuid("request_id").notNull(),
    modelId: text("model_id").notNull(),
    /** Info: (20261219 - Luphia) 介面：chat（OpenAI 相容）或 messages（Anthropic 原生） */
    format: text("format").notNull(),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    /** Info: (20261219 - Luphia) 列表顯示用的輸入開頭（同樣加密） */
    preview: bytea("preview").notNull(),
    payload: bytea("payload").notNull(),
    /** Info: (20261219 - Luphia) 壓縮加密後的大小 */
    bytes: integer("bytes").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("knowledge_items_account_idx").on(t.account, t.createdAt),
    index("knowledge_items_internal_idx").on(t.internalKeyId, t.createdAt),
    uniqueIndex("knowledge_items_request_uq").on(t.requestId),
    check("knowledge_items_owner_ck", sql`(${t.account} is null) <> (${t.internalKeyId} is null)`),
  ],
);

/**
 * Info: (20261219 - Luphia) Locutus 節點（Borg 的推論節點）。節點以 `borg-locutus-link/1` 主動連到閘道的集線器；
 * 只有登錄在這裡且啟用的地址才派單。地址是節點金鑰導出的以太坊地址（小寫 0x…）。
 */
export const locutusNodes = pgTable("locutus_nodes", {
  address: text("address").primaryKey(),
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** Info: (20261219 - Luphia) 最近一次連線時節點回報的程式版本（例如 locutusd/0.1.0） */
  agent: text("agent"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Info: (20261219 - Luphia) Locutus 節點對每個請求簽署的收據：請求原文的雜湊、模型與 token 數。
 * 計費仍以閘道自己解析的 usage 為準；收據用於稽核與對帳。valid 為 false 表示簽章或內容不符。
 */
export const locutusReceipts = pgTable(
  "locutus_receipts",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    /** Info: (20261219 - Luphia) 集線器派單的編號 */
    jobId: text("job_id").notNull(),
    /** Info: (20261219 - Luphia) 對應的閘道請求（requests.id）；集線器單獨測試時為 null */
    requestId: uuid("request_id"),
    nodeAddress: text("node_address").notNull(),
    /** Info: (20261219 - Luphia) sha256(請求原文)，hex */
    requestHash: text("request_hash").notNull(),
    model: text("model").notNull(),
    modelSha256: text("model_sha256").notNull(),
    promptTokens: bigint("prompt_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    signature: text("signature").notNull(),
    valid: boolean("valid").notNull(),
    /** Info: (20261219 - Luphia) valid 為 false 時的原因 */
    invalidReason: text("invalid_reason"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("locutus_receipts_job_uq").on(t.jobId), index("locutus_receipts_node_created_idx").on(t.nodeAddress, t.createdAt)],
);

/** Info: (20261227 - Luphia) 執行狀態與管理者開關分離，租約供多個閘道共同排程。 */
export const catalogHealth = pgTable("catalog_health", {
  target: text("target").primaryKey(),
  revision: text("revision").notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  successAt: timestamp("success_at", { withTimezone: true }),
  latencyMs: integer("latency_ms"),
  reason: text("reason"),
  failures: integer("failures").notNull().default(0),
  isolated: boolean("isolated").notNull().default(false),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
});
