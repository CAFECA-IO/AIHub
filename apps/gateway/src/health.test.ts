import { expect, it, vi } from "vitest";
import { staticCatalog } from "./catalog";
import { classifyHealth, probeModel, reportStreamError } from "./health";

it("錯誤範圍只依可信錯誤碼判定，不保存上游內容", () => {
  const body = [{ error: { code: 400, details: [{ reason: "API_KEY_INVALID" }], message: "secret" } }];
  expect(classifyHealth(400, body, 1, false)).toMatchObject({ providerAuth: true });
  expect(JSON.stringify(classifyHealth(400, body, 1, false))).not.toContain("secret");
  expect(classifyHealth(403, {}, 1, false)?.providerAuth).toBe(false);
  expect(classifyHealth(400, {}, 1, false)).toBeNull();
  expect(classifyHealth(404, {}, 1, false)).toBeNull();
  expect(classifyHealth(429, {}, 1, false)?.reason).toContain("429");
});

it("客戶端斷線或輸入錯誤不影響健康狀態，串流中斷則回報", async () => {
  const check = vi.fn(async () => {});
  await reportStreamError(check, "upstream_stream_interrupted", 1, true);
  await reportStreamError(check, "invalid_request_error", 1, false);
  expect(check).not.toHaveBeenCalled();
  await reportStreamError(check, "upstream_stream_interrupted", 5, false);
  expect(check).toHaveBeenCalledWith(502, "invalid", 5);
});

it("原生 Anthropic 探測遵守輸出限制，空白成功回應視為異常", async () => {
  const catalog = staticCatalog({ baseUrl: "https://test.invalid", apiKey: "test" });
  const entry = (await catalog.resolve((await catalog.list())[0]!.id))!;
  const check = vi.fn(async () => {});
  await probeModel({ ...entry, checkAvailability: check }, async (url, init) => {
    expect(String(url)).toBe("https://test.invalid/v1/messages");
    expect(JSON.parse(String(init?.body)).max_tokens).toBeLessThanOrEqual(128);
    return Response.json({ content: [] });
  });
  expect(check).toHaveBeenCalledWith(502, "invalid", expect.any(Number), true);
});
