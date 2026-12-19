import { newInternalKey } from "@aihub/auth";
import { createInternalKey } from "@aihub/db";
import { logAdminAction, requireAdminApi } from "@/server/admin";
import { db } from "@/server/db";
import { jsonError, requireSameOrigin } from "@/server/http";
import { optionalUsd } from "@/server/money";

/** Info: (20261219 - Luphia) 建立內部服務金鑰。完整金鑰只在這個回應出現一次。 */
export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  const body = (await req.json().catch(() => null)) as { name?: unknown; note?: unknown; budgetUsd?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 60) return jsonError(400, "invalid_name", "服務名稱需為 1 到 60 個字");
  const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim().slice(0, 200) : null;
  const budget = optionalUsd(body?.budgetUsd, "每月預算");
  if (budget !== null && typeof budget === "object") return jsonError(400, "invalid_budget", budget.error);

  const k = newInternalKey();
  const id = await createInternalKey(db(), { name, note, budgetMicro: budget, keyHash: k.hash, keyPrefix: k.prefix, createdBy: s.account });
  logAdminAction(s.account, "create_internal_key", { internalKey: id, name, budgetMicro: budget?.toString() ?? null });
  return Response.json({ id, name, key: k.key }, { status: 201 });
}
