import { locutusSupply, type LocutusReport } from "@aihub/providers";
import { listLocutusNodes } from "@aihub/db";
import { db } from "./db";
import { fmtTime } from "./cluster";
import { SecretKeyError, gatewayInternalToken } from "@aihub/auth";

/** Info: (20261219 - Luphia) 閘道的集線器回報的一個已連線節點 */
export interface HubNode {
  address: string;
  name: string;
  agent: string | null;
  slots: number;
  inFlight: number;
  accepting: boolean;
  models: LocutusReport[];
  reportedAt?: number | null;
  linkedAt: number;
  invalidReceipts: number;
}

type NodeEvent = { at: number; address: string; message: string };
export type HubStatus = { ok: true; nodes: HubNode[]; events: NodeEvent[] } | { ok: false; reason: string };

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
    const j = (await r.json()) as { nodes?: HubNode[]; events?: NodeEvent[] };
    if (!Array.isArray(j.nodes)) return { ok: false, reason: "閘道狀態格式錯誤" };
    return { ok: true, nodes: j.nodes, events: j.events ?? [] };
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

export async function liveSupply(enabled: boolean, registered = listLocutusNodes(db())) {
  const [nodes, hub] = await Promise.all([registered, hubStatus()]);
  const online = new Map(hub.ok ? hub.nodes.map((n) => [n.address, n]) : []);
  const linked = nodes.flatMap((n) => {
    const live = online.get(n.address);
    return n.enabled && live ? [{ ...live, name: n.name }] : [];
  });
  const supply = locutusSupply(linked, enabled);
  const available = supply.filter((m) => m.allowed.length);
  const total = (fn: (n: HubNode) => number) => linked.reduce((sum, n) => sum + fn(n), 0);
  const metrics = [
    ["可接單模型", String(available.length), "僅限內部金鑰"],
    ["連線節點", linked.length + " / " + nodes.length, "已連線 / 已登錄"],
    ["執行中 / 槽位", total((n) => Math.min(n.inFlight, n.slots)) + " / " + total((n) => n.slots), "執行中請求"],
    ["排隊 / 上限", total((n) => Math.max(0, n.inFlight - n.slots)) + " / " + linked.length * 3, "新請求依序派送"],
  ] as const;
  const reason = !hub.ok
    ? hub.reason + "，無法確認即時供應。"
    : !enabled
      ? "全域派送已暫停，既有工作可繼續完成。"
      : !nodes.length
        ? "尚未登錄自營節點。"
        : !linked.length
          ? "目前沒有已授權的節點連線。"
          : !available.length
            ? "目前沒有可接單模型，請查看節點回報與排隊狀態。"
            : "";
  return { hub, linked, online, supply, available, metrics, reason, updatedAt: fmtTime(new Date()) };
}
export type LiveSupply = Awaited<ReturnType<typeof liveSupply>>;
