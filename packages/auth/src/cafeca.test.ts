import { describe, expect, it } from "vitest";
import { SignInError, signInHash, verifyCafecaSignIn, type ReadContract, type SignInResponse, type VerifyOptions } from "./cafeca";
import { hashApiKey, isInternalKey, newApiKey, newInternalKey, newNonce, sha256Hex } from "./tokens";

const KEYRING = "0x86d8833eE7B8E4FD5F1EF6dA373cfFaeadCb96C9";
const RECOVERY = "0xe90E74B38740dE7D7BB52DFef603d8B8cAED0747";
const CHANNEL_MANAGER = "0x85dfc9F894ec5aA4b85De4590Ca9e671a5450AF6";
const ACCOUNT = "0x1111111111111111111111111111111111111111";
const ZERO = "0x0000000000000000000000000000000000000000";
const NOW = 1795000100;

const message = {
  domain: "https://aihub.example",
  uri: "https://aihub.example/",
  nonce: "abcDEF123456_-xy",
  issuedAt: 1795000000,
  expiresAt: 1795000300,
  statement: "登入 AIHub",
  claims: "handle",
  channel: "",
};

const response = (over: Partial<SignInResponse> = {}): SignInResponse => ({
  v: 1,
  type: "cafeca:auth",
  account: ACCOUNT,
  chainId: 8018,
  message,
  signature: `${KEYRING}${"ab".repeat(64)}` as `0x${string}`,
  ...over,
});

/** Info: (20261219 - Luphia) 模擬鏈上狀態；預設是一個正常的本人身分帳戶 */
function chain(state: { magic?: string; keyringInstalled?: boolean; pending?: boolean; parent?: string } = {}) {
  const calls: string[] = [];
  const readContract: ReadContract = async (q) => {
    calls.push(q.functionName);
    switch (q.functionName) {
      case "isValidSignature":
        return state.magic ?? "0x1626ba7e";
      case "isModuleInstalled":
        return state.keyringInstalled ?? true;
      case "isPending":
        return state.pending ?? false;
      case "parentOf":
        return state.parent ?? ZERO;
      default:
        throw new Error(`unexpected ${q.functionName}`);
    }
  };
  return { readContract, calls };
}

const opts = (readContract: ReadContract, over: Partial<VerifyOptions> = {}): VerifyOptions => ({
  domain: "https://aihub.example",
  nonce: message.nonce,
  chainId: 8018,
  keyring: KEYRING,
  recovery: RECOVERY,
  readContract,
  lookupHandle: async () => "luphia",
  now: NOW,
  ...over,
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof SignInError ? e.code : `unexpected: ${e}`;
  }
};

describe("signInHash", () => {
  it("與 CAFECA 官方 signin.ts 算出的雜湊相同", () => {
    // Info: (20261219 - Luphia) 向量由 CAFECA-IO/cafeca 的 app/src/lib/signin.ts 產生
    expect(signInHash(ACCOUNT, 8018, message)).toBe("0x25f0409a08c82b9e7412d34fe10c246a39bd19a891202e53ae97cb976fa35ba1");
  });
});

describe("verifyCafecaSignIn", () => {
  it("本人登入通過，帳戶轉為小寫並帶回代稱", async () => {
    const c = chain();
    const user = await verifyCafecaSignIn(response({ account: RECOVERY }), opts(c.readContract));
    expect(user).toEqual({ account: RECOVERY.toLowerCase(), handle: "luphia", recoveryPending: false });
  });

  it("以雜湊與簽章呼叫帳戶合約的 isValidSignature", async () => {
    const seen: unknown[] = [];
    const c = chain();
    await verifyCafecaSignIn(
      response(),
      opts(async (q) => {
        if (q.functionName === "isValidSignature") seen.push(q.address, ...q.args);
        return c.readContract(q);
      }),
    );
    expect(seen).toEqual([ACCOUNT, signInHash(ACCOUNT, 8018, message), response().signature]);
  });

  it("網域、nonce、鏈、時間不符都拒絕，且不會去查鏈", async () => {
    const c = chain();
    expect(await code(verifyCafecaSignIn(response(), opts(c.readContract, { domain: "https://evil.example" })))).toBe("domain_mismatch");
    expect(await code(verifyCafecaSignIn(response(), opts(c.readContract, { nonce: "other" })))).toBe("nonce_mismatch");
    expect(await code(verifyCafecaSignIn(response({ chainId: 1 }), opts(c.readContract)))).toBe("chain_mismatch");
    expect(await code(verifyCafecaSignIn(response(), opts(c.readContract, { now: message.expiresAt + 1 })))).toBe("expired");
    expect(await code(verifyCafecaSignIn(response(), opts(c.readContract, { now: message.issuedAt - 61 })))).toBe("expired");
    expect(c.calls).toEqual([]);
  });

  it("合約不認可簽章時拒絕", async () => {
    expect(await code(verifyCafecaSignIn(response(), opts(chain({ magic: "0xffffffff" }).readContract)))).toBe("bad_signature");
    const reverting: ReadContract = async () => {
      throw new Error("execution reverted");
    };
    expect(await code(verifyCafecaSignIn(response(), opts(reverting)))).toBe("bad_signature");
  });

  it("拒絕帶有簽章通道的回應", async () => {
    const withChannel = response({ message: { ...message, channel: "id.site.wallet.1795999999" } });
    expect(await code(verifyCafecaSignIn(withChannel, opts(chain().readContract)))).toBe("invalid_response");
  });

  describe("排除 AI 子錢包", () => {
    it("簽章不是經 KeyringValidator 驗證的（例如 ChannelValidator）", async () => {
      const sig = `0x2799138f2ba4aEd188560Da0F925de272e434a93${"ab".repeat(65)}` as `0x${string}`;
      expect(await code(verifyCafecaSignIn(response({ signature: sig }), opts(chain().readContract)))).toBe("sub_wallet_not_allowed");
    });

    it("帳戶沒有安裝 KeyringValidator", async () => {
      expect(await code(verifyCafecaSignIn(response(), opts(chain({ keyringInstalled: false }).readContract)))).toBe("sub_wallet_not_allowed");
    });

    it("有 ChannelManager 位址時，登記了主人的帳戶被拒絕", async () => {
      const o = { channelManager: CHANNEL_MANAGER } as const;
      expect(await code(verifyCafecaSignIn(response(), opts(chain({ parent: ACCOUNT }).readContract, o)))).toBe("sub_wallet_not_allowed");
      expect(await code(verifyCafecaSignIn(response(), opts(chain().readContract, o)))).toBe("ok");
    });
  });

  it("身分恢復中會標示 recoveryPending", async () => {
    const user = await verifyCafecaSignIn(response(), opts(chain({ pending: true }).readContract));
    expect(user.recoveryPending).toBe(true);
  });

  it("使用者沒有同意提供代稱時不查詢代稱", async () => {
    const res = response({ message: { ...message, claims: "" } });
    const user = await verifyCafecaSignIn(res, opts(chain().readContract));
    expect(user.handle).toBeNull();
  });
});

describe("tokens", () => {
  it("nonce 符合 CAFECA 規格的字元與長度", () => {
    expect(newNonce()).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  });

  it("API Key 只能由完整金鑰算出同一個雜湊", () => {
    const k = newApiKey();
    expect(k.key).toMatch(/^sk-aihub-[A-Za-z0-9_-]{43}$/);
    expect(k.key.startsWith(k.prefix)).toBe(true);
    expect(hashApiKey(k.key)).toBe(k.hash);
    expect(k.hash).toBe(sha256Hex(k.key));
    expect(hashApiKey("sk-aihub-short")).toBeNull();
    expect(hashApiKey("Bearer " + k.key)).toBeNull();
    const ik = newInternalKey();
    expect(ik.key).toMatch(/^sk-aihub-int-/);
    expect(ik.prefix).toBe(ik.key.slice(0, 21));
    expect(hashApiKey(ik.key)).toBe(ik.hash);
    expect(isInternalKey(ik.key)).toBe(true);
    expect(isInternalKey(k.key)).toBe(false);
    expect(hashApiKey(ik.key + "x")).toBeNull();
  });
});
