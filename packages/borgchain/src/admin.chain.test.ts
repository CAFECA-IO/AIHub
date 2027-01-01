/**
 * Info: (20261219 - Luphia) 系統金鑰部署與管理合約的整合測試：需要一個本機的 EVM 節點（Prague），以 BORGCHAIN_TEST_RPC 指定，例如
 *   npx hardhat node（chainId 28222，hardfork prague）→ BORGCHAIN_TEST_RPC=http://127.0.0.1:8545 pnpm test
 * 沒有設定時略過。節點的第一個帳戶要有足夠的原生幣，用來撥給測試用的系統金鑰。
 */
import { aihubDepositAbi } from "@aihub/contracts";
import { type Address, createPublicClient, createWalletClient, http, parseEther } from "viem";
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { beforeAll, describe, expect, it } from "vitest";
import { AdminActionError, DepositContractAdmin, RATE_VALIDITY_SECONDS, RpcDepositSource, borgchain, depositBlocker, encodeDeposit } from "./index";

const RPC = process.env.BORGCHAIN_TEST_RPC;
const cfg = { rpcUrl: RPC ?? "", chainId: 28222 };
const chain = borgchain(cfg);
// Info: (20261219 - Luphia) Hardhat 預設助記詞的第一個帳戶
const funder = mnemonicToAccount("test test test test test test test test test test test junk");

describe.skipIf(!RPC)("DepositContractAdmin（本機節點）", () => {
  let pub: ReturnType<typeof createPublicClient>;
  let fundWallet: ReturnType<typeof createWalletClient>;
  let admin: DepositContractAdmin;
  let contract: Address;

  const fund = async (to: Address, bolt: string) => pub.waitForTransactionReceipt({ hash: await fundWallet.sendTransaction({ account: funder, chain, to, value: parseEther(bolt) }) });
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e instanceof AdminActionError ? e.code : String(e);
    }
    return "ok";
  };

  beforeAll(async () => {
    pub = createPublicClient({ chain, transport: http(RPC) });
    fundWallet = createWalletClient({ account: funder, chain, transport: http(RPC) });
    admin = new DepositContractAdmin(generatePrivateKey(), cfg);
    await fund(admin.operator, "10");
  });

  it("部署：系統金鑰是管理者、金庫與牌價管理者，牌價 0.1 USD、有效 7 天", async () => {
    const r = await admin.deploy();
    contract = r.address;
    expect(r.rateError).toBeNull();
    const s = await admin.state(contract);
    expect([s.admin, s.treasury, s.rateSetter]).toEqual([admin.operator, admin.operator, admin.operator]);
    expect(s.usdMicroPerBolt).toBe(100_000n);
    expect(s.minDepositUsdMicro).toBe(100_000_000n);
    expect(s.rateValidUntil).toBeGreaterThan(s.chainTime + 7 * 86400 - 60);
    expect(r.deploy.blockNumber).toBeGreaterThan(0n);
  });

  it("入金進到系統金鑰；後臺調牌價受 ±20% 限制；暫停與恢復", async () => {
    const payer = privateKeyToAccount(generatePrivateKey());
    await fund(payer.address, "1001");
    const before = await admin.balance();
    const w = createWalletClient({ account: payer, chain, transport: http(RPC) });
    await pub.waitForTransactionReceipt({ hash: await w.sendTransaction({ to: contract, value: parseEther("1000"), data: encodeDeposit(payer.address, 0n) }) });
    expect(await admin.balance()).toBe(before + parseEther("1000"));

    expect(await code(admin.setRate(contract, 130_000n))).toBe("rate_change_too_large");
    await admin.setRate(contract, 120_000n);
    expect((await admin.state(contract)).usdMicroPerBolt).toBe(120_000n);

    await admin.setPaused(contract, true);
    expect((await admin.state(contract)).paused).toBe(true);
    await admin.setPaused(contract, false);
  });

  it("金庫變更：收不下 BOLT 的位址被拒；48 小時前不能套用；之後把累積的 BOLT 轉到新金庫", async () => {
    // Info: (20261219 - Luphia) 入金合約本身沒有 receive，不能當金庫
    expect(await code(admin.proposeTreasury(contract, contract))).toBe("treasury_cannot_receive");
    expect(await code(admin.sweepToTreasury(contract))).toBe("treasury_is_operator");

    const newTreasury = privateKeyToAccount(generatePrivateKey()).address.toLowerCase() as Address;
    await admin.proposeTreasury(contract, newTreasury);
    const nonce = await pub.getTransactionCount({ address: admin.operator });
    expect(await code(admin.applyTreasury(contract))).toBe("revert_TreasuryNotReady");
    expect(await pub.getTransactionCount({ address: admin.operator })).toBe(nonce);
    expect(await admin.state(contract)).toMatchObject({ treasury: admin.operator, pendingTreasury: newTreasury });
    await pub.request({ method: "evm_increaseTime" as never, params: [48 * 3600] as never });
    await pub.request({ method: "evm_mine" as never, params: [] as never });
    await admin.applyTreasury(contract);
    expect((await admin.state(contract)).treasury).toBe(newTreasury);

    const operatorBalance = await admin.balance();
    const r = await admin.sweepToTreasury(contract);
    expect(r.to).toBe(newTreasury);
    expect(r.amountWei).toBe(operatorBalance - parseEther("1"));
    expect(await admin.balance(newTreasury)).toBe(r.amountWei);
    expect(await admin.balance()).toBeLessThan(parseEther("1"));
  });

  it("管理權移交後，系統金鑰只剩牌價管理者的權限", async () => {
    const cafeca = privateKeyToAccount(generatePrivateKey());
    await fund(cafeca.address, "1");
    await admin.proposeAdmin(contract, cafeca.address);
    const w = createWalletClient({ account: cafeca, chain, transport: http(RPC) });
    await pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: contract, abi: aihubDepositAbi, functionName: "acceptAdmin" }) });
    expect((await admin.state(contract)).admin).toBe(cafeca.address.toLowerCase());

    expect(await code(admin.setPaused(contract, true))).toBe("revert_NotAdmin");
    expect((await admin.state(contract)).paused).toBe(false);
    // Info: (20261219 - Luphia) 上一次改牌價已超過一天（前一個測試把時間往後推了 48 小時）：可以調整；之後一天內不能再改數值，只能延長有效期限
    await admin.setRate(contract, 125_000n);
    expect(await code(admin.setRate(contract, 130_000n))).toBe("revert_RateChangeTooSoon");
    expect((await admin.state(contract)).usdMicroPerBolt).toBe(125_000n);
    await admin.setRate(contract, 125_000n);
    await pub.request({ method: "evm_increaseTime" as never, params: [86400] as never });
    await pub.request({ method: "evm_mine" as never, params: [] as never });
    await admin.setRate(contract, 130_000n);
    expect((await admin.state(contract)).usdMicroPerBolt).toBe(130_000n);
  });

  it("同時送出的交易依序執行，不會撞 nonce", async () => {
    const a2 = new DepositContractAdmin(generatePrivateKey(), cfg);
    await fund(a2.operator, "10");
    const r = await a2.deploy();
    const results = await Promise.all([a2.setPaused(r.address, true), a2.setPaused(r.address, false), a2.setRate(r.address, 100_000n)]);
    expect(new Set(results.map((x) => x.hash)).size).toBe(3);
    expect((await a2.state(r.address)).paused).toBe(false);
  });

  it("系統金鑰沒有 BOLT、或 BOLT 不夠時說明是手續費不足", async () => {
    const poor = new DepositContractAdmin(generatePrivateKey(), cfg);
    expect(await code(poor.deploy())).toBe("insufficient_funds");
    await fund(poor.operator, "0.0000001");
    expect(await code(poor.deploy())).toBe("insufficient_funds");
    expect(await pub.getTransactionCount({ address: poor.operator })).toBe(0);
    expect(await poor.balance()).toBe(parseEther("0.0000001"));
  });

  it("牌價過期及暫停時拒絕入金，同價續期並恢復後只產生一筆入金事件", async () => {
    const operator = new DepositContractAdmin(generatePrivateKey(), cfg);
    await fund(operator.operator, "10");
    const { address } = await operator.deploy();
    const source = new RpcDepositSource(http(RPC), address);
    const value = parseEther("1000");
    const deposit = { account: funder, to: address, value, data: encodeDeposit(funder.address, 100_000_000n) };
    const blocker = async () => depositBlocker(await source.config(), value, BigInt(await operator.chainTime()));

    await pub.request({ method: "evm_increaseTime" as never, params: [RATE_VALIDITY_SECONDS + 1] as never });
    await pub.request({ method: "evm_mine" as never, params: [] as never });
    expect(await blocker()).toBe("rate_expired");
    await expect(pub.call(deposit)).rejects.toThrow();
    await operator.setRate(address, 100_000n);
    expect(await blocker()).toBeNull();
    await operator.setPaused(address, true);
    expect(await blocker()).toBe("paused");
    await expect(pub.call(deposit)).rejects.toThrow();
    expect((await source.config()).seq).toBe(0n);

    await operator.setPaused(address, false);
    expect(await blocker()).toBeNull();
    const before = await operator.balance();
    const hash = await fundWallet.sendTransaction({ ...deposit, chain });
    expect((await pub.waitForTransactionReceipt({ hash })).status).toBe("success");
    expect(await operator.balance()).toBe(before + value);
    expect(await source.depositsInTransaction(hash)).toMatchObject([{ amountWei: value, usdMicro: 100_000_000n, seq: 1n }]);
  });
});
