import { requireAdminApi } from "@/server/admin";
import { jsonError, requireSameOrigin } from "@/server/http";

export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  const s = await requireAdminApi();
  if (s instanceof Response) return s;

  return jsonError(410, "automatic_reports", "Locutus 已改由節點自動回報，請重新整理頁面。");
}
