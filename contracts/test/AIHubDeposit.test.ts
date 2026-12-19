import { type Hex, encodeFunctionData, parseEther } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import { aihubDepositAbi } from "../out/AIHubDeposit";
import { Chain, Revert, artifacts } from "./chain";

const abi = aihubDepositAbi;
const ADMIN: Hex = "0x00000000000000000000000000000000000000a1";
const TREASURY: Hex = "0x00000000000000000000000000000000000000b1";
const SETTER: Hex = "0x00000000000000000000000000000000000000c1";
const PAYER: Hex = "0x00000000000000000000000000000000000000d1";
const OTHER: Hex = "0x00000000000000000000000000000000000000e1";
const USER: Hex = "0x64fdac51a74bec427e3024f8bd6cab20d3a37418";
const ZERO: Hex = "0x0000000000000000000000000000000000000000";

const USD = 1_000_000n;
/** Info: (20261219 - Luphia) 1 BOLT = 2.5 USD */
const RATE = 2_500_000n;
const MIN = 100n * USD;
const DAY = 86_400n;

let chain: Chain;
let dep: Hex;

const send = (from: Hex, fn: string, args: readonly unknown[] = [], value = 0n) => chain.send({ from, to: dep, abi, fn, args, value });
const read = <T>(fn: string, args: readonly unknown[] = []) => chain.read<T>(dep, abi, fn, args);
const setRate = (from: Hex, rate: bigint, validFor: bigint = 7n * DAY) => send(from, "setRate", [rate, chain.now + validFor]);

async function reverts(p: Promise<unknown>, errorName: string): Promise<Revert> {
  try {
    await p;
  } catch (e) {
    if (!(e instanceof Revert)) throw e;
    expect(e.errorName).toBe(errorName);
    return e;
  }
  throw new Error(`預期還原 ${errorName}，但呼叫成功了`);
}

beforeEach(async () => {
  chain = await Chain.create();
  for (const a of [ADMIN, SETTER, PAYER, OTHER]) await chain.fund(a, parseEther("1000000"));
  dep = await chain.deploy("AIHubDeposit", [ADMIN, TREASURY, SETTER, MIN], { from: OTHER });
  await setRate(ADMIN, RATE);
});

describe("部署", () => {
  it("記下管理者、金庫、牌價管理者與最低儲值；部署者沒有任何權限", async () => {
    expect((await read<Hex>("admin")).toLowerCase()).toBe(ADMIN);
    expect((await read<Hex>("treasury")).toLowerCase()).toBe(TREASURY);
    expect((await read<Hex>("rateSetter")).toLowerCase()).toBe(SETTER);
    expect(await read("minDepositUsdMicro")).toBe(MIN);
    expect(await read("seq")).toBe(0n);
    await reverts(send(OTHER, "setPaused", [true]), "NotAdmin");
  });

  it("管理者或金庫是零位址時部署失敗", async () => {
    await reverts(chain.deploy("AIHubDeposit", [ZERO, TREASURY, SETTER, MIN], { from: OTHER }), "ZeroAddress");
    await reverts(chain.deploy("AIHubDeposit", [ADMIN, ZERO, SETTER, MIN], { from: OTHER }), "ZeroAddress");
  });

  it("設定牌價之前入金失敗", async () => {
    const fresh = await chain.deploy("AIHubDeposit", [ADMIN, TREASURY, SETTER, MIN], { from: OTHER });
    await reverts(chain.send({ from: PAYER, to: fresh, abi, fn: "deposit", args: [USER, 0n], value: parseEther("40") }), "RateExpired");
  });
});

describe("入金", () => {
  it("依牌價折算、BOLT 全數轉給金庫、發出事件；合約不留餘額", async () => {
    const before = await chain.balance(PAYER);
    const r = await send(PAYER, "deposit", [USER, 100n * USD], parseEther("40"));
    expect(r.result).toBe(100n * USD);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]!.eventName).toBe("Deposited");
    const a = r.logs[0]!.args;
    expect((a.account as string).toLowerCase()).toBe(USER);
    expect((a.payer as string).toLowerCase()).toBe(PAYER);
    expect(a.amountWei).toBe(parseEther("40"));
    expect(a.usdMicro).toBe(100n * USD);
    expect(a.rate).toBe(RATE);
    expect(a.seq).toBe(1n);
    expect(await chain.balance(TREASURY)).toBe(parseEther("40"));
    expect(await chain.balance(dep)).toBe(0n);
    expect(await chain.balance(PAYER)).toBe(before - parseEther("40"));
  });

  it("序號逐筆遞增；任何人都能替任何帳號儲值", async () => {
    await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
    const r = await send(OTHER, "deposit", [USER, 0n], parseEther("80"));
    expect(r.logs[0]!.args.seq).toBe(2n);
    expect(r.logs[0]!.args.usdMicro).toBe(200n * USD);
    expect((r.logs[0]!.args.payer as string).toLowerCase()).toBe(OTHER);
    expect(await read("seq")).toBe(2n);
  });

  it("折算無條件捨去到 micro-USD", async () => {
    await setRate(ADMIN, 3_333_333n);
    // Info: (20261219 - Luphia) 30.000000000000000001 BOLT × 3.333333 = 99.99999 USD，不足最低儲值
    await reverts(send(PAYER, "deposit", [USER, 0n], parseEther("30") + 1n), "BelowMinimumDeposit");
    // Info: (20261219 - Luphia) 31 BOLT × 3.333333 = 103.333323 USD
    const r = await send(PAYER, "deposit", [USER, 0n], parseEther("31"));
    expect(r.logs[0]!.args.usdMicro).toBe(103_333_323n);
    // Info: (20261219 - Luphia) 1 wei 的差距被捨去
    expect(await read("quote", [parseEther("31") + 1n])).toBe(103_333_323n);
  });

  it("低於最低儲值時失敗，錯誤帶有折算金額與門檻；剛好達到門檻可以", async () => {
    const e = await reverts(send(PAYER, "deposit", [USER, 0n], parseEther("40") - 1n), "BelowMinimumDeposit");
    expect(e.args).toEqual([99_999_999n, MIN]);
    expect(await chain.balance(TREASURY)).toBe(0n);
    await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
  });

  it("沒有附 BOLT 時失敗", async () => {
    await reverts(send(PAYER, "deposit", [USER, 0n], 0n), "BelowMinimumDeposit");
  });

  it("折算金額低於 minUsdMicro 時失敗：牌價在送出後被調低，付款者不會少拿額度", async () => {
    // Info: (20261219 - Luphia) 付款者以 2.5 的牌價報價 50 BOLT = 125 USD，上鏈前牌價被調為 2.2
    await setRate(ADMIN, 2_200_000n);
    const e = await reverts(send(PAYER, "deposit", [USER, 125n * USD], parseEther("50")), "BelowQuote");
    expect(e.args).toEqual([110n * USD, 125n * USD]);
    // Info: (20261219 - Luphia) 牌價調高時照新牌價入帳
    await setRate(ADMIN, 3_000_000n);
    const r = await send(PAYER, "deposit", [USER, 125n * USD], parseEther("50"));
    expect(r.logs[0]!.args.usdMicro).toBe(150n * USD);
  });

  it("帳號是零位址時失敗", async () => {
    await reverts(send(PAYER, "deposit", [ZERO, 0n], parseEther("40")), "ZeroAddress");
  });

  it("不帶資料的直接轉帳被拒絕，BOLT 留在付款者手上", async () => {
    const before = await chain.balance(PAYER);
    await expect(chain.transfer(PAYER, dep, parseEther("40"))).rejects.toBeInstanceOf(Revert);
    expect(await chain.balance(PAYER)).toBe(before);
    expect(await chain.balance(dep)).toBe(0n);
  });

  it("呼叫不存在的函式被拒絕", async () => {
    await expect(chain.send({ from: PAYER, to: dep, abi: artifacts.Account!.abi, fn: "execute", args: [USER, 0n, "0x"], value: parseEther("40") })).rejects.toBeInstanceOf(Revert);
  });

  it("很大的金額不會溢位", async () => {
    await chain.fund(PAYER, parseEther("1000000000000"));
    const r = await send(PAYER, "deposit", [USER, 0n], parseEther("1000000000000"));
    expect(r.logs[0]!.args.usdMicro).toBe(2_500_000_000_000n * USD);
  });

  it("depositable 反映暫停、牌價過期與最低儲值", async () => {
    expect(await read("depositable", [parseEther("40")])).toBe(true);
    expect(await read("depositable", [parseEther("39")])).toBe(false);
    await send(ADMIN, "setPaused", [true]);
    expect(await read("depositable", [parseEther("40")])).toBe(false);
    await send(ADMIN, "setPaused", [false]);
    chain.warp(7n * DAY + 1n);
    expect(await read("depositable", [parseEther("40")])).toBe(false);
  });
});

describe("金庫是合約", () => {
  it("金庫拒收時整筆入金還原，BOLT 留在付款者手上", async () => {
    const rejecting = await chain.deploy("RejectingTreasury", [], { from: OTHER });
    const d = await chain.deploy("AIHubDeposit", [ADMIN, rejecting, SETTER, MIN], { from: OTHER });
    await chain.send({ from: ADMIN, to: d, abi, fn: "setRate", args: [RATE, chain.now + DAY] });
    const before = await chain.balance(PAYER);
    await reverts(chain.send({ from: PAYER, to: d, abi, fn: "deposit", args: [USER, 0n], value: parseEther("40") }), "TreasuryRejected");
    expect(await chain.balance(PAYER)).toBe(before);
    expect(await chain.read(d, abi, "seq")).toBe(0n);
  });

  it("收款時會寫入儲存空間的合約金庫也收得到（不限制 gas）", async () => {
    const t = await chain.deploy("RecordingTreasury", [], { from: OTHER });
    const d = await chain.deploy("AIHubDeposit", [ADMIN, t, SETTER, MIN], { from: OTHER });
    await chain.send({ from: ADMIN, to: d, abi, fn: "setRate", args: [RATE, chain.now + DAY] });
    await chain.send({ from: PAYER, to: d, abi, fn: "deposit", args: [USER, 0n], value: parseEther("40") });
    await chain.send({ from: PAYER, to: d, abi, fn: "deposit", args: [USER, 0n], value: parseEther("60") });
    const tabi = artifacts.RecordingTreasury!.abi;
    expect(await chain.read(t, tabi, "received")).toBe(parseEther("100"));
    expect(await chain.read(t, tabi, "count")).toBe(2n);
    expect(await chain.balance(t)).toBe(parseEther("100"));
  });

  it("付款者可以是合約（例如合約帳戶）", async () => {
    const acct = await chain.deploy("Account", [], { from: OTHER });
    await chain.fund(acct, parseEther("100"));
    const data = encodeFunctionData({ abi, functionName: "deposit", args: [USER, 0n] });
    const r = await chain.send({ from: OTHER, to: acct, abi: artifacts.Account!.abi, fn: "execute", args: [dep, parseEther("40"), data] });
    const log = r.logs.find((l) => l.eventName === "Deposited")!;
    expect((log.args.payer as string).toLowerCase()).toBe(acct.toLowerCase());
    expect(await chain.balance(TREASURY)).toBe(parseEther("40"));
  });

  it("被強制送進合約的 BOLT 可以轉給金庫，但不會入帳", async () => {
    await chain.deploy("ForceSend", [dep], { from: OTHER, value: parseEther("3") });
    expect(await chain.balance(dep)).toBe(parseEther("3"));
    const r = await send(OTHER, "forwardStray");
    expect(r.logs.map((l) => l.eventName)).toEqual(["StrayForwarded"]);
    expect(await chain.balance(dep)).toBe(0n);
    expect(await chain.balance(TREASURY)).toBe(parseEther("3"));
    expect(await read("seq")).toBe(0n);
  });
});

describe("牌價", () => {
  it("過期後入金失敗，更新後恢復", async () => {
    chain.warp(7n * DAY);
    await send(PAYER, "deposit", [USER, 0n], parseEther("40")); // Info: (20261219 - Luphia) 到期的那一秒仍有效
    chain.warp(1);
    await reverts(send(PAYER, "deposit", [USER, 0n], parseEther("40")), "RateExpired");
    await setRate(SETTER, RATE);
    await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
  });

  it("有效期限必須在未來，最長 7 天", async () => {
    await reverts(send(ADMIN, "setRate", [RATE, chain.now]), "BadValidUntil");
    await reverts(send(ADMIN, "setRate", [RATE, chain.now + 7n * DAY + 1n]), "BadValidUntil");
    await send(ADMIN, "setRate", [RATE, chain.now + 7n * DAY]);
    await send(ADMIN, "setRate", [RATE, chain.now + 1n]);
    expect(await read("rateValidUntil")).toBe(chain.now + 1n);
  });

  it("牌價不可為零，也不可超過上限", async () => {
    await reverts(setRate(ADMIN, 0n), "BadRate");
    await reverts(setRate(ADMIN, 2n ** 128n), "BadRate");
    await setRate(ADMIN, 2n ** 128n - 1n);
  });

  it("管理者與牌價管理者以外的人不能設定牌價", async () => {
    await reverts(setRate(OTHER, RATE), "NotRateAuthority");
    await reverts(setRate(TREASURY, RATE), "NotRateAuthority");
  });

  it("牌價管理者單次最多調整 ±20%", async () => {
    chain.warp(DAY);
    await reverts(setRate(SETTER, 3_000_001n), "RateChangeTooLarge");
    await reverts(setRate(SETTER, 1_999_999n), "RateChangeTooLarge");
    const r = await setRate(SETTER, 3_000_000n);
    expect(r.logs[0]!.eventName).toBe("RateSet");
    expect(r.logs[0]!.args.usdMicroPerBolt).toBe(3_000_000n);
    expect(await read("usdMicroPerBolt")).toBe(3_000_000n);
    chain.warp(DAY);
    await setRate(SETTER, 2_400_000n);
  });

  it("牌價管理者兩次改動至少相隔一天，不能連續調整來繞過幅度上限", async () => {
    // Info: (20261219 - Luphia) 部署時管理者剛設定過牌價
    await reverts(setRate(SETTER, 2_600_000n), "RateChangeTooSoon");
    chain.warp(DAY - 1n);
    await reverts(setRate(SETTER, 2_600_000n), "RateChangeTooSoon");
    chain.warp(1);
    await setRate(SETTER, 3_000_000n);
    await reverts(setRate(SETTER, 3_600_000n), "RateChangeTooSoon");
    chain.warp(DAY);
    await setRate(SETTER, 3_600_000n);
  });

  it("牌價不變、只延長有效期限不受間隔限制，也不重設間隔的起算時間", async () => {
    const changedAt = await read<bigint>("rateChangedAt");
    chain.warp(3600);
    await setRate(SETTER, RATE);
    await setRate(SETTER, RATE, DAY);
    expect(await read("rateValidUntil")).toBe(chain.now + DAY);
    expect(await read("rateChangedAt")).toBe(changedAt);
  });

  it("管理者不受幅度與間隔限制", async () => {
    await setRate(ADMIN, 10_000_000n);
    await setRate(ADMIN, 100_000n);
    expect(await read("usdMicroPerBolt")).toBe(100_000n);
  });

  it("尚未設定牌價時，牌價管理者不能設定第一個牌價", async () => {
    const fresh = await chain.deploy("AIHubDeposit", [ADMIN, TREASURY, SETTER, MIN], { from: OTHER });
    await reverts(chain.send({ from: SETTER, to: fresh, abi, fn: "setRate", args: [RATE, chain.now + DAY] }), "RateNotSet");
  });

  it("管理者可以撤換牌價管理者；沒有牌價管理者時零位址也不能設定", async () => {
    await send(ADMIN, "setRateSetter", [OTHER]);
    await reverts(setRate(SETTER, RATE), "NotRateAuthority");
    await setRate(OTHER, RATE);
    await send(ADMIN, "setRateSetter", [ZERO]);
    await reverts(setRate(OTHER, RATE), "NotRateAuthority");
    await reverts(setRate(ZERO, RATE), "NotRateAuthority");
    await reverts(send(SETTER, "setRateSetter", [SETTER]), "NotAdmin");
  });
});

describe("管理", () => {
  it("暫停時入金失敗，恢復後可以；只有管理者能暫停", async () => {
    await reverts(send(SETTER, "setPaused", [true]), "NotAdmin");
    const r = await send(ADMIN, "setPaused", [true]);
    expect(r.logs[0]!.args.paused).toBe(true);
    await reverts(send(PAYER, "deposit", [USER, 0n], parseEther("40")), "DepositsPaused");
    await send(ADMIN, "setPaused", [false]);
    await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
  });

  it("調整最低儲值", async () => {
    await reverts(send(OTHER, "setMinDepositUsdMicro", [0n]), "NotAdmin");
    await send(ADMIN, "setMinDepositUsdMicro", [10n * USD]);
    await send(PAYER, "deposit", [USER, 0n], parseEther("4"));
    await reverts(send(PAYER, "deposit", [USER, 0n], parseEther("3.9")), "BelowMinimumDeposit");
  });

  it("變更金庫要等 48 小時；生效前入金仍進舊金庫", async () => {
    await reverts(send(OTHER, "proposeTreasury", [OTHER]), "NotAdmin");
    await reverts(send(ADMIN, "proposeTreasury", [ZERO]), "ZeroAddress");
    await reverts(send(ADMIN, "applyTreasury"), "NoPendingTreasury");

    const r = await send(ADMIN, "proposeTreasury", [OTHER]);
    expect(r.logs[0]!.eventName).toBe("TreasuryProposed");
    expect(r.logs[0]!.args.effectiveAt).toBe(chain.now + 2n * DAY);

    chain.warp(2n * DAY - 1n);
    const e = await reverts(send(ADMIN, "applyTreasury"), "TreasuryNotReady");
    expect(e.args).toEqual([chain.now + 1n]);
    await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
    expect(await chain.balance(TREASURY)).toBe(parseEther("40"));

    chain.warp(1);
    await reverts(send(OTHER, "applyTreasury"), "NotAdmin");
    await send(ADMIN, "applyTreasury");
    expect((await read<Hex>("treasury")).toLowerCase()).toBe(OTHER);
    expect(await read("pendingTreasury")).toBe(ZERO);
    expect(await read("pendingTreasuryAt")).toBe(0n);

    const before = await chain.balance(OTHER);
    await setRate(ADMIN, RATE);
    await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
    expect(await chain.balance(OTHER)).toBe(before + parseEther("40"));
    expect(await chain.balance(TREASURY)).toBe(parseEther("40"));
  });

  it("重新提案會重新計時；提案可以取消", async () => {
    await send(ADMIN, "proposeTreasury", [OTHER]);
    chain.warp(2n * DAY - 10n);
    await send(ADMIN, "proposeTreasury", [SETTER]);
    chain.warp(10);
    await reverts(send(ADMIN, "applyTreasury"), "TreasuryNotReady");

    await reverts(send(OTHER, "cancelTreasury"), "NotAdmin");
    await send(ADMIN, "cancelTreasury");
    chain.warp(3n * DAY);
    await reverts(send(ADMIN, "applyTreasury"), "NoPendingTreasury");
    await reverts(send(ADMIN, "cancelTreasury"), "NoPendingTreasury");
    expect((await read<Hex>("treasury")).toLowerCase()).toBe(TREASURY);
  });

  it("管理權兩段式移交：被提名者接受後才生效", async () => {
    await reverts(send(OTHER, "proposeAdmin", [OTHER]), "NotAdmin");
    await send(ADMIN, "proposeAdmin", [OTHER]);
    expect((await read<Hex>("admin")).toLowerCase()).toBe(ADMIN);
    await reverts(send(SETTER, "acceptAdmin"), "NotPendingAdmin");
    await send(ADMIN, "setPaused", [true]); // Info: (20261219 - Luphia) 接受之前原管理者仍有權限

    await send(OTHER, "acceptAdmin");
    expect((await read<Hex>("admin")).toLowerCase()).toBe(OTHER);
    expect(await read("pendingAdmin")).toBe(ZERO);
    await reverts(send(ADMIN, "setPaused", [false]), "NotAdmin");
    await send(OTHER, "setPaused", [false]);
    await reverts(send(OTHER, "acceptAdmin"), "NotPendingAdmin");
  });

  it("提名零位址即取消；沒有提名時零位址不能接受", async () => {
    await reverts(send(ZERO, "acceptAdmin"), "NotPendingAdmin");
    await send(ADMIN, "proposeAdmin", [OTHER]);
    await send(ADMIN, "proposeAdmin", [ZERO]);
    await reverts(send(OTHER, "acceptAdmin"), "NotPendingAdmin");
  });

  it("管理者可以是合約帳戶：接受移交並執行管理呼叫", async () => {
    const acct = await chain.deploy("Account", [], { from: OTHER });
    const aabi = artifacts.Account!.abi;
    const viaAccount = (fn: string, args: readonly unknown[] = []) =>
      chain.send({ from: OTHER, to: acct, abi: aabi, fn: "execute", args: [dep, 0n, encodeFunctionData({ abi, functionName: fn as never, args: args as never })] });

    await send(ADMIN, "proposeAdmin", [acct]);
    await viaAccount("acceptAdmin");
    expect((await read<Hex>("admin")).toLowerCase()).toBe(acct.toLowerCase());
    await viaAccount("setPaused", [true]);
    expect(await read("paused")).toBe(true);
    await viaAccount("setRate", [5_000_000n, chain.now + DAY]);
    expect(await read("usdMicroPerBolt")).toBe(5_000_000n);
  });
});

describe("gas", () => {
  it("入金的執行 gas 在合理範圍內", async () => {
    const first = await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
    const second = await send(PAYER, "deposit", [USER, 0n], parseEther("40"));
    // Info: (20261219 - Luphia) 不含交易的基本費用 21,000；第一筆要把 seq 從 0 寫成非 0、金庫帳戶也要新建
    expect(first.gasUsed).toBeLessThan(90_000n);
    expect(second.gasUsed).toBeLessThan(40_000n);
  });
});
