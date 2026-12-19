/**
 * Info: (20261219 - Luphia) Sign in with CAFECA 的伺服器端驗證。
 * 協定與驗證步驟依 CAFECA-IO/cafeca 的 README §4 與 app/src/lib/signin.ts；
 * AIHub 額外要求「必須是本人的身分帳戶」，不接受 AI 子錢包（支出通道帳戶）。
 */
import { createPublicClient, hashTypedData, http, isAddress, type Address, type Hex } from "viem";

export const MAGIC_1271 = "0x1626ba7e";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export interface SignInMessage {
  domain: string;
  uri: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  statement: string;
  /** Info: (20261219 - Luphia) 使用者同意提供的 claims，排序後以逗號分隔 */
  claims: string;
  /** Info: (20261219 - Luphia) 簽章通道；AIHub 不要求通道，必須是空字串 */
  channel: string;
}

export interface SignInResponse {
  v: 1;
  type: "cafeca:auth";
  account: Address;
  chainId: number;
  message: SignInMessage;
  signature: Hex;
  claims?: { handle?: string | null };
  state?: string;
}

export const SIGNIN_TYPES = {
  SignIn: [
    { name: "domain", type: "string" },
    { name: "uri", type: "string" },
    { name: "nonce", type: "string" },
    { name: "issuedAt", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
    { name: "statement", type: "string" },
    { name: "claims", type: "string" },
    { name: "channel", type: "string" },
  ],
} as const;

/** Info: (20261219 - Luphia) EIP-712 雜湊：domain 綁定鏈與使用者自己的身分合約 */
export function signInHash(account: Address, chainId: number, m: SignInMessage): Hex {
  return hashTypedData({
    domain: { name: "CAFECA Sign-In", version: "1", chainId, verifyingContract: account },
    types: SIGNIN_TYPES,
    primaryType: "SignIn",
    message: { ...m, issuedAt: BigInt(m.issuedAt), expiresAt: BigInt(m.expiresAt) },
  });
}

const ABI = {
  isValidSignature: [
    { type: "function", name: "isValidSignature", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "bytes" }], outputs: [{ type: "bytes4" }] },
  ],
  isModuleInstalled: [
    { type: "function", name: "isModuleInstalled", stateMutability: "view", inputs: [{ type: "uint256" }, { type: "address" }, { type: "bytes" }], outputs: [{ type: "bool" }] },
  ],
  isPending: [{ type: "function", name: "isPending", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }] }],
  parentOf: [{ type: "function", name: "parentOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address" }] }],
} as const;

export type ReadContract = (p: {
  address: Address;
  abi: readonly unknown[];
  functionName: string;
  args: readonly unknown[];
}) => Promise<unknown>;

export interface VerifyOptions {
  /** Info: (20261219 - Luphia) AIHub 的 origin，必須與簽署訊息中的 domain 完全相同 */
  domain: string;
  /** Info: (20261219 - Luphia) 後端發出、尚未使用過的 nonce */
  nonce: string;
  chainId: number;
  /** Info: (20261219 - Luphia) KeyringValidator：本人的 Passkey／實體卡簽章都經由它驗證 */
  keyring: Address;
  recovery?: Address;
  /** Info: (20261219 - Luphia) 有提供時加查 ChannelManager.parentOf(account) 必須為零位址 */
  channelManager?: Address;
  readContract: ReadContract;
  /** Info: (20261219 - Luphia) 向 CAFECA 查詢帳戶目前的代稱；失敗或沒有時回傳 null */
  lookupHandle?: (account: Address) => Promise<string | null>;
  /** Info: (20261219 - Luphia) 現在時間（Unix 秒），測試用 */
  now?: number;
}

export interface VerifiedSignIn {
  /** Info: (20261219 - Luphia) 身分合約地址，一律小寫；AIHub 的使用者主鍵 */
  account: Address;
  handle: string | null;
  /** Info: (20261219 - Luphia) 身分正在恢復中：應暫停建立 API Key 等敏感操作 */
  recoveryPending: boolean;
}

export type SignInErrorCode =
  | "invalid_response"
  | "domain_mismatch"
  | "nonce_mismatch"
  | "chain_mismatch"
  | "expired"
  | "bad_signature"
  | "sub_wallet_not_allowed";

export class SignInError extends Error {
  constructor(
    readonly code: SignInErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

const fail = (code: SignInErrorCode, message: string): never => {
  throw new SignInError(code, message);
};

export async function verifyCafecaSignIn(res: SignInResponse, o: VerifyOptions): Promise<VerifiedSignIn> {
  const now = o.now ?? Math.floor(Date.now() / 1000);
  const m = res?.message;
  if (!res || res.v !== 1 || res.type !== "cafeca:auth" || !m || typeof res.signature !== "string") {
    fail("invalid_response", "不是 CAFECA 登入回應");
  }
  if (!isAddress(res.account)) fail("invalid_response", "帳戶地址錯誤");
  if (m.domain !== o.domain) fail("domain_mismatch", "登入訊息的網域不符（可能來自仿冒網站）");
  if (m.nonce !== o.nonce) fail("nonce_mismatch", "nonce 不符");
  if (res.chainId !== o.chainId) fail("chain_mismatch", "鏈 ID 不符");
  if (!Number.isSafeInteger(m.issuedAt) || !Number.isSafeInteger(m.expiresAt)) fail("invalid_response", "登入時間格式錯誤");
  if (now > m.expiresAt) fail("expired", "登入已過期");
  if (m.issuedAt > now + 60) fail("expired", "登入時間不合理");
  // Info: (20261219 - Luphia) AIHub 不要求簽章通道；帶了通道的回應不是我們發出的請求
  if ((m.channel ?? "") !== "") fail("invalid_response", "未預期的簽章通道");

  const hash = signInHash(res.account, res.chainId, m);
  const magic = await o
    .readContract({ address: res.account, abi: ABI.isValidSignature, functionName: "isValidSignature", args: [hash, res.signature] })
    .catch(() => "0x");
  if (magic !== MAGIC_1271) fail("bad_signature", "簽章驗證失敗");

  // Info: (20261219 - Luphia) ── 排除 AI 子錢包 ──
  // Info: (20261219 - Luphia) AI 子錢包（支出通道帳戶）也能產生有效的 ERC-1271 簽章，但它由 ChannelValidator 驗證、
  // Info: (20261219 - Luphia) 沒有安裝 KeyringValidator。三道檢查任一不過就拒絕：
  // Info: (20261219 - Luphia) 1. 簽章前 20 bytes 的 validator 必須是 KeyringValidator
  const validator = res.signature.slice(0, 42).toLowerCase();
  if (validator !== o.keyring.toLowerCase()) fail("sub_wallet_not_allowed", "只接受以 Passkey 或 CAFECA 卡簽署的本人登入");
  // Info: (20261219 - Luphia) 2. 帳戶必須安裝 KeyringValidator（ERC-7579 module type 1 = validator）；不依賴簽章格式
  const hasKeyring = await o
    .readContract({ address: res.account, abi: ABI.isModuleInstalled, functionName: "isModuleInstalled", args: [1n, o.keyring, "0x"] })
    .catch(() => false);
  if (hasKeyring !== true) fail("sub_wallet_not_allowed", "這個帳戶不是 CAFECA 身分帳戶");
  // Info: (20261219 - Luphia) 3. 有 ChannelManager 位址時，確認它不是任何人的通道帳戶
  if (o.channelManager) {
    const parent = await o.readContract({ address: o.channelManager, abi: ABI.parentOf, functionName: "parentOf", args: [res.account] });
    if (typeof parent !== "string" || parent.toLowerCase() !== ZERO_ADDRESS) fail("sub_wallet_not_allowed", "AI 子錢包不可登入 AIHub");
  }

  const granted = m.claims ? m.claims.split(",") : [];
  let handle: string | null = null;
  if (granted.includes("handle") && o.lookupHandle) handle = await o.lookupHandle(res.account).catch(() => null);

  const recoveryPending = o.recovery
    ? Boolean(await o.readContract({ address: o.recovery, abi: ABI.isPending, functionName: "isPending", args: [res.account] }).catch(() => false))
    : false;

  return { account: res.account.toLowerCase() as Address, handle, recoveryPending };
}

// Info: (20261219 - Luphia) ───────────────────────── 連線到 CAFECA ─────────────────────────

export interface CafecaConfiguration {
  issuer: string;
  sdk?: string;
  chain: { id: number; rpc: string };
  contracts: { keyring: Address; recovery?: Address } | null;
}

export interface VerifierOptions {
  /** Info: (20261219 - Luphia) CAFECA 錢包網址，例如 https://cafeca.io */
  wallet: string;
  /** Info: (20261219 - Luphia) 覆寫 RPC；未提供時使用錢包設定檔公布的公開 RPC */
  rpcUrl?: string;
  /** Info: (20261219 - Luphia) ChannelManager 位址（錢包設定檔目前沒有公布，需另外提供才會加查） */
  channelManager?: Address;
}

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

export function createCafecaVerifier(opts: VerifierOptions) {
  let cfg: Promise<CafecaConfiguration> | null = null;
  const config = () =>
    (cfg ??= fetch(new URL("/.well-known/cafeca-configuration", opts.wallet), { signal: AbortSignal.timeout(10_000) })
      .then(async (r) => {
        if (!r.ok) throw new Error(`無法讀取 CAFECA 設定（HTTP ${r.status}）`);
        const c = (await r.json()) as CafecaConfiguration;
        if (!c.contracts?.keyring || !c.chain?.rpc) throw new Error("CAFECA 設定缺少鏈或合約資訊");
        return c;
      })
      .catch((e) => {
        cfg = null; // Info: (20261219 - Luphia) 下次重試
        throw e;
      }));

  let client: ReturnType<typeof createPublicClient> | null = null;

  return {
    config,
    async verify(response: SignInResponse, p: { domain: string; nonce: string; now?: number }): Promise<VerifiedSignIn> {
      const c = await config();
      const pc = (client ??= createPublicClient({ transport: http(opts.rpcUrl ?? c.chain.rpc, { timeout: 10_000 }) }));
      return verifyCafecaSignIn(response, {
        domain: p.domain,
        nonce: p.nonce,
        now: p.now,
        chainId: c.chain.id,
        keyring: c.contracts!.keyring,
        recovery: c.contracts!.recovery,
        channelManager: opts.channelManager,
        readContract: (q) => pc.readContract(q as Parameters<typeof pc.readContract>[0]),
        lookupHandle: async (a) => {
          const r = await fetch(new URL(`/api/profile?q=${a}`, opts.wallet), { signal: AbortSignal.timeout(5_000) });
          if (!r.ok) return null;
          const h = ((await r.json()) as { handle?: string | null }).handle;
          return typeof h === "string" && HANDLE_RE.test(h) ? h : null;
        },
      });
    },
  };
}
