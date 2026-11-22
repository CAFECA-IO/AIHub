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
import { findConfigPda, findTokenAccount, getInitializeInstruction, getProposeAdminInstruction } from "@aihub/solana";
import { getCreateAccountInstruction } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS, getCreateAssociatedTokenIdempotentInstruction, getInitializeMintInstruction, getMintSize, getMintToInstruction } from "@solana-program/token";
import { address, generateKeyPairSigner, type Address, type Instruction } from "@solana/kit";
import { DepositChain, loadOperator } from "../src/chain";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

const authority = await loadOperator(need("AUTHORITY_KEY"));
const chain = new DepositChain(need("SOLANA_RPC_URL"), address(need("AIHUB_DEPOSIT_PROGRAM")), authority);
const treasury = address(need("TREASURY"));
const minSweep = BigInt(process.env.MIN_SWEEP_USD ?? "100") * 1_000_000n;

async function createMint(): Promise<Address> {
  const mint = await generateKeyPairSigner();
  const space = BigInt(getMintSize());
  const rent = await chain.rpc.getMinimumBalanceForRentExemption(space).send();
  await chain.send([
    getCreateAccountInstruction({ payer: authority, newAccount: mint, lamports: rent, space, programAddress: TOKEN_PROGRAM_ADDRESS }),
    getInitializeMintInstruction({ mint: mint.address, decimals: 6, mintAuthority: authority.address }),
  ]);
  return mint.address;
}

const existing = await chain.rpc.getAccountInfo(await findConfigPda(chain.program), { encoding: "base64" }).send();
let usdt: Address;
let usdc: Address;
if (existing.value) {
  const cfg = await chain.config();
  ({ usdtMint: usdt, usdcMint: usdc } = cfg);
  console.log("config already initialized; reusing its mints");
} else {
  usdt = await createMint();
  usdc = await createMint();
  await chain.send([await getInitializeInstruction({ program: chain.program, authority, treasury, usdtMint: usdt, usdcMint: usdc, minSweepAmount: minSweep })]);
  console.log("config initialized");
}

// 金庫錢包的代幣帳戶必須先存在，歸集才有目的地
const ataIx = async (owner: Address, mint: Address) => getCreateAssociatedTokenIdempotentInstruction({ payer: authority, ata: await findTokenAccount(owner, mint), owner, mint });
await chain.send([await ataIx(treasury, usdt), await ataIx(treasury, usdc)]);

const mintTo = process.env.MINT_TO ? address(process.env.MINT_TO) : null;
if (mintTo) {
  const amount = BigInt(process.env.MINT_USD ?? "10000") * 1_000_000n;
  const ixs: Instruction[] = [];
  for (const mint of [usdt, usdc]) {
    ixs.push(await ataIx(mintTo, mint), getMintToInstruction({ mint, token: await findTokenAccount(mintTo, mint), mintAuthority: authority, amount }));
  }
  await chain.send(ixs);
  console.log(`minted ${amount / 1_000_000n} test USDT and USDC to ${mintTo}`);
}

if (process.env.NEW_ADMIN) {
  await chain.send([await getProposeAdminInstruction({ program: chain.program, admin: authority, newAdmin: address(process.env.NEW_ADMIN) })]);
  console.log(`proposed ${process.env.NEW_ADMIN} as the new admin (they must call accept_admin)`);
}

const cfg = await chain.config();
console.log(JSON.stringify({ program: chain.program, config: await findConfigPda(chain.program), admin: cfg.admin, treasury: cfg.treasury, usdtMint: cfg.usdtMint, usdcMint: cfg.usdcMint, minSweepUsd: Number(cfg.minSweepAmount / 1_000_000n) }, null, 2));
