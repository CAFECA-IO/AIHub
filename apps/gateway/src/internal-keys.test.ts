import { resolve } from "node:path";
import { newInternalKey } from "@aihub/auth";
import {
  changeInternalKey, createDb, createInternalKey, ensureSystemInternalKey, findActiveApiKey, listInternalKeys,
  lookupGatewayKey, monthCostBySource, recentInternalKeyEvents, recordInternalRejection, runMigrations, schema,
} from "@aihub/db";
import { expect, it } from "vitest";
import { createApp } from "./app";

/** Info: (20261219 - Luphia) 僅供空白、可拋棄的 PostgreSQL 測試庫使用，測試會套用 migration 並留下樣本。 */
const url = process.env.AIHUB_INTERNAL_KEYS_TEST_DB;
it.skipIf(!url)("內部服務金鑰的生命週期、拒絕統計與歷史關聯", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../../../packages/db/migrations"));
  const { db, close } = createDb(url!);
  try {
    const key = newInternalKey();
    const input = { name: "same", note: "test", keyHash: key.hash, keyPrefix: key.prefix, createdBy: "admin", budgetMicro: 100n };
    const id = await createInternalKey(db, input);
    const other = await createInternalKey(db, { ...input, keyHash: newInternalKey().hash });
    const app = createApp({
      findApiKey: (hash) => lookupGatewayKey(db, hash),
      recordRejection: (keyId, requestId, status) => recordInternalRejection(db, keyId, requestId, status),
    });
    const get = () => app.request("/v1/key", { headers: { authorization: `Bearer ${key.key}` } });
    const row = async () => (await listInternalKeys(db)).find((k) => k.id === id);
    const change = (action: "pause" | "resume" | "delete") => changeInternalKey(db, id, "admin", { action });
    expect((await get()).status).toBe(200);
    const request = { internalKeyId: id, modelId: "demo", provider: "demo", status: "ok", costMicro: 12n };
    const [r] = await db.insert(schema.requests).values([request, { ...request, createdAt: new Date(Date.now() - 360_000) }]).returning();
    await db.insert(schema.knowledgeItems).values({
      internalKeyId: id, requestId: r!.id, modelId: "demo", format: "chat", preview: Buffer.from("test"), payload: Buffer.from("test"), bytes: 4,
    });
    const before = await monthCostBySource(db);
    expect((await Promise.all([change("pause"), change("pause")])).sort()).toEqual([false, true]);
    expect(await findActiveApiKey(db, key.hash)).toBeNull();
    const response = await get();
    expect(response.status).toBe(401);
    expect(await row()).toMatchObject({ recent: 2, previous: 1, rejected: 1, pausedRejects: 1, lastReject: response.headers.get("x-request-id") });
    expect(await change("resume")).toBe(true);
    expect((await get()).status).toBe(200);
    expect(await row()).toMatchObject({ budgetMicro: 100n, pausedRejects: 0 });
    await recordInternalRejection(db, id, crypto.randomUUID(), 403);
    expect(await change("pause")).toBe(true);
    expect(await row()).toMatchObject({ pausedRejects: 0, rejected: 2 });
    expect(await change("delete")).toBe(true);
    expect(await change("resume")).toBe(false);
    expect(await change("delete")).toBe(false);
    expect((await get()).status).toBe(401);
    expect(await row()).toBeUndefined();
    expect(await monthCostBySource(db)).toEqual(before);
    expect((await db.select().from(schema.knowledgeItems))[0]?.internalKeyId).toBe(id);
    expect(await ensureSystemInternalKey(db, input)).toEqual({ id, disabled: true });
    expect((await listInternalKeys(db)).map((k) => k.id)).toEqual([other]);
    const events = await recentInternalKeyEvents(db);
    expect(events.actions[0]).toMatchObject({ actor: "admin", action: "delete" });
    expect(events.rejections.map((e) => e.status)).toEqual([403, 401]);
    expect(await changeInternalKey(db, other, "admin", { action: "delete" })).toBe(true);
    const [legacy] = await db.insert(schema.internalKeys).values({ ...input, keyHash: newInternalKey().hash, disabledAt: new Date() }).returning();
    expect(await changeInternalKey(db, legacy!.id, "admin", { action: "resume" })).toBe(false);
    expect(await changeInternalKey(db, legacy!.id, "admin", { action: "delete" })).toBe(true);
  } finally {
    await close();
  }
});
