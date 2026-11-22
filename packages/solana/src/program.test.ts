/**
 * 以編譯出的 aihub-deposit 程式在 LiteSVM（本機模擬鏈）實際執行，驗證程式行為與本套件的指令組裝。
 * 需要先建置程式：`pnpm program:build`。找不到編譯產物時整組測試會略過。
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getCreateAccountInstruction } from "@solana-program/system";
import { getCreateAssociatedTokenIdempotentInstruction, getInitializeMintInstruction, getMintSize, getMintToInstruction, getTokenDecoder } from "@solana-program/token";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from "litesvm";
import { describe, expect, it } from "vitest";
import {
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  UPGRADEABLE_LOADER_ADDRESS,
  accountIdBytes,
  decodeConfig,
  decodeDepositedEvent,
  findConfigPda,
  findProgramDataPda,
  findTokenAccount,
  findVaultPda,
  findVaultTokenAccount,
  getAcceptAdminInstruction,
  getApplyTreasuryInstruction,
  getCloseVaultTokenInstruction,
  getInitializeInstruction,
  getProposeAdminInstruction,
  getProposeTreasuryInstruction,
  getSetMinSweepAmountInstruction,
  getSetPausedInstruction,
  getSweepInstruction,
} from "./index";

const SO = fileURLToPath(new URL("../../../programs/aihub-deposit/target/deploy/aihub_deposit.so", import.meta.url));
const PROGRAM = address("5ZespQccYY2WqxRkdC53YW4JL8KXVomeS9yGGFWjeMAw");
const MIN = 100_000_000n; // 100 USD
const ALICE = accountIdBytes("0x64fdac51a74bec427e3024f8bd6cab20d3a37418");
const BOB = accountIdBytes("0x00000000000000000000000000000000000000b0");
const enc = getAddressEncoder();

/** 程式自訂錯誤碼（Anchor 從 6000 起，順序同 lib.rs 的 DepositError） */
const E = { NotUpgradeAuthority: 6000, NotAdmin: 6001, NotPendingAdmin: 6002, DuplicateMint: 6003, UnsupportedDecimals: 6004, UnsupportedMint: 6006, Paused: 6007, BelowMinimum: 6008, VaultNotEmpty: 6009, NoPendingChange: 6010, TimelockNotElapsed: 6011 };

class Chain {
  svm = new LiteSVM();
  constructor(
    readonly payer: KeyPairSigner,
    readonly authority: KeyPairSigner,
  ) {}

  /** 把程式載入成「可升級程式」，升級權限設為 authority（initialize 會檢查它） */
  async loadProgram() {
    const elf = readFileSync(SO);
    const programData = await findProgramDataPda(PROGRAM);
    const header = new Uint8Array(45);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, 3, true); // UpgradeableLoaderState::ProgramData
    hv.setBigUint64(4, 0n, true); // 部署時的 slot
    header[12] = 1; // Some(upgrade authority)
    header.set(enc.encode(this.authority.address), 13);
    const pdData = new Uint8Array(header.length + elf.length);
    pdData.set(header);
    pdData.set(elf, header.length);
    const progData = new Uint8Array(36);
    new DataView(progData.buffer).setUint32(0, 2, true); // UpgradeableLoaderState::Program
    progData.set(enc.encode(programData), 4);
    const rent = (n: number) => lamports(this.svm.minimumBalanceForRentExemption(BigInt(n)));
    this.svm.setAccount({ address: programData, data: pdData, executable: false, lamports: rent(pdData.length), programAddress: UPGRADEABLE_LOADER_ADDRESS, space: BigInt(pdData.length) });
    this.svm.setAccount({ address: PROGRAM, data: progData, executable: true, lamports: rent(progData.length), programAddress: UPGRADEABLE_LOADER_ADDRESS, space: BigInt(progData.length) });
  }

  async send(instructions: Instruction[], feePayer: KeyPairSigner = this.payer): Promise<TransactionMetadata | FailedTransactionMetadata> {
    const tx = await pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(feePayer, m),
      (m) => this.svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => appendTransactionMessageInstructions(instructions, m),
      (m) => signTransactionMessageWithSigners(m),
    );
    const res = this.svm.sendTransaction(tx);
    this.svm.expireBlockhash(); // 讓內容相同的交易可以再送一次
    return res;
  }

  async ok(instructions: Instruction[], feePayer?: KeyPairSigner): Promise<TransactionMetadata> {
    const res = await this.send(instructions, feePayer);
    if (res instanceof FailedTransactionMetadata) throw new Error(`transaction failed: ${res.toString()}\n${res.meta().prettyLogs()}`);
    return res;
  }

  /** 送出後預期失敗；回傳錯誤描述（含自訂錯誤碼） */
  async fails(instructions: Instruction[], feePayer?: KeyPairSigner): Promise<string> {
    const res = await this.send(instructions, feePayer);
    if (!(res instanceof FailedTransactionMetadata)) throw new Error("expected the transaction to fail");
    return `${res.err().toString()} ${res.meta().logs().join(" | ")}`;
  }

  async createMint(decimals = 6): Promise<Address> {
    const mint = await generateKeyPairSigner();
    const space = BigInt(getMintSize());
    await this.ok([
      getCreateAccountInstruction({ payer: this.payer, newAccount: mint, lamports: lamports(this.svm.minimumBalanceForRentExemption(space)), space, programAddress: TOKEN_PROGRAM_ADDRESS }),
      getInitializeMintInstruction({ mint: mint.address, decimals, mintAuthority: this.payer.address }),
    ]);
    return mint.address;
  }

  /** 建立 owner 對 mint 的代幣帳戶並鑄入 amount；回傳代幣帳戶位址 */
  async fund(owner: Address, mint: Address, amount: bigint): Promise<Address> {
    const ata = await findTokenAccount(owner, mint);
    const ixs: Instruction[] = [getCreateAssociatedTokenIdempotentInstruction({ payer: this.payer, ata, owner, mint })];
    if (amount > 0n) ixs.push(getMintToInstruction({ mint, token: ata, mintAuthority: this.payer, amount }));
    await this.ok(ixs);
    return ata;
  }

  balance(tokenAccount: Address): bigint {
    const acc = this.svm.getAccount(tokenAccount);
    if (!acc.exists) throw new Error(`token account ${tokenAccount} does not exist`);
    return getTokenDecoder().decode(acc.data).amount;
  }

  async config() {
    const acc = this.svm.getAccount(await findConfigPda(PROGRAM));
    if (!acc.exists) throw new Error("config does not exist");
    return decodeConfig(new Uint8Array(acc.data));
  }

  /** 把鏈上時間往後調整 */
  advance(seconds: bigint) {
    const clock = this.svm.getClock();
    clock.unixTimestamp += seconds;
    this.svm.setClock(clock);
  }
}

async function setup(o: { initialize?: boolean } = {}) {
  const [payer, authority, treasury] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
  const chain = new Chain(payer, authority);
  chain.svm.airdrop(payer.address, lamports(100_000_000_000n));
  chain.svm.airdrop(authority.address, lamports(10_000_000_000n));
  await chain.loadProgram();
  const usdt = await chain.createMint();
  const usdc = await chain.createMint();
  const init = () => getInitializeInstruction({ program: PROGRAM, authority, treasury: treasury.address, usdtMint: usdt, usdcMint: usdc, minSweepAmount: MIN });
  if (o.initialize ?? true) {
    await chain.ok([await init()]);
    await chain.fund(treasury.address, usdt, 0n);
    await chain.fund(treasury.address, usdc, 0n);
  }
  const sweep = (accountId: Uint8Array, mint: Address) => getSweepInstruction({ program: PROGRAM, accountId, mint, treasury: treasury.address });
  /** 模擬使用者把代幣轉進自己的金庫 */
  const deposit = async (accountId: Uint8Array, mint: Address, amount: bigint) => chain.fund(await findVaultPda(PROGRAM, accountId), mint, amount);
  return { chain, payer, authority, treasury, usdt, usdc, init, sweep, deposit };
}

describe.skipIf(!existsSync(SO))("aihub-deposit 程式", () => {
  describe("initialize", () => {
    it("只有升級權限持有者可以初始化，且只能一次", async () => {
      const { chain, authority, treasury, usdt, usdc, init, payer } = await setup({ initialize: false });
      const byStranger = await getInitializeInstruction({ program: PROGRAM, authority: payer, treasury: payer.address, usdtMint: usdt, usdcMint: usdc, minSweepAmount: 0n });
      expect(await chain.fails([byStranger])).toContain(String(E.NotUpgradeAuthority));

      await chain.ok([await init()]);
      expect(await chain.config()).toMatchObject({ admin: authority.address, treasury: treasury.address, usdtMint: usdt, usdcMint: usdc, minSweepAmount: MIN, paused: false, pendingAdmin: SYSTEM_PROGRAM_ADDRESS, treasuryChangeAt: 0n });
      await chain.fails([await init()]); // 設定帳戶已存在
    });

    it("拒絕非 6 位小數的代幣與重複的 mint", async () => {
      const { chain, authority, treasury, usdt } = await setup({ initialize: false });
      const nine = await chain.createMint(9);
      const args = { program: PROGRAM, authority, treasury: treasury.address, minSweepAmount: MIN };
      expect(await chain.fails([await getInitializeInstruction({ ...args, usdtMint: usdt, usdcMint: nine })])).toContain(String(E.UnsupportedDecimals));
      expect(await chain.fails([await getInitializeInstruction({ ...args, usdtMint: usdt, usdcMint: usdt })])).toContain(String(E.DuplicateMint));
    });
  });

  describe("sweep", () => {
    it("達到門檻時全額歸集到金庫錢包，並發出 Deposited 事件", async () => {
      const { chain, treasury, usdc, sweep, deposit } = await setup();
      const vaultToken = await deposit(ALICE, usdc, 150_000_000n);
      expect(vaultToken).toBe(await findVaultTokenAccount(PROGRAM, ALICE, usdc));

      const meta = await chain.ok([await sweep(ALICE, usdc)]);
      expect(chain.balance(vaultToken)).toBe(0n);
      expect(chain.balance(await findTokenAccount(treasury.address, usdc))).toBe(150_000_000n);

      const events = meta
        .innerInstructions()
        .flat()
        .map((i) => decodeDepositedEvent(new Uint8Array(i.instruction().data())))
        .filter((e) => e !== null);
      expect(events).toEqual([{ account: "0x64fdac51a74bec427e3024f8bd6cab20d3a37418", mint: usdc, amount: 150_000_000n }]);
    });

    it("任何人都可以送出歸集；兩種代幣分開計算", async () => {
      const { chain, treasury, usdt, usdc, sweep, deposit } = await setup();
      const stranger = await generateKeyPairSigner();
      chain.svm.airdrop(stranger.address, lamports(1_000_000_000n));
      await deposit(ALICE, usdt, 100_000_000n);
      await deposit(ALICE, usdc, 99_999_999n);
      await chain.ok([await sweep(ALICE, usdt)], stranger);
      expect(chain.balance(await findTokenAccount(treasury.address, usdt))).toBe(100_000_000n);
      expect(await chain.fails([await sweep(ALICE, usdc)], stranger)).toContain(String(E.BelowMinimum));
    });

    it("低於門檻時拒絕，資金留在金庫；補足後可以歸集", async () => {
      const { chain, treasury, usdc, sweep, deposit } = await setup();
      const vaultToken = await deposit(BOB, usdc, 60_000_000n);
      expect(await chain.fails([await sweep(BOB, usdc)])).toContain(String(E.BelowMinimum));
      expect(chain.balance(vaultToken)).toBe(60_000_000n);
      await deposit(BOB, usdc, 40_000_000n);
      await chain.ok([await sweep(BOB, usdc)]);
      expect(chain.balance(await findTokenAccount(treasury.address, usdc))).toBe(100_000_000n);
    });

    it("空的金庫不能歸集，即使門檻設為 0", async () => {
      const { chain, authority, usdc, sweep, deposit } = await setup();
      await deposit(ALICE, usdc, 0n);
      await chain.ok([await getSetMinSweepAmountInstruction({ program: PROGRAM, admin: authority, minSweepAmount: 0n })]);
      expect(await chain.fails([await sweep(ALICE, usdc)])).toContain(String(E.BelowMinimum));
    });

    it("目的地只能是金庫錢包的代幣帳戶", async () => {
      const { chain, usdc, sweep, deposit } = await setup();
      const attacker = await generateKeyPairSigner();
      const attackerToken = await chain.fund(attacker.address, usdc, 0n);
      const vaultToken = await deposit(ALICE, usdc, 200_000_000n);
      const ix = await sweep(ALICE, usdc);
      // 第 5 個帳戶是 treasury_token，換成攻擊者的帳戶
      const forged = { ...ix, accounts: ix.accounts!.map((a, i) => (i === 4 ? { address: attackerToken, role: AccountRole.WRITABLE } : a)) };
      await chain.fails([forged]);
      expect(chain.balance(vaultToken)).toBe(200_000_000n);
      expect(chain.balance(attackerToken)).toBe(0n);
    });

    it("不能用別人的帳號代碼歸集（事件會記到錯的人）", async () => {
      const { chain, usdc, sweep, deposit } = await setup();
      const aliceToken = await deposit(ALICE, usdc, 200_000_000n);
      const ix = await sweep(BOB, usdc);
      // 帳號代碼寫 BOB，但代幣帳戶換成 ALICE 的
      const forged = { ...ix, accounts: ix.accounts!.map((a, i) => (i === 3 ? { address: aliceToken, role: AccountRole.WRITABLE } : a)) };
      await chain.fails([forged]);
      expect(chain.balance(aliceToken)).toBe(200_000_000n);
    });

    it("不接受設定以外的代幣", async () => {
      const { chain, treasury, sweep, deposit } = await setup();
      const other = await chain.createMint();
      await chain.fund(treasury.address, other, 0n);
      await deposit(ALICE, other, 500_000_000n);
      expect(await chain.fails([await sweep(ALICE, other)])).toContain(String(E.UnsupportedMint));
    });

    it("無法偽造事件：直接以事件格式呼叫程式會失敗", async () => {
      const { chain, usdc } = await setup();
      const data = new Uint8Array(84);
      data.set([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
      const fake: Instruction = { programAddress: PROGRAM, accounts: [{ address: usdc, role: AccountRole.READONLY }], data };
      await chain.fails([fake]);
    });
  });

  describe("管理", () => {
    it("暫停後不能歸集；只有管理者可以暫停與調整門檻", async () => {
      const { chain, authority, payer, usdc, sweep, deposit } = await setup();
      await deposit(ALICE, usdc, 100_000_000n);
      expect(await chain.fails([await getSetPausedInstruction({ program: PROGRAM, admin: payer, paused: true })])).toContain(String(E.NotAdmin));
      expect(await chain.fails([await getSetMinSweepAmountInstruction({ program: PROGRAM, admin: payer, minSweepAmount: 1n })])).toContain(String(E.NotAdmin));

      await chain.ok([await getSetPausedInstruction({ program: PROGRAM, admin: authority, paused: true })]);
      expect(await chain.fails([await sweep(ALICE, usdc)])).toContain(String(E.Paused));
      await chain.ok([await getSetPausedInstruction({ program: PROGRAM, admin: authority, paused: false })]);
      await chain.ok([await sweep(ALICE, usdc)]);
    });

    it("管理權兩段式移交：被提名者自己接受後才生效", async () => {
      const { chain, authority } = await setup();
      const next = await generateKeyPairSigner();
      const stranger = await generateKeyPairSigner();
      await chain.ok([await getProposeAdminInstruction({ program: PROGRAM, admin: authority, newAdmin: next.address })]);
      expect((await chain.config()).admin).toBe(authority.address);
      expect(await chain.fails([await getAcceptAdminInstruction({ program: PROGRAM, newAdmin: stranger })])).toContain(String(E.NotPendingAdmin));

      await chain.ok([await getAcceptAdminInstruction({ program: PROGRAM, newAdmin: next })]);
      expect(await chain.config()).toMatchObject({ admin: next.address, pendingAdmin: SYSTEM_PROGRAM_ADDRESS });
      expect(await chain.fails([await getSetPausedInstruction({ program: PROGRAM, admin: authority, paused: true })])).toContain(String(E.NotAdmin));
    });

    it("變更金庫錢包要等 48 小時，之後歸集改到新錢包", async () => {
      const { chain, authority, treasury, usdc, deposit } = await setup();
      const next = await generateKeyPairSigner();
      await chain.fund(next.address, usdc, 0n);
      const apply = () => getApplyTreasuryInstruction({ program: PROGRAM, admin: authority });
      expect(await chain.fails([await apply()])).toContain(String(E.NoPendingChange));

      await chain.ok([await getProposeTreasuryInstruction({ program: PROGRAM, admin: authority, newTreasury: next.address })]);
      expect(await chain.fails([await apply()])).toContain(String(E.TimelockNotElapsed));
      chain.advance(48n * 3600n - 60n);
      expect(await chain.fails([await apply()])).toContain(String(E.TimelockNotElapsed));
      expect((await chain.config()).treasury).toBe(treasury.address);

      chain.advance(120n);
      await chain.ok([await apply()]);
      expect(await chain.config()).toMatchObject({ treasury: next.address, pendingTreasury: SYSTEM_PROGRAM_ADDRESS, treasuryChangeAt: 0n });

      await deposit(ALICE, usdc, 100_000_000n);
      // 舊金庫錢包的帳戶不再被接受
      await chain.fails([await getSweepInstruction({ program: PROGRAM, accountId: ALICE, mint: usdc, treasury: treasury.address })]);
      await chain.ok([await getSweepInstruction({ program: PROGRAM, accountId: ALICE, mint: usdc, treasury: next.address })]);
      expect(chain.balance(await findTokenAccount(next.address, usdc))).toBe(100_000_000n);
    });

    it("可以取消尚未生效的金庫變更", async () => {
      const { chain, authority } = await setup();
      const next = await generateKeyPairSigner();
      await chain.ok([await getProposeTreasuryInstruction({ program: PROGRAM, admin: authority, newTreasury: next.address })]);
      await chain.ok([await getProposeTreasuryInstruction({ program: PROGRAM, admin: authority, newTreasury: SYSTEM_PROGRAM_ADDRESS })]);
      chain.advance(49n * 3600n);
      expect(await chain.fails([await getApplyTreasuryInstruction({ program: PROGRAM, admin: authority })])).toContain(String(E.NoPendingChange));
    });

    it("管理者可以關閉空的金庫代幣帳戶並收回租金", async () => {
      const { chain, authority, payer, usdc, sweep, deposit } = await setup();
      const vaultToken = await deposit(ALICE, usdc, 100_000_000n);
      const recipient = (await generateKeyPairSigner()).address;
      const close = (admin: KeyPairSigner) => getCloseVaultTokenInstruction({ program: PROGRAM, admin, accountId: ALICE, mint: usdc, rentRecipient: recipient });
      expect(await chain.fails([await close(authority)])).toContain(String(E.VaultNotEmpty));
      await chain.ok([await sweep(ALICE, usdc)]);
      expect(await chain.fails([await close(payer)])).toContain(String(E.NotAdmin));

      await chain.ok([await close(authority)]);
      expect(chain.svm.getAccount(vaultToken).exists).toBe(false);
      // 收回的金額等於代幣帳戶（165 bytes）的免租金額
      expect(chain.svm.getBalance(recipient)).toBe(chain.svm.minimumBalanceForRentExemption(165n));
    });
  });
});
