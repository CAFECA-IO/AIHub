import { Common, Hardfork, Mainnet } from "@ethereumjs/common";
import { createEVM, type EVM } from "@ethereumjs/evm";
import { Address, createAccount, createAddressFromString } from "@ethereumjs/util";
import {
  type Abi,
  type Hex,
  bytesToHex,
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionResult,
  encodeDeployData,
  encodeFunctionData,
  hexToBytes,
} from "viem";
import { compile } from "../compile.mjs";

export type Artifact = { abi: Abi; bytecode: Hex; deployedBytecode: Hex };
/** Info: (20261219 - Luphia) 編譯一次，所有測試共用 */
export const artifacts = compile() as unknown as Record<string, Artifact>;

export interface DecodedLog {
  address: Hex;
  eventName: string;
  args: Record<string, unknown>;
}

/** Info: (20261219 - Luphia) 合約還原：`errorName` 是自訂錯誤的名稱（解不出來時為 undefined） */
export class Revert extends Error {
  constructor(
    readonly errorName: string | undefined,
    readonly args: readonly unknown[] | undefined,
    readonly data: Hex,
  ) {
    super(`reverted: ${errorName ?? data}`);
  }
}

const addr = (a: Hex): Address => createAddressFromString(a);

/** Info: (20261219 - Luphia) 行程內的 EVM（Prague），只提供合約測試需要的操作：撥款、部署、呼叫、調整時間。 */
export class Chain {
  /** Info: (20261219 - Luphia) 目前的區塊時間（unix 秒） */
  now = 1_800_000_000n;
  private height = 1n;
  private readonly abis: Abi[] = [];

  private constructor(private readonly evm: EVM) {}

  static async create(): Promise<Chain> {
    const common = new Common({ chain: Mainnet, hardfork: Hardfork.Prague });
    return new Chain(await createEVM({ common }));
  }

  warp(seconds: bigint | number): void {
    this.now += BigInt(seconds);
  }

  async fund(to: Hex, wei: bigint): Promise<void> {
    const current = (await this.evm.stateManager.getAccount(addr(to))) ?? createAccount({});
    current.balance += wei;
    await this.evm.stateManager.putAccount(addr(to), current);
  }

  async balance(of: Hex): Promise<bigint> {
    return (await this.evm.stateManager.getAccount(addr(of)))?.balance ?? 0n;
  }

  private block() {
    return {
      header: {
        number: this.height++,
        coinbase: addr("0x00000000000000000000000000000000000000c0"),
        timestamp: this.now,
        difficulty: 0n,
        prevRandao: new Uint8Array(32),
        gasLimit: 30_000_000n,
        baseFeePerGas: 0n,
        getBlobGasPrice: () => undefined,
      },
    };
  }

  private async run(from: Hex, to: Hex | undefined, data: Hex, value: bigint) {
    const res = await this.evm.runCall({
      caller: addr(from),
      origin: addr(from),
      to: to ? addr(to) : undefined,
      data: hexToBytes(data),
      value,
      gasLimit: 10_000_000n,
      block: this.block(),
    });
    const ret = bytesToHex(res.execResult.returnValue);
    if (res.execResult.exceptionError) {
      for (const abi of this.abis) {
        try {
          const e = decodeErrorResult({ abi, data: ret });
          throw new Revert(e.errorName, e.args as readonly unknown[] | undefined, ret);
        } catch (err) {
          if (err instanceof Revert) throw err;
        }
      }
      throw new Revert(undefined, undefined, ret);
    }
    const logs: DecodedLog[] = [];
    for (const [address, topics, logData] of res.execResult.logs ?? []) {
      for (const abi of this.abis) {
        try {
          const d = decodeEventLog({ abi, topics: topics.map((t) => bytesToHex(t)) as [Hex, ...Hex[]], data: bytesToHex(logData) });
          logs.push({ address: bytesToHex(address), eventName: String(d.eventName), args: (d.args ?? {}) as unknown as Record<string, unknown> });
          break;
        } catch {
          // Info: (20261219 - Luphia) 換下一份 ABI
        }
      }
    }
    return { ret, logs, gasUsed: res.execResult.executionGasUsed, created: res.createdAddress ? (res.createdAddress.toString() as Hex) : undefined };
  }

  async deploy(name: string, args: readonly unknown[] = [], opts: { from: Hex; value?: bigint }): Promise<Hex> {
    const a = artifacts[name];
    if (!a) throw new Error(`沒有合約 ${name}`);
    if (!this.abis.includes(a.abi)) this.abis.push(a.abi);
    const data = encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args });
    const r = await this.run(opts.from, undefined, data, opts.value ?? 0n);
    if (!r.created) throw new Error("部署沒有回傳位址");
    return r.created;
  }

  /** Info: (20261219 - Luphia) 送出會改變狀態的呼叫；還原時丟出 Revert */
  async send(opts: { from: Hex; to: Hex; abi: Abi; fn: string; args?: readonly unknown[]; value?: bigint }) {
    const data = encodeFunctionData({ abi: opts.abi, functionName: opts.fn, args: opts.args ?? [] });
    const r = await this.run(opts.from, opts.to, data, opts.value ?? 0n);
    const result = r.ret === "0x" ? undefined : decodeFunctionResult({ abi: opts.abi, functionName: opts.fn, data: r.ret });
    return { logs: r.logs, gasUsed: r.gasUsed, result };
  }

  /** Info: (20261219 - Luphia) 不帶資料的直接轉帳 */
  async transfer(from: Hex, to: Hex, value: bigint) {
    return this.run(from, to, "0x", value);
  }

  async read<T = unknown>(to: Hex, abi: Abi, fn: string, args: readonly unknown[] = []): Promise<T> {
    const res = await this.evm.runCall({
      to: addr(to),
      data: hexToBytes(encodeFunctionData({ abi, functionName: fn, args })),
      isStatic: true,
      gasLimit: 10_000_000n,
      block: this.block(),
    });
    if (res.execResult.exceptionError) throw new Error(`read ${fn} reverted`);
    return decodeFunctionResult({ abi, functionName: fn, data: bytesToHex(res.execResult.returnValue) }) as T;
  }
}
