/**
 * 建立測試環境（devnet 或本機 validator）：兩個測試代幣、程式設定、金庫錢包的代幣帳戶，
 * 並可鑄造測試代幣給指定錢包。正式網使用官方 USDT／USDC，不會用到這支腳本的代幣部分。
 *
 * 環境變數：
 *   SOLANA_RPC_URL          RPC 位址
 *   AIHUB_DEPOSIT_PROGRAM   程式 ID
 *   AUTHORITY_KEY           程式升級權限持有者的金鑰（JSON 陣列或 base58）；會成為管理者與測試代幣的鑄造者
 *   TREASURY                金庫錢包位址
 *   MIN_SWEEP_USD           最低歸集金額（預設 100）
 *   MINT_TO、MINT_USD       選填：鑄造測試代幣給這個錢包，每種各 MINT_USD（預設 10000）
 *   NEW_ADMIN               選填：完成後提名這個位址為新的管理者（對方需自行 accept_admin）
 */
import { MINT_SIZE, TOKEN_PROGRAM, assertAddress, createAccount, createTokenAccountIdempotent, deposit, findTokenAccount, generateKeypair, initializeMint, mintTo, parseKeypair, type Address, type Instruction } from "@aihub/solana";
import { DepositChain } from "../src/chain";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

const authority = parseKeypair(need("AUTHORITY_KEY"));
const chain = new DepositChain(need("SOLANA_RPC_URL"), assertAddress(need("AIHUB_DEPOSIT_PROGRAM")), authority);
const treasury = assertAddress(need("TREASURY"));
const minSweep = BigInt(process.env.MIN_SWEEP_USD ?? "100") * 1_000_000n;

async function createMint(): Promise<Address> {
  const mint = generateKeypair();
  const lamports = await chain.rpc.getMinimumBalanceForRentExemption(MINT_SIZE);
  await chain.send(
    [
      createAccount({ payer: authority.address, newAccount: mint.address, lamports, space: MINT_SIZE, owner: TOKEN_PROGRAM }),
      initializeMint({ mint: mint.address, decimals: 6, mintAuthority: authority.address }),
    ],
    [mint],
  );
  return mint.address;
}

let usdt: Address;
let usdc: Address;
if (await chain.rpc.getAccount(deposit.findConfigAddress(chain.program))) {
  ({ usdtMint: usdt, usdcMint: usdc } = await chain.config());
  console.log("config already initialized; reusing its mints");
} else {
  usdt = await createMint();
  usdc = await createMint();
  await chain.send([deposit.initialize({ program: chain.program, authority: authority.address, treasury, usdtMint: usdt, usdcMint: usdc, minSweepAmount: minSweep })]);
  console.log("config initialized");
}

// 金庫錢包的代幣帳戶必須先存在，歸集才有目的地
await chain.send([createTokenAccountIdempotent({ payer: authority.address, owner: treasury, mint: usdt }), createTokenAccountIdempotent({ payer: authority.address, owner: treasury, mint: usdc })]);

const mintRecipient = process.env.MINT_TO ? assertAddress(process.env.MINT_TO) : null;
if (mintRecipient) {
  const amount = BigInt(process.env.MINT_USD ?? "10000") * 1_000_000n;
  const ixs: Instruction[] = [];
  for (const mint of [usdt, usdc]) {
    ixs.push(createTokenAccountIdempotent({ payer: authority.address, owner: mintRecipient, mint }), mintTo({ mint, tokenAccount: findTokenAccount(mintRecipient, mint), mintAuthority: authority.address, amount }));
  }
  await chain.send(ixs);
  console.log(`minted ${amount / 1_000_000n} test USDT and USDC to ${mintRecipient}`);
}

if (process.env.NEW_ADMIN) {
  const newAdmin = assertAddress(process.env.NEW_ADMIN);
  await chain.send([deposit.proposeAdmin({ program: chain.program, admin: authority.address, newAdmin })]);
  console.log(`proposed ${newAdmin} as the new admin (they must call accept_admin)`);
}

const cfg = await chain.config();
console.log(JSON.stringify({ program: chain.program, config: deposit.findConfigAddress(chain.program), admin: cfg.admin, treasury: cfg.treasury, usdtMint: cfg.usdtMint, usdcMint: cfg.usdcMint, minSweepUsd: Number(cfg.minSweepAmount / 1_000_000n) }, null, 2));
