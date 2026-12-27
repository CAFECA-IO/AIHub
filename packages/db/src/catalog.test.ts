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
