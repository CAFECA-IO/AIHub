import { expect, it } from "vitest";
import { locutusSupply, locutusDiagnostics, locutusCapacity } from "./locutus";
const model = { id: "qwen", sha256: "a".repeat(64), formats: ["openai"], context: 8192, tools: true, maxOutputTokens: 2048 };
const a = { address: "a", name: "a", linkedAt: 1, models: [model], accepting: true };
const b = { ...a, linkedAt: 2, address: "b", models: [{ ...model, tools: false, context: 4096 }] };
it("滿載跟已有請求等待分開計算，隔離中的版本不影響狀態", () => {
  const one = { ...a, inFlight: 1, slots: 1 };
  expect(locutusCapacity([one])).toMatchObject({ label: "滿載，新請求需排隊", active: 1, queued: 0, limit: 3 });
  expect(locutusCapacity([{ ...one, inFlight: 2 }])).toMatchObject({ label: "已有 1 筆排隊", queued: 1 });
  expect(locutusCapacity([{ ...one, accepting: false, inFlight: 4 }])).toMatchObject({ label: "佇列已滿（3 筆）", queued: 3 });
  expect(locutusSupply([one, { ...b, slots: 2, inFlight: 0 }], true)[0]?.capacity.label).toBe("可接單");
  expect(locutusSupply([one, { ...b, slots: 2, inFlight: 0, models: [{ ...model, sha256: "b".repeat(64) }] }], true)[0]?.capacity.label).toBe("滿載，新請求需排隊");
  expect(locutusSupply([one], false)[0]?.capacity.label).toBe("暫不可用");
});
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

it("分開呈現引擎、識別失敗與卸載，逾時撤回健康狀態", () => {
  const mismatch = { ...model, engine: "healthy", state: "unhealthy", issue: "id_mismatch" } as const;
  expect(locutusDiagnostics(mismatch)).toEqual({ engine: "正常", load: "模型識別不符" });
  expect(locutusDiagnostics({ ...model, engine: "healthy", state: "unloaded" }).load).toBe("已卸載");
  expect(locutusDiagnostics({ ...mismatch, state: "expired" })).toEqual({ engine: "回報逾時", load: "未知" });
  for (const m of [mismatch, { ...model, engine: "unhealthy" as const, state: "ready" as const }]) expect(locutusSupply([{ ...a, models: [m] }], true)[0]?.allowed).toEqual([]);
});

it("Strata 與舊節點共存時只公布共同支援的能力", () => {
  const current = { ...a, models: [{ ...model, parallelToolCalls: true, toolChoice: "any", reasoning: true, responseFormat: "json_object" } as const] };
  expect(locutusSupply([current], true)[0]?.capabilities).toEqual({ tools: true, parallelToolCalls: true, toolChoice: "any", reasoning: true, responseFormat: "json_object" });
  expect(locutusSupply([current, b], true)[0]?.capabilities).toMatchObject({ parallelToolCalls: false, reasoning: false, responseFormat: "none" });
});

it("啟動期間不公開或派送，逾時不再顯示啟動階段", () => {
  for (const startup of ["weights_download", "weights_verify", "engine_check", "engine_download", "model_prepare", "model_loading"] as const) {
    const report = { ...model, state: "loading" as const, startup };
    expect(locutusDiagnostics(report).engine).toBe("啟動中");
    expect(locutusSupply([{ ...a, models: [report] }], true)[0]?.allowed).toEqual([]);
    expect(locutusDiagnostics({ ...report, state: "expired" }).load).toBe("未知");
  }
});
