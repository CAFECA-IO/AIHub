import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { SignInError, checkSignInNonce, issueSignInNonce, signInMessage, verifySignIn } from "./siwe";

const KEY = Buffer.alloc(32, 7);
const CTX = { domain: "aihub.caloud.tw", uri: "https://aihub.caloud.tw", chainId: 28222 };
const agent = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const NOW = 1_900_000_000;

async function signed(o: { now?: number; ctx?: typeof CTX; address?: `0x${string}`; signer?: typeof agent; edit?: (m: string) => string } = {}) {
  const nonce = issueSignInNonce(KEY, o.now ?? NOW);
  let { message } = signInMessage(o.ctx ?? CTX, o.address ?? agent.address, nonce, o.now ?? NOW);
  if (o.edit) message = o.edit(message);
  return { message, nonce, signature: await (o.signer ?? agent).signMessage({ message }) };
}

async function rejects(p: Promise<unknown>, code: SignInError["code"]) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof SignInError && e.code === code);
}

describe("代理登入（SIWE）", () => {
  it("一般金鑰簽的訊息通過，帳號是小寫地址", async () => {
    const s = await signed();
    expect(s.message).toContain("aihub.caloud.tw wants you to sign in with your Ethereum account:");
    expect(s.message).toContain(`Chain ID: 28222`);
    const r = await verifySignIn(CTX, KEY, s.message, s.signature, NOW + 10);
    expect(r).toEqual({ account: agent.address.toLowerCase(), nonce: s.nonce, expiresAt: NOW + 300 });
  });

  it("別人的金鑰簽的、或訊息被改過時拒絕", async () => {
    const other = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
    await rejects(signed({ signer: other }).then((s) => verifySignIn(CTX, KEY, s.message, s.signature, NOW)), "invalid_signature");
    const s = await signed();
    await rejects(verifySignIn(CTX, KEY, s.message.replace("Sign in to AIHub", "Sign in to AIHUB"), s.signature, NOW), "invalid_signature");
    // Info: (20261219 - Luphia) 宣稱別的地址（例如某個 CAFECA 合約帳戶），簽章對不上
    const claim = await signed({ address: "0x64fdac51a74bec427e3024f8bd6cab20d3a37418" });
    await rejects(verifySignIn(CTX, KEY, claim.message, claim.signature, NOW), "invalid_signature");
  });

  it("網域、URI 或 Chain ID 不符時拒絕", async () => {
    let s = await signed({ ctx: { ...CTX, domain: "evil.example" } });
    await rejects(verifySignIn(CTX, KEY, s.message, s.signature, NOW), "wrong_domain");
    s = await signed({ ctx: { ...CTX, uri: "https://evil.example" } });
    await rejects(verifySignIn(CTX, KEY, s.message, s.signature, NOW), "wrong_domain");
    s = await signed({ ctx: { ...CTX, chainId: 1 } });
    await rejects(verifySignIn(CTX, KEY, s.message, s.signature, NOW), "wrong_chain");
  });

  it("nonce 過期、被竄改或不是這個伺服器發出的都拒絕", async () => {
    const s = await signed();
    await rejects(verifySignIn(CTX, KEY, s.message, s.signature, NOW + 301), "expired");
    await rejects(verifySignIn(CTX, Buffer.alloc(32, 8), s.message, s.signature, NOW), "invalid_nonce");
    expect(() => checkSignInNonce(KEY, s.nonce.replace(/^./, (c) => (c === "0" ? "1" : "0")), NOW)).toThrow(SignInError);
    expect(() => checkSignInNonce(KEY, "abc", NOW)).toThrow(SignInError);
    // Info: (20261219 - Luphia) 未來時間的 nonce
    expect(() => checkSignInNonce(KEY, issueSignInNonce(KEY, NOW + 3600), NOW)).toThrow(SignInError);
    expect(checkSignInNonce(KEY, s.nonce, NOW + 299)).toBe(NOW + 300);
  });

  it("簽章格式不對、訊息不是 SIWE 時拒絕", async () => {
    const s = await signed();
    await rejects(verifySignIn(CTX, KEY, s.message, "0x1234", NOW), "invalid_signature");
    await rejects(verifySignIn(CTX, KEY, "hello", s.signature, NOW), "invalid_message");
    await rejects(verifySignIn(CTX, KEY, "x".repeat(3000), s.signature, NOW), "invalid_message");
  });
});
