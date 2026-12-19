import { expect, it } from "vitest";
import { locutusSupply } from "./locutus";
const model = { id: "qwen", sha256: "a".repeat(64), formats: ["openai"], context: 8192, tools: true, maxOutputTokens: 2048 };
const a = { address: "a", name: "a", linkedAt: 1, models: [model], accepting: true };
const b = { ...a, linkedAt: 2, address: "b", models: [{ ...model, tools: false, context: 4096 }] };
it("同版取共同規格，異版不可補位", () => {
  expect(locutusSupply([b, a], true)[0]).toMatchObject({ allowed: ["a", "b"], context: 4096, capabilities: { tools: false } });
  const other = { ...b, models: [{ ...model, sha256: "b".repeat(64) }] };
  expect(locutusSupply([other, { ...a, accepting: false }], true)[0]).toMatchObject({ conflict: true, allowed: [] });
  expect(locutusSupply([a, b], false)[0]?.allowed).toEqual([]);
});
it("不派送測試模型、無效版本、無相容協定及未就緒模型", () => {
  for (const patch of [{ id: "mock" }, { sha256: "" }, { formats: ["anthropic"] }, { state: "loading" as const }, { state: "expired" as const }, { state: "unhealthy" as const }]) {
    expect(locutusSupply([{ ...a, models: [{ ...model, ...patch }] }], true)[0]?.allowed).toEqual([]);
  }
});
