import { newApiKey } from "@aihub/auth";
import { usdToMicro } from "@aihub/billing";
import {
  type DepositEvent,
  type DepositSnapshot,
  type SignInContext,
  SignInError,
  aihubDepositAbi,
  depositBlocker,
  encodeDeposit,
  formatBolt,
  formatRate,
  issueSignInNonce,
  parseBolt,
  signInMessage,
  usdMicroForWei,
  verifySignIn,
  weiForUsdMicro,
} from "@aihub/borgchain";
import type { AgentKeyResult } from "@aihub/db";
import type { Hono, MiddlewareHandler } from "hono";
import { type Address, isAddress, toHex } from "viem";
import type { ApiKeyInfo } from "./app";

/** Info: (20261219 - Luphia) 額度不足（402）時附在錯誤裡，讓程式知道去哪裡儲值 */
export const DEPOSIT_HINT = { asset: "BOLT", info: "/v1/deposit", quote: "/v1/deposit/quote", docs: "/docs#儲值" } as const;

export interface AgentDeps {
  signIn: SignInContext;
  /** Info: (20261219 - Luphia) 簽出 nonce 的金鑰（由主金鑰導出） */
  nonceKey: Buffer;
  createKey: (k: { account: string; nonce: string; nonceExpiresAt: Date; name: string; keyHash: string; keyPrefix: string; limitMicro: bigint | null }) => Promise<AgentKeyResult>;
  revokeKey: (id: string, account: string) => Promise<boolean>;
  now?: () => number;
}

export interface DepositRow {
  chain: string;
  symbol: string;
  amountRaw: bigint;
  rateMicro: bigint;
  payer: string | null;
  grossMicro: bigint;
  feeMicro: bigint;
  creditMicro: bigint;
  txHash: string;
  logIndex: number;
  blockNumber: bigint;
  createdAt: Date;
}

export interface DepositDeps {
  /** Info: (20261219 - Luphia) chain-worker 寫入的入金合約快照；入金功能未運作時為 null */
  snapshot: () => Promise<DepositSnapshot | null>;
  feeBps: bigint;
  list: (account: string, limit: number) => Promise<DepositRow[]>;
  byTx: (account: string, txHash: string) => Promise<DepositRow[]>;
  /** Info: (20261219 - Luphia) 交易裡由入金合約發出的事件；交易還沒上鏈時為 null */
  txEvents: (contract: Address, txHash: `0x${string}`) => Promise<DepositEvent[] | null>;
  now?: () => number;
}

type Env = { Variables: { apiKey: ApiKeyInfo } };
const apiError = (status: number, code: string, message: string, type = "invalid_request_error") => ({ status, body: { error: { message, type, code } } });
const usd = (micro: bigint): number => Number(micro) / 1_000_000;
const nowSec = (now?: () => number) => Math.floor((now ?? Date.now)() / 1000);

/** Info: (20261219 - Luphia) 代理以自己的金鑰開帳號、取得與撤銷 API 金鑰 */
export function registerAgentRoutes(app: Hono<Env>, deps: AgentDeps, requireApiKey: MiddlewareHandler<Env>) {
  // Info: (20261219 - Luphia) 取得要簽的登入訊息。不需要金鑰、不寫資料庫：nonce 由伺服器簽出，5 分鐘內有效
  app.get("/v1/auth/nonce", (c) => {
    const address = c.req.query("address") ?? "";
    if (!isAddress(address, { strict: false })) {
      const e = apiError(400, "invalid_address", "Query parameter `address` must be a 0x-prefixed 20-byte address.");
      return c.json(e.body, 400);
    }
    const now = nowSec(deps.now);
    const nonce = issueSignInNonce(deps.nonceKey, now);
    const { message, expiresAt } = signInMessage(deps.signIn, address as Address, nonce, now);
    return c.json({ data: { account: address.toLowerCase(), nonce, message, expires_at: new Date(expiresAt * 1000).toISOString() } });
  });

  // Info: (20261219 - Luphia) 以簽好的訊息建立 API 金鑰；帳號不存在就建立（帳號就是簽署的地址）
  app.post("/v1/auth/keys", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { message?: unknown; signature?: unknown; name?: unknown; limit_usd?: unknown } | null;
    const fail = (status: 400 | 401 | 403 | 409, code: string, message: string) => c.json(apiError(status, code, message, status === 401 ? "authentication_error" : "invalid_request_error").body, status);
    if (typeof body?.message !== "string" || typeof body.signature !== "string") return fail(400, "invalid_request", "Body must include `message` (from GET /v1/auth/nonce) and `signature` (EIP-191 personal_sign of that message).");
    const name = body.name === undefined ? "agent" : typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 1 || name.length > 50) return fail(400, "invalid_name", "`name` must be 1 to 50 characters.");
    let limitMicro: bigint | null = null;
    if (body.limit_usd !== undefined && body.limit_usd !== null) {
      try {
        limitMicro = usdToMicro(String(body.limit_usd));
      } catch {
        return fail(400, "invalid_limit", "`limit_usd` must be a number with at most 6 decimal places.");
      }
      if (limitMicro <= 0n || limitMicro > 1_000_000n * 1_000_000n) return fail(400, "invalid_limit", "`limit_usd` must be greater than 0 and at most 1,000,000.");
    }

    let signed: Awaited<ReturnType<typeof verifySignIn>>;
    try {
      signed = await verifySignIn(deps.signIn, deps.nonceKey, body.message, body.signature as `0x${string}`, nowSec(deps.now));
    } catch (e) {
      if (e instanceof SignInError) return fail(e.code === "invalid_signature" ? 401 : 400, e.code, e.message);
      throw e;
    }
    const k = newApiKey();
    const r = await deps.createKey({ account: signed.account, nonce: signed.nonce, nonceExpiresAt: new Date(signed.expiresAt * 1000), name, keyHash: k.hash, keyPrefix: k.prefix, limitMicro });
    if (!r.ok) {
      if (r.code === "nonce_used") return fail(409, "nonce_used", "This sign-in message was already used. Get a new one from GET /v1/auth/nonce.");
      if (r.code === "account_disabled") return fail(403, "account_disabled", "This account is disabled.");
      return fail(409, "too_many_keys", "This account already has 20 active keys. Revoke one with DELETE /v1/key first.");
    }
    // Info: (20261219 - Luphia) 完整金鑰只在這裡回傳一次
    return c.json({ data: { key: k.key, id: r.id, name, prefix: k.prefix, account: signed.account, limit_usd: limitMicro === null ? null : usd(limitMicro), created_account: r.createdAccount } }, 201);
  });

  // Info: (20261219 - Luphia) 撤銷目前使用的這把金鑰
  app.delete("/v1/key", requireApiKey, async (c) => {
    const key = c.get("apiKey");
    if (key.internal) return c.json(apiError(403, "internal_key", "Internal service keys are managed in the admin console.").body, 403);
    const ok = await deps.revokeKey(key.id, key.account);
    return ok ? c.json({ data: { revoked: true, prefix: key.keyPrefix } }) : c.json(apiError(404, "not_found", "Key not found.").body, 404);
  });
}

const depositAbi = aihubDepositAbi.filter((x) => x.type === "function" && x.name === "deposit");

function rowJson(rows: DepositRow[], status: "credited") {
  const sum = (f: (r: DepositRow) => bigint) => rows.reduce((a, r) => a + f(r), 0n);
  const first = rows[0]!;
  return {
    tx_hash: first.txHash,
    status,
    symbol: first.symbol,
    payer: first.payer,
    amount: first.symbol === "BOLT" ? formatBolt(sum((r) => r.amountRaw)) : usd(sum((r) => r.amountRaw)).toString(),
    rate_usd_per_unit: formatRate(first.rateMicro),
    gross_usd: usd(sum((r) => r.grossMicro)),
    fee_usd: usd(sum((r) => r.feeMicro)),
    credit_usd: usd(sum((r) => r.creditMicro)),
    block_number: Number(first.blockNumber),
    credited_at: first.createdAt.toISOString(),
  };
}

/** Info: (20261219 - Luphia) 純 API 的儲值：入金資訊、報價（附可直接簽署的交易）、入金紀錄與狀態 */
export function registerDepositRoutes(app: Hono<Env>, deps: DepositDeps, requireApiKey: MiddlewareHandler<Env>) {
  const unavailable = apiError(503, "deposit_unavailable", "Deposits are not available right now (the deposit contract is not deployed or cannot be reached).", "api_error");
  const noInternal = apiError(403, "internal_key", "Internal service keys have no account balance and cannot deposit.");

  app.get("/v1/deposit", async (c) => {
    const s = await deps.snapshot();
    if (!s) return c.json(unavailable.body, 503);
    const now = nowSec(deps.now);
    return c.json({
      data: {
        asset: "BOLT",
        decimals: 18,
        network: s.network,
        chain_id: s.chainId,
        rpc_url: s.rpcUrl,
        explorer_url: s.explorerUrl,
        contract: s.contract,
        rate_usd_per_bolt: formatRate(BigInt(s.usdMicroPerBolt)),
        rate_valid_until: new Date(s.rateValidUntil * 1000).toISOString(),
        rate_expired: BigInt(s.usdMicroPerBolt) === 0n || now > s.rateValidUntil,
        min_deposit_usd: usd(BigInt(s.minDepositUsdMicro)),
        fee_percent: Number(deps.feeBps) / 100,
        paused: s.paused,
        // Info: (20261219 - Luphia) 入帳暫停時入金交易仍會成功，恢復後補入帳
        crediting_delayed: s.halted !== null,
        abi: depositAbi,
      },
    });
  });

  app.post("/v1/deposit/quote", requireApiKey, async (c) => {
    const key = c.get("apiKey");
    if (key.internal) return c.json(noInternal.body, 403);
    const s = await deps.snapshot();
    if (!s) return c.json(unavailable.body, 503);
    const body = (await c.req.json().catch(() => null)) as { amount_usd?: unknown; amount_bolt?: unknown } | null;
    const bad = (code: string, message: string) => c.json(apiError(400, code, message).body, 400);
    const rate = BigInt(s.usdMicroPerBolt);
    const hasUsd = body?.amount_usd !== undefined && body.amount_usd !== null;
    const hasBolt = body?.amount_bolt !== undefined && body.amount_bolt !== null;
    if (hasUsd === hasBolt) return bad("invalid_request", "Provide exactly one of `amount_usd` (number, before the fee) or `amount_bolt` (decimal string).");
    if (rate === 0n) return bad("rate_expired", "The BOLT rate has not been set yet.");

    let wei: bigint;
    let minUsdMicro: bigint;
    try {
      if (hasUsd) {
        minUsdMicro = usdToMicro(String(body!.amount_usd));
        if (minUsdMicro <= 0n) throw new Error();
        wei = weiForUsdMicro(minUsdMicro, rate);
      } else {
        wei = parseBolt(String(body!.amount_bolt));
        if (wei <= 0n) throw new Error();
        minUsdMicro = usdMicroForWei(wei, rate);
      }
    } catch {
      return bad("invalid_amount", "`amount_usd` must be a positive number with at most 6 decimal places; `amount_bolt` a positive decimal string with at most 18.");
    }
    const blocker = depositBlocker({ paused: s.paused, usdMicroPerBolt: rate, rateValidUntil: BigInt(s.rateValidUntil), minDepositUsdMicro: BigInt(s.minDepositUsdMicro) }, wei, BigInt(nowSec(deps.now)));
    if (blocker === "paused") return bad("deposit_paused", "Deposits are paused. A deposit sent now would fail.");
    if (blocker === "rate_expired") return bad("rate_expired", "The BOLT rate has expired. A deposit sent now would fail; try again after it is renewed.");
    if (blocker === "below_minimum") return bad("below_minimum_deposit", `The minimum deposit is ${usd(BigInt(s.minDepositUsdMicro))} USD before the fee.`);

    const gross = usdMicroForWei(wei, rate);
    const fee = (gross * deps.feeBps) / 10_000n;
    return c.json({
      data: {
        account: key.account,
        amount_bolt: formatBolt(wei),
        amount_wei: wei.toString(),
        gross_usd: usd(gross),
        fee_usd: usd(fee),
        credit_usd: usd(gross - fee),
        rate_usd_per_bolt: formatRate(rate),
        rate_valid_until: new Date(s.rateValidUntil * 1000).toISOString(),
        min_usd_micro: minUsdMicro.toString(),
        tx: { chainId: s.chainId, to: s.contract, value: toHex(wei), data: encodeDeposit(key.account as Address, minUsdMicro) },
      },
    });
  });

  app.get("/v1/deposits", requireApiKey, async (c) => {
    const key = c.get("apiKey");
    if (key.internal) return c.json(noInternal.body, 403);
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(c.req.query("limit") ?? 20)) || 20));
    const rows = await deps.list(key.account, limit);
    return c.json({ data: rows.map((r) => rowJson([r], "credited")) });
  });

  app.get("/v1/deposits/:tx", requireApiKey, async (c) => {
    const key = c.get("apiKey");
    if (key.internal) return c.json(noInternal.body, 403);
    const tx = c.req.param("tx").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(tx)) return c.json(apiError(400, "invalid_tx_hash", "The transaction hash must be 0x followed by 64 hex digits.").body, 400);
    const rows = await deps.byTx(key.account, tx);
    if (rows.length > 0) return c.json({ data: rowJson(rows, "credited") });

    const s = await deps.snapshot();
    const events = s ? await deps.txEvents(s.contract, tx as `0x${string}`).catch(() => null) : null;
    const mine = (events ?? []).filter((e) => e.account === key.account);
    if (mine.length === 0) return c.json({ data: { tx_hash: tx, status: "not_found" } });
    const gross = mine.reduce((a, e) => a + e.usdMicro, 0n);
    const fee = mine.reduce((a, e) => a + (e.usdMicro * deps.feeBps) / 10_000n, 0n);
    return c.json({
      data: {
        tx_hash: tx,
        status: "pending",
        symbol: "BOLT",
        payer: mine[0]!.payer,
        amount: formatBolt(mine.reduce((a, e) => a + e.amountWei, 0n)),
        rate_usd_per_unit: formatRate(mine[0]!.rate),
        gross_usd: usd(gross),
        fee_usd: usd(fee),
        credit_usd: usd(gross - fee),
        block_number: Number(mine[0]!.blockNumber),
        credited_at: null,
      },
    });
  });
}
