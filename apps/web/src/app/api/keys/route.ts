import { newApiKey } from "@aihub/auth";
import { schema } from "@aihub/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { getSession } from "@/server/session";

const { apiKeys } = schema;
const MAX_ACTIVE_KEYS = 20;

export async function GET() {
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  const keys = await db()
    .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.keyPrefix, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt })
    .from(apiKeys)
    .where(and(eq(apiKeys.account, s.account), isNull(apiKeys.disabledAt)))
    .orderBy(desc(apiKeys.createdAt));
  return Response.json({ keys });
}

export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await getSession();
  if (!s) return jsonError(401, "unauthenticated", "請先登入");
  if (s.recoveryPending) return jsonError(403, "recovery_pending", "你的 CAFECA 身分正在恢復中，完成後重新登入才能建立金鑰");

  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 50) return jsonError(400, "invalid_name", "名稱需為 1 到 50 個字");

  const [{ count } = { count: 0 }] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(apiKeys)
    .where(and(eq(apiKeys.account, s.account), isNull(apiKeys.disabledAt)));
  if (count >= MAX_ACTIVE_KEYS) return jsonError(409, "too_many_keys", `最多 ${MAX_ACTIVE_KEYS} 把有效金鑰，請先撤銷不用的金鑰`);

  const k = newApiKey();
  const [row] = await db()
    .insert(apiKeys)
    .values({ account: s.account, name, keyHash: k.hash, keyPrefix: k.prefix })
    .returning({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.keyPrefix, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt });
  // 完整金鑰只在這裡回傳一次，之後無法再取得
  return Response.json({ key: k.key, record: row }, { status: 201 });
}
