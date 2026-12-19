import { ConfigError, publicOrigin } from "./env";

export const jsonError = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

/**
 * Info: (20261219 - Luphia) 會改變狀態的請求必須來自 AIHub 自己的頁面（Origin 標頭等於對外 origin）。
 * 搭配 SameSite=Lax 的 cookie 防止跨站請求偽造。
 */
export function requireSameOrigin(req: Request): Response | null {
  try {
    if (req.headers.get("origin") === publicOrigin()) return null;
    return jsonError(403, "bad_origin", "請求來源不符");
  } catch (e) {
    if (e instanceof ConfigError) return jsonError(500, "not_configured", e.message);
    throw e;
  }
}
