import { hashApiKey, newApiKey, newInternalKey } from "@aihub/auth";
import type { DepositEvent, DepositSnapshot } from "@aihub/borgchain";
import type { AgentKeyResult } from "@aihub/db";
import { decodeFunctionData, getAddress, hexToBigInt } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aihubDepositAbi } from "@aihub/borgchain";
import { beforeEach, describe, expect, it } from "vitest";
import type { DepositRow } from "./accounts";
import { createApp, type ApiKeyInfo } from "./app";

const NOW = 1_900_000_000_000;
const agent = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const ACCOUNT = agent.address.toLowerCase();
const CONTRACT = "0x00000000000000000000000000000000000000aa" as const;
const BOLT = 10n ** 18n;

const snapshot = (o: Partial<DepositSnapshot> = {}): DepositSnapshot => ({
  network: "testnet",
  chainId: 28222,
  rpcUrl: "https://borg-rpc.caloud.tw",
  explorerUrl: "https://borg-explorer.caloud.tw",
  contract: CONTRACT,
  admin: CONTRACT,
  treasury: CONTRACT,
  rateSetter: CONTRACT,
  usdMicroPerBolt: "100000",
  rateValidUntil: NOW / 1000 + 86400,
  minDepositUsdMicro: "100000000",
  paused: false,
  seq: "0",
  cursorBlock: "10",
  halted: null,
  ...o,
});

interface Store {
  keys: { account: string; name: string; hash: string; prefix: string; limitMicro: bigint | null; id: string; disabled: boolean }[];
  nonces: Set<string>;
  disabled: Set<string>;
  deposits: (DepositRow & { account: string })[];
  events: Map<string, DepositEvent[]>;
  snap: DepositSnapshot | null;
}
let st: Store;

function app() {
  return createApp({
    findApiKey: async (hash): Promise<ApiKeyInfo | null> => {
      const k = st.keys.find((x) => x.hash === hash && !x.disabled);
      if (k) return { id: k.id, account: k.account, name: k.name, keyPrefix: k.prefix, limitMicro: k.limitMicro };
      return hash === internal.hash ? { id: "int", account: "internal", name: "int", keyPrefix: internal.prefix, limitMicro: null, internal: { budgetMicro: null } } : null;
    },
    getBalanceMicro: async () => 0n,
    agents: {
      signIn: { domain: "aihub.caloud.tw", uri: "https://aihub.caloud.tw", chainId: 28222 },
      nonceKey: Buffer.alloc(32, 3),
      now: () => NOW,
      createKey: async (k): Promise<AgentKeyResult> => {
        if (st.nonces.has(k.nonce)) return { ok: false, code: "nonce_used" };
        st.nonces.add(k.nonce);
        if (st.disabled.has(k.account)) return { ok: false, code: "account_disabled" };
        if (st.keys.filter((x) => x.account === k.account && !x.disabled).length >= 20) return { ok: false, code: "too_many_keys" };
        const createdAccount = !st.keys.some((x) => x.account === k.account);
        const id = `key${st.keys.length + 1}`;
        st.keys.push({ account: k.account, name: k.name, hash: k.keyHash, prefix: k.keyPrefix, limitMicro: k.limitMicro, id, disabled: false });
        return { ok: true, id, createdAccount };
      },
      revokeKey: async (id, account) => {
        const k = st.keys.find((x) => x.id === id && x.account === account && !x.disabled);
        if (k) k.disabled = true;
        return Boolean(k);
      },
    },
    deposit: {
      snapshot: async () => st.snap,
      feeBps: 500n,
      now: () => NOW,
      list: async (account, limit) => st.deposits.filter((d) => d.account === account).slice(0, limit),
      byTx: async (account, tx) => st.deposits.filter((d) => d.account === account && d.txHash === tx),
      txEvents: async (_c, tx) => st.events.get(tx) ?? null,
    },
  });
}
const internal = newInternalKey();

beforeEach(() => {
  st = { keys: [], nonces: new Set(), disabled: new Set(), deposits: [], events: new Map(), snap: snapshot() };
});

/** Info: (20261219 - Luphia) 走完代理開帳號的流程，回傳 API 金鑰 */
async function signUp(a = app(), body: Record<string, unknown> = {}) {
  const n = (await (await a.request(`/v1/auth/nonce?address=${agent.address}`)).json()) as { data: { message: string } };
  const signature = await agent.signMessage({ message: n.data.message });
  return a.request("/v1/auth/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: n.data.message, signature, ...body }) });
}
const bearer = (key: string) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" });

describe("代理開帳號", () => {
  it("取得訊息 → 簽署 → 取得 API 金鑰；帳號是代理的地址，金鑰可以立即使用", async () => {
    const a = app();
    const n = await a.request(`/v1/auth/nonce?address=${agent.address}`);
    expect(n.status).toBe(200);
    const nb = (await n.json()) as { data: { account: string; message: string; expires_at: string } };
    expect(nb.data.account).toBe(ACCOUNT);
    expect(nb.data.message).toContain(getAddress(ACCOUNT));
    expect(nb.data.expires_at).toBe(new Date(NOW + 300_000).toISOString());

    const res = await signUp(a, { name: "my agent", limit_usd: 50 });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { key: string; account: string; name: string; limit_usd: number; created_account: boolean } };
    expect(body.data).toMatchObject({ account: ACCOUNT, name: "my agent", limit_usd: 50, created_account: true });
    expect(st.keys[0]!.hash).toBe(hashApiKey(body.data.key));

    const me = await a.request("/v1/key", { headers: bearer(body.data.key) });
    expect(((await me.json()) as { data: { account: string } }).data.account).toBe(ACCOUNT);

    // Info: (20261219 - Luphia) 第二把：同一個帳號
    const again = (await (await signUp(a)).json()) as { data: { created_account: boolean; name: string } };
    expect(again.data).toMatchObject({ created_account: false, name: "agent" });
  });

  it("同一則簽好的訊息不能用兩次", async () => {
    const a = app();
    const n = (await (await a.request(`/v1/auth/nonce?address=${agent.address}`)).json()) as { data: { message: string } };
    const body = JSON.stringify({ message: n.data.message, signature: await agent.signMessage({ message: n.data.message }) });
    const post = () => a.request("/v1/auth/keys", { method: "POST", headers: { "content-type": "application/json" }, body });
    expect((await post()).status).toBe(201);
    const second = await post();
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe("nonce_used");
  });

  it("簽章不符回 401；參數錯誤回 400；帳號停用回 403", async () => {
    const a = app();
    const n = (await (await a.request(`/v1/auth/nonce?address=${agent.address}`)).json()) as { data: { message: string } };
    const other = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
    const forged = await a.request("/v1/auth/keys", { method: "POST", body: JSON.stringify({ message: n.data.message, signature: await other.signMessage({ message: n.data.message }) }) });
    expect(forged.status).toBe(401);
    expect(((await forged.json()) as { error: { code: string } }).error.code).toBe("invalid_signature");

    expect((await a.request("/v1/auth/nonce?address=0x123")).status).toBe(400);
    expect((await a.request("/v1/auth/keys", { method: "POST", body: "{}" })).status).toBe(400);
    expect((await signUp(a, { name: "" })).status).toBe(400);
    expect((await signUp(a, { limit_usd: -1 })).status).toBe(400);

    st.disabled.add(ACCOUNT);
    expect((await signUp(a)).status).toBe(403);
  });

  it("DELETE /v1/key 撤銷目前這把金鑰；內部金鑰不能用", async () => {
    const a = app();
    const { data } = (await (await signUp(a)).json()) as { data: { key: string } };
    const del = await a.request("/v1/key", { method: "DELETE", headers: bearer(data.key) });
    expect(del.status).toBe(200);
    expect((await a.request("/v1/key", { headers: bearer(data.key) })).status).toBe(401);
    expect((await a.request("/v1/key", { method: "DELETE", headers: bearer(internal.key) })).status).toBe(403);
  });
});

describe("儲值 API", () => {
  async function key() {
    return ((await (await signUp(app())).json()) as { data: { key: string } }).data.key;
  }

  it("GET /v1/deposit 不需要金鑰，回傳合約、牌價與 deposit 的 ABI；未部署時回 503", async () => {
    const res = await app().request("/v1/deposit");
    const b = (await res.json()) as { data: Record<string, unknown> & { abi: { name: string }[] } };
    expect(b.data).toMatchObject({ asset: "BOLT", chain_id: 28222, contract: CONTRACT, rate_usd_per_bolt: "0.100000", rate_expired: false, min_deposit_usd: 100, fee_percent: 5, paused: false, crediting_delayed: false });
    expect(b.data.abi.map((x) => x.name)).toEqual(["deposit"]);
    st.snap = null;
    expect((await app().request("/v1/deposit")).status).toBe(503);
  });

  it("以美元報價：BOLT 數量、手續費與可直接簽署的交易（帳號與最低折算金額已填入）", async () => {
    const k = await key();
    const res = await app().request("/v1/deposit/quote", { method: "POST", headers: bearer(k), body: JSON.stringify({ amount_usd: 100 }) });
    expect(res.status).toBe(200);
    const q = ((await res.json()) as { data: { amount_bolt: string; gross_usd: number; fee_usd: number; credit_usd: number; tx: { chainId: number; to: string; value: `0x${string}`; data: `0x${string}` } } }).data;
    expect(q).toMatchObject({ amount_bolt: "1000", gross_usd: 100, fee_usd: 5, credit_usd: 95 });
    expect(q.tx.chainId).toBe(28222);
    expect(q.tx.to).toBe(CONTRACT);
    expect(hexToBigInt(q.tx.value)).toBe(1000n * BOLT);
    const call = decodeFunctionData({ abi: aihubDepositAbi, data: q.tx.data });
    expect(call.args).toEqual([getAddress(ACCOUNT), 100_000_000n]);
  });

  it("以 BOLT 數量報價", async () => {
    const k = await key();
    const q = ((await (await app().request("/v1/deposit/quote", { method: "POST", headers: bearer(k), body: JSON.stringify({ amount_bolt: "1234.5" }) })).json()) as { data: { gross_usd: number; amount_wei: string } }).data;
    expect(q.gross_usd).toBe(123.45);
    expect(q.amount_wei).toBe((12345n * BOLT) / 10n + "");
  });

  it("報價被拒：低於最低、牌價過期、暫停、參數錯誤、內部金鑰", async () => {
    const k = await key();
    const quote = (body: unknown, auth = k) => app().request("/v1/deposit/quote", { method: "POST", headers: bearer(auth), body: JSON.stringify(body) });
    const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
    expect(await code(await quote({ amount_usd: 99 }))).toBe("below_minimum_deposit");
    expect(await code(await quote({ amount_usd: 100, amount_bolt: "1000" }))).toBe("invalid_request");
    expect(await code(await quote({ amount_usd: "abc" }))).toBe("invalid_amount");
    expect(await code(await quote({ amount_bolt: "1e3" }))).toBe("invalid_amount");
    st.snap = snapshot({ rateValidUntil: NOW / 1000 - 1 });
    expect(await code(await quote({ amount_usd: 100 }))).toBe("rate_expired");
    st.snap = snapshot({ paused: true });
    expect(await code(await quote({ amount_usd: 100 }))).toBe("deposit_paused");
    expect((await quote({ amount_usd: 100 }, internal.key)).status).toBe(403);
    expect((await app().request("/v1/deposit/quote", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("入金狀態：已入帳、已上鏈待入帳、找不到", async () => {
    const k = await key();
    const tx = `0x${"ab".repeat(32)}`;
    const other = `0x${"cd".repeat(32)}`;
    const get = async (h: string) => ((await (await app().request(`/v1/deposits/${h}`, { headers: bearer(k) })).json()) as { data: Record<string, unknown> }).data;

    expect(await get(tx)).toEqual({ tx_hash: tx, status: "not_found" });

    const ev: DepositEvent = { account: ACCOUNT as `0x${string}`, payer: ACCOUNT as `0x${string}`, amountWei: 1000n * BOLT, usdMicro: 100_000_000n, rate: 100_000n, seq: 1n, txHash: tx as `0x${string}`, logIndex: 0, blockNumber: 5n, blockHash: "0x01" };
    st.events.set(tx, [ev]);
    expect(await get(tx)).toMatchObject({ status: "pending", amount: "1000", gross_usd: 100, fee_usd: 5, credit_usd: 95, credited_at: null });
    // Info: (20261219 - Luphia) 別人帳號的入金不顯示
    st.events.set(other, [{ ...ev, account: "0x0000000000000000000000000000000000000001", txHash: other as `0x${string}` }]);
    expect((await get(other)).status).toBe("not_found");

    st.deposits.push({ account: ACCOUNT, chain: "eip155:28222", symbol: "BOLT", amountRaw: 1000n * BOLT, rateMicro: 100_000n, payer: ACCOUNT, grossMicro: 100_000_000n, feeMicro: 5_000_000n, creditMicro: 95_000_000n, txHash: tx, logIndex: 0, blockNumber: 5n, createdAt: new Date(NOW) });
    expect(await get(tx.toUpperCase().replace("0X", "0x"))).toMatchObject({ status: "credited", amount: "1000", credit_usd: 95, credited_at: new Date(NOW).toISOString() });

    const list = (await (await app().request("/v1/deposits?limit=5", { headers: bearer(k) })).json()) as { data: unknown[] };
    expect(list.data).toHaveLength(1);
    expect((await app().request("/v1/deposits/0x123", { headers: bearer(k) })).status).toBe(400);
  });
});
