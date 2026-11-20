import { requireSameOrigin } from "@/server/http";
import { destroySession } from "@/server/session";

export async function POST(req: Request) {
  const bad = requireSameOrigin(req);
  if (bad) return bad;
  await destroySession();
  return Response.json({ ok: true });
}
