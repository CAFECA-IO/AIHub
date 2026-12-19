import { describe, expect, it } from "vitest";
import { decryptSecret, deriveDataKey, deriveSystemKey, encryptSecret, openBytes, parseSecretKey, sealBytes, SecretKeyError } from "./secret";
import { hashApiKey, isInternalKey } from "./tokens";

const key = parseSecretKey("00".repeat(31) + "01");

describe("secret", () => {
  it("加密後可解回，且每次密文不同", () => {
    const a = encryptSecret("sk-upstream-abc", key, "openai");
    const b = encryptSecret("sk-upstream-abc", key, "openai");
    expect(a).not.toBe(b);
    expect(a).not.toContain("sk-upstream");
    expect(decryptSecret(a, key, "openai")).toBe("sk-upstream-abc");
  });
  it("context 不符、主金鑰不同或密文被改都解不開", () => {
    const sealed = encryptSecret("secret", key, "openai");
    expect(() => decryptSecret(sealed, key, "xai")).toThrow();
    expect(() => decryptSecret(sealed, parseSecretKey("11".repeat(32)), "openai")).toThrow();
    const parts = sealed.split(".");
    parts[2] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."), key, "openai")).toThrow();
  });
  it("主金鑰格式", () => {
    expect(parseSecretKey(Buffer.alloc(32, 7).toString("base64")).length).toBe(32);
    expect(() => parseSecretKey(undefined)).toThrow(SecretKeyError);
    expect(() => parseSecretKey("abc")).toThrow(SecretKeyError);
    expect(() => parseSecretKey("x".repeat(31))).toThrow(SecretKeyError);
    // Info: (20261219 - Luphia) base64url 的 32 位元組
    expect(parseSecretKey(Buffer.alloc(32, 9).toString("base64url"))).toEqual(Buffer.alloc(32, 9));
  });
  it("其他夠長的字串以 HKDF 導出固定的 32 位元組", () => {
    const gen = "caloud-generated-secret-0123456789abcdefXYZ!@#";
    const a = parseSecretKey(gen);
    expect(a.length).toBe(32);
    expect(parseSecretKey(` ${gen}\n`)).toEqual(a);
    expect(parseSecretKey(gen + "x")).not.toEqual(a);
    expect(decryptSecret(encryptSecret("k", a, "xai"), parseSecretKey(gen), "xai")).toBe("k");
  });
  it("系統金鑰：同一主金鑰與用途得到同一把，格式是有效的內部金鑰", () => {
    const a = deriveSystemKey(key, "finance-estimate");
    expect(deriveSystemKey(key, "finance-estimate")).toBe(a);
    expect(deriveSystemKey(key, "other")).not.toBe(a);
    expect(deriveSystemKey(parseSecretKey("22".repeat(32)), "finance-estimate")).not.toBe(a);
    expect(isInternalKey(a)).toBe(true);
    expect(hashApiKey(a)).not.toBeNull();
  });
  it("資料金鑰與位元組加密", () => {
    const k1 = deriveDataKey(key, "knowledge");
    expect(k1.length).toBe(32);
    expect(deriveDataKey(key, "knowledge")).toEqual(k1);
    expect(deriveDataKey(key, "other")).not.toEqual(k1);
    expect(k1).not.toEqual(key);
    const data = Buffer.from("你好，知識經驗");
    const sealed = sealBytes(data, k1, "item-1");
    expect(openBytes(sealed, k1, "item-1")).toEqual(data);
    expect(() => openBytes(sealed, k1, "item-2")).toThrow();
    expect(() => openBytes(sealed, deriveDataKey(key, "other"), "item-1")).toThrow();
  });
});

describe("BorgChain 系統金鑰", async () => {
  const { borgchainOperatorKey, signInNonceKey } = await import("./borgchain");
  const master = "x".repeat(40);
  it("由主金鑰決定性導出，不同主金鑰導出不同金鑰", () => {
    const a = borgchainOperatorKey(master);
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(borgchainOperatorKey(master)).toBe(a);
    expect(borgchainOperatorKey("y".repeat(40))).not.toBe(a);
  });
  it("與其他用途的金鑰不同", () => {
    expect(signInNonceKey(master).toString("hex")).not.toBe(borgchainOperatorKey(master).slice(2));
  });
  it("主金鑰不可用時丟出錯誤", () => {
    expect(() => borgchainOperatorKey(undefined)).toThrow();
    expect(() => borgchainOperatorKey("short")).toThrow();
  });
});
