import { describe, expect, it } from "vitest";
import {
  ASSOCIATED_TOKEN_PROGRAM,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  addressBytes,
  assertAddress,
  base58Decode,
  base58Encode,
  buildTransaction,
  compactU16,
  compileMessage,
  createAccount,
  createTokenAccountIdempotent,
  deposit,
  findProgramAddress,
  findTokenAccount,
  generateKeypair,
  isOnCurve,
  parseKeypair,
  readonly,
  signer,
  tokenAmount,
  verifySignature,
  writable,
} from "./index";
import vectors from "./pda-vectors.json" with { type: "json" };

const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));

// 以下位址與資料取自實際在 Solana validator 上執行的結果（本專案的端到端測試）
const PROGRAM = "5ZespQccYY2WqxRkdC53YW4JL8KXVomeS9yGGFWjeMAw";
const ALICE = "0x64fdac51a74bec427e3024f8bd6cab20d3a37418";
const USDT = "7j6WePWQ2TprgmjvB8PHdB7s1o7SSaE1e6KpL2nZboAs";
const USDC = "2pbNmSmy2X6n3jTrZmTKwbCHnwMWSwiQ2Yg1y2ThocFv";
const TREASURY = "8rr2THSeoq3Lp44ZGHJzp5KDLiJWggHs4aEUZs3VN3pq";

describe("base58", () => {
  it("編碼與解碼互為反函數，前導零以 1 表示", () => {
    expect(base58Encode(new Uint8Array(32))).toBe(SYSTEM_PROGRAM);
    expect(base58Decode(SYSTEM_PROGRAM)).toEqual(new Uint8Array(32));
    expect(base58Encode(hex("0000ff"))).toBe("115Q");
    expect(base58Encode(base58Decode(TOKEN_PROGRAM))).toBe(TOKEN_PROGRAM);
    expect(base58Encode(new Uint8Array())).toBe("");
  });

  it("拒絕字母表以外的字元", () => {
    for (const bad of ["0OIl", "abc!", "héllo"]) expect(() => base58Decode(bad)).toThrow(RangeError);
  });

  it("位址必須剛好 32 bytes", () => {
    expect(addressBytes(TOKEN_PROGRAM)).toHaveLength(32);
    expect(() => assertAddress("notanaddress")).toThrow(RangeError);
    expect(() => assertAddress(`${TOKEN_PROGRAM}1`)).toThrow(RangeError);
    expect(() => assertAddress(ALICE)).toThrow(RangeError);
  });
});

describe("程式衍生位址", () => {
  it("公鑰在曲線上；已知的 PDA 不在曲線上", () => {
    for (let i = 0; i < 20; i++) expect(isOnCurve(generateKeypair().publicKey)).toBe(true);
    expect(isOnCurve(addressBytes(TREASURY))).toBe(true);
    for (const v of vectors) expect(isOnCurve(addressBytes(v.address))).toBe(false);
  });

  it(`與參考實作算出的 ${vectors.length} 組結果相同（含需要往下找多次 bump 的情況）`, () => {
    expect(Math.min(...vectors.map((v) => v.bump))).toBeLessThan(250);
    for (const v of vectors) expect(findProgramAddress(v.seeds.map(hex), v.program)).toEqual({ address: v.address, bump: v.bump });
  });

  it("入金程式的位址與鏈上實際使用的相同", () => {
    const id = deposit.accountIdBytes(ALICE);
    expect(deposit.findConfigAddress(PROGRAM)).toBe("6ZFeMCDERQTmRwwgNCF293LXpXFXerGyyQTkCRgBRQmG");
    expect(deposit.findVaultAddress(PROGRAM, id)).toBe("F59MBUqfgKMkc1u2zL8CA8YRV9b4BXwo7iajjMg22ASW");
    expect(deposit.findVaultTokenAccount(PROGRAM, id, USDC)).toBe("HqadnMRQcgro6DPzm6WxTyvLCfo7MANRezzatDC9V1Y7");
    expect(deposit.findVaultTokenAccount(PROGRAM, id, USDT)).toBe("iqkJ7HfY3LYFsBLK6FLDhdJHNbvfeNWqV3uQZzzr4EZ");
  });

  it("帳號的大小寫不影響金庫位址；格式錯誤的帳號被拒絕", () => {
    expect(deposit.findVaultAddress(PROGRAM, deposit.accountIdBytes(ALICE.toUpperCase().replace("0X", "0x")))).toBe("F59MBUqfgKMkc1u2zL8CA8YRV9b4BXwo7iajjMg22ASW");
    for (const bad of ["64fdac51a74bec427e3024f8bd6cab20d3a37418", "0x64fd", `${ALICE}00`, "0xzzfdac51a74bec427e3024f8bd6cab20d3a37418"]) expect(() => deposit.accountIdBytes(bad)).toThrow(RangeError);
    expect(() => deposit.findVaultAddress(PROGRAM, new Uint8Array(19))).toThrow(RangeError);
  });
});

describe("金鑰", () => {
  it("可由 JSON 陣列或 base58 讀回，簽章可驗證", () => {
    const kp = generateKeypair();
    const secret = kp.secretKey();
    expect(secret).toHaveLength(64);
    const msg = Uint8Array.from([1, 2, 3]);
    for (const text of [JSON.stringify([...secret]), base58Encode(secret)]) {
      const again = parseKeypair(text);
      expect(again.address).toBe(kp.address);
      expect(verifySignature(kp.publicKey, msg, again.sign(msg))).toBe(true);
    }
    expect(verifySignature(kp.publicKey, Uint8Array.from([9]), kp.sign(msg))).toBe(false);
  });

  it("拒絕長度不對或前後兩半不相符的金鑰", () => {
    const a = generateKeypair().secretKey();
    const b = generateKeypair().secretKey();
    expect(() => parseKeypair("[1,2,3]")).toThrow(/64/);
    expect(() => parseKeypair(JSON.stringify([...a.subarray(0, 32), ...b.subarray(32)]))).toThrow(/corrupt/);
    expect(() => parseKeypair("not a key!")).toThrow();
  });
});

describe("交易", () => {
  it("compact-u16 編碼", () => {
    expect([...compactU16(0)]).toEqual([0]);
    expect([...compactU16(127)]).toEqual([127]);
    expect([...compactU16(128)]).toEqual([0x80, 0x01]);
    expect([...compactU16(16384)]).toEqual([0x80, 0x80, 0x01]);
    expect(() => compactU16(70000)).toThrow(RangeError);
  });

  it("帳戶依權限排序，付費者第一；同一帳戶的權限取聯集", () => {
    const [payer, other, w, r] = [generateKeypair(), generateKeypair(), generateKeypair().address, generateKeypair().address];
    const program = generateKeypair().address;
    const { message, signers } = compileMessage(
      payer.address,
      [
        { program, accounts: [readonly(r), writable(w), signer(other.address), readonly(payer.address)], data: Uint8Array.of(7, 8) },
        { program, accounts: [writable(r)], data: new Uint8Array() }, // r 在這裡變成可寫
      ],
      SYSTEM_PROGRAM,
    );
    expect(signers).toEqual([payer.address, other.address]);
    // 標頭：2 個簽署者、其中 1 個唯讀、1 個唯讀的非簽署者（程式本身）
    expect([...message.subarray(0, 3)]).toEqual([2, 1, 1]);
    expect(message[3]).toBe(5);
    const keys = Array.from({ length: 5 }, (_, i) => base58Encode(message.subarray(4 + i * 32, 36 + i * 32)));
    expect(keys.slice(0, 2)).toEqual([payer.address, other.address]);
    expect(new Set(keys.slice(2, 4))).toEqual(new Set([w, r]));
    expect(keys[4]).toBe(program);
  });

  it("簽章涵蓋整個訊息；缺少必要的簽署者時拒絕", () => {
    const payer = generateKeypair();
    const mint = generateKeypair();
    const ix = createAccount({ payer: payer.address, newAccount: mint.address, lamports: 1_461_600n, space: 82, owner: TOKEN_PROGRAM });
    expect(() => buildTransaction({ feePayer: payer, instructions: [ix], recentBlockhash: SYSTEM_PROGRAM })).toThrow(/missing signer/);

    const tx = buildTransaction({ feePayer: payer, instructions: [ix], recentBlockhash: SYSTEM_PROGRAM, signers: [mint] });
    expect(tx.wire[0]).toBe(2);
    const message = tx.wire.subarray(1 + 64 * 2);
    expect(verifySignature(payer.publicKey, message, tx.wire.subarray(1, 65))).toBe(true);
    expect(verifySignature(mint.publicKey, message, tx.wire.subarray(65, 129))).toBe(true);
    expect(tx.signature).toBe(base58Encode(tx.wire.subarray(1, 65)));
  });
});

describe("指令", () => {
  it("建立關聯代幣帳戶：帳戶順序與資料符合 ATA 程式的規格", () => {
    const payer = generateKeypair().address;
    const ix = createTokenAccountIdempotent({ payer, owner: TREASURY, mint: USDC });
    expect(ix.program).toBe(ASSOCIATED_TOKEN_PROGRAM);
    expect(ix.accounts.map((a) => a.address)).toEqual([payer, findTokenAccount(TREASURY, USDC), TREASURY, USDC, SYSTEM_PROGRAM, TOKEN_PROGRAM]);
    expect(ix.accounts.map((a) => [a.signer, a.writable])).toEqual([[true, true], [false, true], [false, false], [false, false], [false, false], [false, false]]);
    expect([...ix.data]).toEqual([1]);
  });

  it("sweep：帳戶順序對應程式的 Sweep 結構，資料是識別碼加 20 bytes 帳號", () => {
    const id = deposit.accountIdBytes(ALICE);
    const ix = deposit.sweep({ program: PROGRAM, accountId: id, mint: USDC, treasury: TREASURY });
    expect(ix.accounts.map((a) => a.address)).toEqual([
      "6ZFeMCDERQTmRwwgNCF293LXpXFXerGyyQTkCRgBRQmG",
      "F59MBUqfgKMkc1u2zL8CA8YRV9b4BXwo7iajjMg22ASW",
      USDC,
      "HqadnMRQcgro6DPzm6WxTyvLCfo7MANRezzatDC9V1Y7",
      findTokenAccount(TREASURY, USDC),
      TOKEN_PROGRAM,
      findProgramAddress([new TextEncoder().encode("__event_authority")], PROGRAM).address,
      PROGRAM,
    ]);
    expect(ix.accounts.filter((a) => a.signer)).toEqual([]);
    expect(ix.accounts.map((a) => a.writable)).toEqual([false, false, false, true, true, false, false, false]);
    expect(ix.data).toHaveLength(28);
    expect([...ix.data.subarray(8)]).toEqual([...id]);
  });
});

describe("帳戶與事件解碼", () => {
  it("解出鏈上的設定帳戶", () => {
    const data = Uint8Array.from(
      Buffer.from(
        "mwyq4B76zIJpfj7HlOvX2drF0qXvUI8E8ywXiNA1XmJkL0iwsxRrDwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAdMazcHqQKEy5vELIsDWPdKeUijeFHXmkmDdKW5Uu9OYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY+6/OdBR5Bwrg7Fn4XwMjLKxZTclkIUUCtcPfJh6c+QbDNprwX1u+fF5wHZ/rtg1zKHIj0P/Ahne82EaafFbfQDh9QUAAAAAAP4=",
        "base64",
      ),
    );
    expect(deposit.decodeConfig(data)).toEqual({
      admin: "86oTh5NX8FyxXgTo5HccZARqokJog2LUjyoZ5p7MyUyL",
      pendingAdmin: SYSTEM_PROGRAM,
      treasury: TREASURY,
      pendingTreasury: SYSTEM_PROGRAM,
      treasuryChangeAt: 0n,
      usdtMint: USDT,
      usdcMint: USDC,
      minSweepAmount: 100_000_000n,
      paused: false,
      bump: 254,
    });
    expect(() => deposit.decodeConfig(data.subarray(8))).toThrow();
    expect(() => deposit.decodeConfig(new Uint8Array(data.length))).toThrow();
  });

  it("解出鏈上的 Deposited 事件；其他資料回傳 null", () => {
    const data = base58Decode("P3n4dygFcsRKPacJWWoXP3jvgfGhKwcaXEmxbjukgsWEKeS3HgDhFwYYpsyBWnzgNBeqwXYBPxAp5EdAQxv5yXFMztLBPVLS4tnP7n9m");
    expect(deposit.decodeDepositedEvent(data)).toEqual({ account: ALICE, mint: USDC, amount: 110_000_000n });
    // 同一筆交易裡 SPL Token 的轉帳指令不是事件
    expect(deposit.decodeDepositedEvent(base58Decode("hjnq1ABpig2Sq"))).toBeNull();
    const tampered = Uint8Array.from(data);
    tampered[0] = tampered[0]! ^ 1;
    expect(deposit.decodeDepositedEvent(tampered)).toBeNull();
    expect(data).toHaveLength(76);
    expect(deposit.decodeDepositedEvent(data.subarray(0, 75))).toBeNull();
    expect(deposit.decodeDepositedEvent(Uint8Array.from([...data, 0]))).toBeNull();
  });

  it("讀出代幣帳戶的餘額", () => {
    const data = new Uint8Array(165);
    new DataView(data.buffer).setBigUint64(64, 123_456_789n, true);
    expect(tokenAmount(data)).toBe(123_456_789n);
    expect(() => tokenAmount(new Uint8Array(10))).toThrow(RangeError);
  });
});
