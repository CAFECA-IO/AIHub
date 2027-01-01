import { resolve } from "node:path";
import { it, expect } from "vitest";
import { createDb, runMigrations, schema, usagePerformance, createInternalKey, modelImpact, financeVersions, setFinanceParams, getFinanceParams, beginRequest, finishRequest, recentLocutusTimings } from "./index";

const url = process.env.AIHUB_PERFORMANCE_TEST_DB;
it.skipIf(!url)("跨期去重、排除內部金鑰、按帳號分攤且篩選模型不改變貢獻", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../migrations"));
  const { db, close } = createDb(url!);
  try {
    const account = crypto.randomUUID(),
      provider = crypto.randomUUID();
    const since = new Date("2026-12-12T16:00Z"),
      until = new Date("2026-12-14T16:00Z"),
      previous = new Date("2026-12-10T16:00Z");
    const filter = { provider, since, until, previous, previousEnd: since, stepHours: 24, source: "user" as const };
    await db.insert(schema.users).values({ account });
    await db
      .insert(schema.deposits)
      .values({
        account,
        createdAt: since,
        chain: "test",
        contract: "test",
        symbol: "test",
        amountRaw: 1n,
        rateMicro: 1n,
        grossMicro: 10500n,
        feeMicro: 500n,
        creditMicro: 10000n,
        txHash: account,
        logIndex: 0,
        blockNumber: 1n,
      });
    await db.insert(schema.planCharges).values({ account, createdAt: since, amountMicro: 1000n, pointsMicro: 200n, periodStart: since, periodEnd: until });
    const internalKeyId = await createInternalKey(db, {
      name: "sample",
      keyHash: crypto.randomUUID(),
      keyPrefix: "test",
      createdBy: "admin",
      budgetMicro: null,
      note: null,
    });
    const r = { account, provider, modelId: "one", createdAt: since, status: "ok", costMicro: 1000n, latencyMs: 25 };
    await db
      .insert(schema.requests)
      .values([
        r,
        { ...r, createdAt: previous, costMicro: 0n },
        { ...r, createdAt: until, costMicro: 0n },
        { ...r, modelId: "two", createdAt: new Date(+since + 86400000), costMicro: 3500n, pointsMicro: 500n, latencyMs: 100 },
        { ...r, status: "error", costMicro: 0n },
        { ...r, account: null, internalKeyId },
      ]);
    const { rows } = await usagePerformance(db, filter);
    const totals = rows.filter((x) => !x.provider && x.bucket === null);
    expect(totals.find((x) => x.current)).toMatchObject({
      users: 1,
      ok: 2,
      requests: 3,
      failed: 1,
      cost: 4500,
      points: 500,
      fee: 200,
      plan: 800,
      fx: 22.5,
      p95: 100,
    });
    expect(totals.find((x) => !x.current)?.requests).toBe(1);
    expect(rows.filter((x) => x.current && x.bucket !== null)).toHaveLength(2);
    const single = await usagePerformance(db, { ...filter, modelId: "one" });
    expect(single.rows.find((x) => x.current && x.model)).toMatchObject({ fee: 50, plan: 200 });
    const impact = (await modelImpact(db, since, until)).filter((x) => x.provider === provider);
    expect(impact.find((x) => x.model === "one")).toMatchObject({ paid: 1, exclusive: 0, settled: 2 });
    expect(impact.find((x) => x.model === "two")).toMatchObject({ paid: 1, exclusive: 0, settled: 1 });
    const early = await modelImpact(db, since, new Date(+since + 86400000));
    expect(early.find((x) => x.provider === provider)).toMatchObject({ paid: 1, exclusive: 1 });
    const inside = await usagePerformance(db, { ...filter, source: "internal" });
    expect(inside.rows.find((x) => x.current)).toMatchObject({ users: 0, internal: 1000, plan: 0, fee: 0 });
    const params = await getFinanceParams(db);
    await setFinanceParams(db, account, params);
    expect((await financeVersions(db))[0]).toMatchObject({ source: "manual", fxRatePercent: params.fxRatePercent, fxBase: params.fxBase });
  } finally {
    await close();
  }
});
it.skipIf(!url)("Locutus 正常及逾時請求各結算一次，保留時間欄位且不需收據", async () => {
  await runMigrations(url!, resolve(import.meta.dirname, "../migrations"));
  const { db, close } = createDb(url!);
  try {
    const apiKeyId = await createInternalKey(db, {
      name: "locutus", keyHash: crypto.randomUUID(), keyPrefix: "test", createdBy: "admin", budgetMicro: null, note: null,
    });
    const modelId = "locutus/" + crypto.randomUUID();
    for (const status of ["ok", "error"] as const) {
      const r = await beginRequest(db, {
        account: "internal", apiKeyId, keyLimitMicro: null, modelId, provider: "locutus", stream: true,
        reserveMicro: 0n, internal: { budgetMicro: null },
      });
      if (!r.ok) throw new Error(r.reason);
      const f = {
        requestId: r.requestId, status, costMicro: 0n, latencyMs: 410,
        promptTokens: status === "ok" ? 100 : 0, completionTokens: status === "ok" ? 12 : 0, cacheReadTokens: 0, cacheWriteTokens: 0,
        errorCode: status === "ok" ? null : "locutus_queue_timeout",
        locutusTiming: {
          lane: "interactive" as const, source: "strata" as const, inputTokens: 100, tokenizeMs: 3, queueMs: status === "ok" ? 0 : 400,
          ...(status === "ok" ? { prefillMs: 103.4, decodeMs: 210.7 } : {}),
        },
      };
      expect(await finishRequest(db, f)).toBe(true);
      expect(await finishRequest(db, { ...f, latencyMs: 999 })).toBe(false);
    }
    const records = (await recentLocutusTimings(db)).filter((r) => r.modelId === modelId);
    expect(records).toHaveLength(2);
    expect(records.find((r) => r.status === "error")).toMatchObject({ promptTokens: 0, latencyMs: 410, timing: { queueMs: 400 } });
    expect(records.find((r) => r.status === "ok")).toMatchObject({ promptTokens: 100, latencyMs: 410, timing: { queueMs: 0, prefillMs: 103.4 } });
  } finally {
    await close();
  }
});
