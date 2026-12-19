/** Info: (20261219 - Luphia) 測試用的假節點：照 Borg `link.rs` 的行為簽 hello 與收據。只給測試使用。 */
import { privateKeyToAccount } from "viem/accounts";
import { helloMessage, receiptMessage, requestHash, type NodeModel, type Receipt } from "./proto";

/** Info: (20261219 - Luphia) Hardhat #0；Borg 的測試向量用同一把（`crates/borg-locutus/tests/link.rs`） */
export const HARDHAT0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
export const HARDHAT1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

export const MODEL: NodeModel = { id: "qwen4-35b-a3b", sha256: "ab".repeat(32), vision: false, formats: ["openai", "anthropic"], context: 262144 };

export function testNode(key: `0x${string}` = HARDHAT0) {
  const account = privateKeyToAccount(key);
  const address = account.address.toLowerCase();
  return {
    address,
    hello: async (challenge: { hub: string; nonce: string }, o: { ts?: number; slots?: number; models?: NodeModel[]; hub?: string } = {}) => {
      const ts = o.ts ?? Math.floor(Date.now() / 1000);
      const sig = await account.signMessage({ message: helloMessage(o.hub ?? challenge.hub, challenge.nonce, address, ts) });
      return { t: "hello", v: 1, address, ts, sig, agent: "locutusd/test", slots: o.slots ?? 1, models: o.models ?? [MODEL] };
    },
    receipt: async (id: string, body: string, o: Partial<Omit<Receipt, "sig">> = {}): Promise<Receipt> => {
      const r = { id, request: requestHash(body), model: MODEL.id, model_sha256: MODEL.sha256, prompt: 12, output: 34, address, ...o };
      return { ...r, sig: await account.signMessage({ message: receiptMessage(r) }) };
    },
  };
}
