import { resolve } from "node:path";
import { expect, it } from "vitest";
import { createDb, disableUnavailableModel, getModel, getProvider, listCatalogEvents, runMigrations, setModelEnabled, setProviderKey } from "./index";

const url = process.env.AIHUB_CATALOG_TEST_DB;
it.skipIf(!url)("只停用上游拒絕的模型，不覆寫已更新的供應商或管理者重新啟用的設定", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../migrations"));
  const { db, close } = createDb(url!);
  try {
    const id = "google/gemini-4-argon";
    await setModelEnabled(db, "test", id, true);
    const m = (await getModel(db, id))!;
    const old = (await getProvider(db, "google"))!;
    await setProviderKey(db, "test", "google", { cipher: "test", last4: "test" });
    expect(await disableUnavailableModel(db, m, old)).toBe(false);
    const current = (await getProvider(db, "google"))!;
    expect(await disableUnavailableModel(db, m, current)).toBe(true);
    expect((await getModel(db, id))?.enabled).toBe(false);
    expect((await listCatalogEvents(db, 1))[0]).toMatchObject({ target: id, action: "disable_model", actor: "gateway" });
    await setModelEnabled(db, "test", id, true);
    expect(await disableUnavailableModel(db, m, current)).toBe(false);
    expect((await getModel(db, id))?.enabled).toBe(true);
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
