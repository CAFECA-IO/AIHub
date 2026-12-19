import { SecretKeyError, gatewayInternalToken } from "@aihub/auth";

/** Info: (20261219 - Luphia) 閘道的集線器回報的一個已連線節點 */
export interface HubNode {
  address: string;
  name: string;
  agent: string | null;
  slots: number;
  inFlight: number;
  accepting: boolean;
  models: { id: string; sha256: string; vision: boolean; formats: string[]; context: number | null }[];
  linkedAt: number;
  invalidReceipts: number;
}

export type HubStatus = { ok: true; nodes: HubNode[] } | { ok: false; reason: string };

async function gateway(path: string, init?: RequestInit): Promise<Response> {
  const base = process.env.GATEWAY_URL ?? "http://gateway:8080";
  return fetch(`${base}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), authorization: `Bearer ${gatewayInternalToken(process.env.AIHUB_SECRET_KEY)}` },
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  });
}

/** Info: (20261219 - Luphia) 目前連在集線器上的節點。閘道連不上或主金鑰沒設定時回報原因，頁面仍可顯示登錄資料。 */
export async function hubStatus(): Promise<HubStatus> {
  try {
    const r = await gateway("/internal/locutus/status");
    if (!r.ok) return { ok: false, reason: `閘道回應 HTTP ${r.status}` };
    const j = (await r.json()) as { nodes?: HubNode[] };
    return { ok: true, nodes: Array.isArray(j.nodes) ? j.nodes : [] };
  } catch (e) {
    return { ok: false, reason: (e as Error).name === "TimeoutError" ? "閘道沒有回應" : e instanceof SecretKeyError ? e.message : "無法連線到閘道" };
  }
}

/** Info: (20261219 - Luphia) 請集線器切斷一個節點（停用時）；失敗不擋住停用，節點下次重連時會被拒絕 */
export async function hubDisconnect(address: string): Promise<boolean> {
  try {
    const r = await gateway("/internal/locutus/disconnect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
    return r.ok && Boolean(((await r.json()) as { disconnected?: boolean }).disconnected);
  } catch {
    return false;
  }
}

/** Info: (20261219 - Luphia) 同步模型時接受的模型代號：會成為對外名稱 locutus/<id> 的一部分 */
export const SYNCABLE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
/** Info: (20261219 - Luphia) 同步建立的模型預設的輸出上限（PLAN 18.5） */
export const LOCUTUS_MAX_OUTPUT_TOKENS = 65_536;
