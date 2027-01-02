import { resolve } from "node:path";
import { expect, it } from "vitest";
import { applyUpstreamSync, createDb, getModel, getProvider, listCatalogEvents, markModelUnavailable, runMigrations, saveProbe, setModelEnabled, setModelPrices, setProviderKey } from "./index";

const url = process.env.AIHUB_CATALOG_TEST_DB;
it.skipIf(!url)("上游拒絕的模型標成 unavailable，不改開放設定，也不覆寫已更新的供應商", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../migrations"));
  const { db, close } = createDb(url!);
  try {
    const id = "google/gemini-4-argon";
    await setModelEnabled(db, "test", id, true);
    const m = (await getModel(db, id))!;
    const old = (await getProvider(db, "google"))!;
    await setProviderKey(db, "test", "google", { cipher: "test", last4: "test" });
    expect(await markModelUnavailable(db, m, old)).toBe(false);
    const current = (await getProvider(db, "google"))!;
    expect(await markModelUnavailable(db, m, current)).toBe(true);
    expect(await getModel(db, id)).toMatchObject({ enabled: true, lifecycle: "unavailable" });
    expect((await listCatalogEvents(db, 1))[0]).toMatchObject({ target: id, action: "unavailable_model", actor: "gateway" });
    expect(await markModelUnavailable(db, m, current)).toBe(false);
    await saveProbe(db, (await getModel(db, id))!, { ok: true, message: "實測完成", tests: { ping: 200 } });
    expect((await getModel(db, id))?.lifecycle).toBe("active");
    expect(await markModelUnavailable(db, m, current)).toBe(false);
  } finally {
    await close();
  }
});

it.skipIf(!url)("同步：登錄新模型、更新規格、退役與消失、異常清單不下架、報價只由管理者設定", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../migrations"));
  const { db, close } = createDb(url!);
  const spec = (upstreamId: string, extra: Record<string, unknown> = {}) => ({
    upstreamId, name: upstreamId.toUpperCase(), contextWindow: 1000, maxOutputTokens: 100, capabilities: {}, sources: { name: "upstream" }, referencePrices: null, ...extra,
  });
  try {
    // Info: (20270102 - Luphia) 可重複執行：清掉上次測試留下的模型與狀態
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM models WHERE id IN ('xai/grok-5', 'xai/grok-old')`);
    await db.execute(sql`UPDATE models SET lifecycle = 'active', missing_since = NULL, reference_prices = NULL, name = id, context_window = NULL WHERE provider_id = 'xai'`);
    const before = (await getModel(db, "xai/grok-4.7"))!;
    await setModelEnabled(db, "test", "xai/grok-4.7", true);
    await setModelEnabled(db, "test", "xai/grok-4.3", true);
    // Info: (20270102 - Luphia) 兩個開放中的模型同時消失：視為上游異常，不下架
    const anomaly = await applyUpstreamSync(db, "xai", [spec("grok-5")]);
    expect(anomaly.missingSkipped).toBe(true);
    expect((await getModel(db, "xai/grok-4.7"))?.lifecycle).toBe("active");
    expect(await getModel(db, "xai/grok-5")).toMatchObject({ enabled: false, prices: [], lifecycle: "active", name: "GROK-5" });

    const ref = [{ minPromptTokens: 0, input: "9", output: "9", cacheRead: "9", cacheWrite5m: "9", cacheWrite1h: "9" }];
    const r = await applyUpstreamSync(db, "xai", [
      spec("grok-4.7", { referencePrices: ref }),
      spec("grok-5", { lifecycle: "deprecated", retiresAt: "2027-06-01T00:00:00Z" }),
      spec("grok-old", { lifecycle: "retired" }),
    ]);
    expect(r).toMatchObject({ updated: ["xai/grok-4.7"], deprecated: ["xai/grok-5"], missing: ["xai/grok-4.3"], priceNotices: ["xai/grok-4.7"], missingSkipped: false });
    expect(await getModel(db, "xai/grok-old")).toBeNull();
    const after = (await getModel(db, "xai/grok-4.7"))!;
    expect(after).toMatchObject({ name: "GROK-4.7", contextWindow: 1000, referencePrices: ref, enabled: true });
    expect(after.prices).toEqual(before.prices);
    expect((await getModel(db, "xai/grok-4.3"))?.lifecycle).toBe("missing");

    const again = await applyUpstreamSync(db, "xai", [spec("grok-4.7", { referencePrices: ref }), spec("grok-4.3"), spec("grok-5", { lifecycle: "retired" })]);
    expect(again).toMatchObject({ restored: ["xai/grok-4.3"], retired: ["xai/grok-5"], updated: ["xai/grok-4.3"] });
    expect((await getModel(db, "xai/grok-4.7"))?.updatedAt.getTime()).toBe(after.updatedAt.getTime());

    // Info: (20270102 - Luphia) jsonb 會重排鍵；能力與價格相同時（"0.50" 與 "0.5"）不算變更
    await applyUpstreamSync(db, "xai", [spec("grok-4.7", { referencePrices: ref, capabilities: { toolChoice: "auto", reasoning: true } })]);
    const stable = (await getModel(db, "xai/grok-4.7"))!;
    const again2 = await applyUpstreamSync(db, "xai", [spec("grok-4.7", { referencePrices: ref.map((t) => ({ ...t, input: "9.00" })), capabilities: { reasoning: true, toolChoice: "auto" } })]);
    expect(again2).toMatchObject({ updated: [], priceNotices: [] });
    expect((await getModel(db, "xai/grok-4.7"))?.updatedAt.getTime()).toBe(stable.updatedAt.getTime());

    expect(await setModelPrices(db, "admin", "xai/grok-5", ref)).toBe(true);
    expect((await listCatalogEvents(db, 1))[0]).toMatchObject({ target: "xai/grok-5", action: "update_price" });
  } finally {
    await close();
  }
});

it.skipIf(!url)("多閘道租約、連續失敗隔離、金鑰失效、恢復與手動停用", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../migrations"));
  const { claimProbe, observeHealth, healthLookup, loadHealth, revisionOf, setProviderEnabled } = await import("./index");
  const { db, close } = createDb(url!);
  try {
    const id = "google/gemini-4-argon";
    await setProviderEnabled(db, "test", "google", true);
    await setModelEnabled(db, "test", id, true);
    const p = (await getProvider(db, "google"))!;
    const m = (await getModel(db, id))!;
    const claim = () => claimProbe(db, p, m, id, revisionOf(p, m), null);
    expect((await Promise.all([claim(), claim()])).filter(Boolean)).toHaveLength(1);
    const observe = (reason: string | null, providerAuth = false) => observeHealth(db, p, m, { reason, providerAuth, latencyMs: 230, probe: true });
    expect(await observe("503")).toBe(false);
    expect(await claim()).toBe(false);
    expect(await observe("503")).toBe(false);
    expect(await observe(null)).toBe(false);
    await Promise.all([observe("503"), observe("503"), observe("503")]);
    const lookup = async () => healthLookup(await loadHealth(db));
    expect((await lookup())(p, m)).toMatchObject({ failures: 3, isolated: true, latencyMs: 230 });
    expect((await lookup())(p)?.isolated).toBe(false);
    expect(await observe(null)).toBe(true);
    expect((await lookup())(p, m)).toMatchObject({ failures: 0, isolated: false, reason: null });
    expect(await observe("401", true)).toBe(true);
    expect((await lookup())(p)?.isolated).toBe(true);
    expect(await observe(null)).toBe(true);
    expect((await lookup())(p)?.isolated).toBe(false);
    await setModelEnabled(db, "test", id, false);
    expect(await observe("401", true)).toBe(false);
    expect(await claim()).toBe(false);
    expect((await getModel(db, id))?.enabled).toBe(false);
    const auth = { reason: "401", providerAuth: true, latencyMs: 25, probe: false };
    expect(await observeHealth(db, p, null, auth)).toBe(true);
    await setProviderKey(db, "test", p.id, { cipher: "new-test", last4: "test" });
    expect(await observeHealth(db, p, null, auth)).toBe(false);
    expect((await lookup())((await getProvider(db, p.id))!)).toBeUndefined();
  } finally {
    await close();
  }
});
