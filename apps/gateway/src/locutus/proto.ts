/**
 * Info: (20261219 - Luphia) Locutus 平台連線 `borg-locutus-link/1` 的訊框與簽章文字（Borg `docs/spec/locutus-platform-link.md`）。
 * 節點端的實作在 Borg 的 `crates/borg-locutus/src/link.rs`；這裡的文字格式必須與它逐字相同。
 */
import { LOCUTUS_QUEUE_LIMIT, locutusIssues, locutusStages, type LocutusReport } from "@aihub/providers";
import { createHash } from "node:crypto";

export const LINK_DOMAIN = "borg-locutus-link/1";
export const RECEIPT_DOMAIN = "borg-locutus-receipt/1";
export const LINK_VERSION = 1;
/** Info: (20261219 - Luphia) 只派送這兩種路徑（相對於節點後端的根位址） */
export const PATHS = ["chat/completions", "messages"] as const;
export type LinkPath = (typeof PATHS)[number];
/** Info: (20261219 - Luphia) 進行中的請求超過 slots + QUEUE 時不再派給那個節點 */
export const QUEUE = LOCUTUS_QUEUE_LIMIT;
/** Info: (20261219 - Luphia) hello 的 ts 與集線器時間最多相差幾秒 */
export const MAX_SKEW_S = 120;

export type LinkFormat = "openai" | "anthropic";
export const formatOf = (path: LinkPath): LinkFormat => (path === "messages" ? "anthropic" : "openai");

/** Info: (20261219 - Luphia) 節點在 hello 宣告的模型 */
export interface NodeModel extends LocutusReport {
  formats: LinkFormat[];
}

export interface Hello {
  address: string;
  ts: number;
  sig: string;
  agent: string | null;
  slots: number;
  models: NodeModel[];
  reports?: boolean;
  tokenize?: boolean;
}

export interface Receipt {
  id: string;
  request: string;
  model: string;
  model_sha256: string;
  prompt: number;
  output: number;
  address: string;
  sig: string;
}

/** Info: (20261219 - Luphia) hello 簽署的文字（EIP-191 personal_sign） */
export function helloMessage(hub: string, nonce: string, address: string, ts: number): string {
  return `${LINK_DOMAIN}\nhub:${hub}\nnonce:${nonce}\naddress:${address.toLowerCase()}\nts:${ts}`;
}

/** Info: (20261219 - Luphia) 收據簽署的文字（EIP-191 personal_sign） */
export function receiptMessage(r: Pick<Receipt, "id" | "request" | "model" | "model_sha256" | "prompt" | "output" | "address">): string {
  return `${RECEIPT_DOMAIN}\nid:${r.id}\nrequest:${r.request}\nmodel:${r.model}\nmodel_sha256:${r.model_sha256}\nprompt:${r.prompt}\noutput:${r.output}\naddress:${r.address.toLowerCase()}`;
}

/** Info: (20261219 - Luphia) 收據的請求雜湊：派單 body 原文（UTF-8）的 sha256 */
export const requestHash = (body: string): string => createHash("sha256").update(body, "utf8").digest("hex");

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Info: (20261219 - Luphia) 解析 hello；格式不對時回傳原因（英文，會送回節點） */
export function parseHello(v: Record<string, unknown>): Hello | string {
  if (v.v !== LINK_VERSION) return `unsupported protocol version ${JSON.stringify(v.v)}`;
  if (typeof v.address !== "string" || !ADDRESS.test(v.address)) return "address must be a 0x-prefixed 20-byte hex string";
  if (!isCount(v.ts)) return "ts must be a unix time in seconds";
  if (typeof v.sig !== "string" || !SIGNATURE.test(v.sig)) return "sig must be a 65-byte hex signature";
  const slots = v.slots === undefined ? 1 : v.slots;
  if (!isCount(slots) || slots < 1 || slots > 256) return "slots must be an integer between 1 and 256";
  if (!Array.isArray(v.models) || v.models.length === 0 || v.models.length > 64) return "models must list 1 to 64 models";
  const models = parseModels(v.models);
  if (typeof models === "string") return models;
  return { address: v.address.toLowerCase(), ts: v.ts, sig: v.sig, agent: isText(v.agent, 100) ? v.agent : null, slots, models, reports: v.reports === true, tokenize: v.reports === true && v.tokenize === true };
}

export function parseModels(raw: unknown, report = false): NodeModel[] | string {
  if (!Array.isArray(raw) || raw.length > 64) return "invalid model list";
  const models: NodeModel[] = [];
  for (const m of raw as unknown[]) {
    if (typeof m !== "object" || m === null) return "each model must be an object";
    const o = m as Record<string, unknown>;
    if (!isText(o.id, 200)) return "model id is missing";
    if (typeof o.sha256 !== "string" || o.sha256.length > 128) return `model ${o.id}: sha256 is missing`;
    if (!Array.isArray(o.formats)) return `model ${o.id}: formats is missing`;
    const formats = [...new Set(o.formats.filter((f): f is LinkFormat => f === "openai" || f === "anthropic"))];
    if (formats.length === 0) return `model ${o.id}: no supported format (openai, anthropic)`;
    if (models.some((x) => x.id === o.id)) return `model ${o.id} is listed twice`;
    const model: NodeModel = { id: o.id, sha256: o.sha256, formats, context: isCount(o.context) && o.context > 0 ? o.context : null };
    if (report || o.state !== undefined) {
      if (o.state !== "ready" && o.state !== "loading" && o.state !== "unhealthy" && o.state !== "unloaded") return "invalid model state";
      model.state = o.state;
      if (o.startup !== undefined) {
        if (o.state !== "loading" || typeof o.startup !== "string" || !Object.hasOwn(locutusStages, o.startup)) return "invalid startup phase";
        model.startup = o.startup as keyof typeof locutusStages;
      }
      if (typeof o.engineVersion === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(o.engineVersion)) model.engineVersion = o.engineVersion;
      if (o.engine !== undefined) {
        if (o.engine !== "healthy" && o.engine !== "unhealthy") return "invalid engine state";
        model.engine = o.engine;
      }
      if (o.issue !== undefined) {
        if (typeof o.issue !== "string" || !Object.hasOwn(locutusIssues, o.issue)) return "invalid model issue";
        model.issue = o.issue as keyof typeof locutusIssues;
      }
    }
    for (const key of ["tools", "parallelToolCalls", "reasoning", "preserveReasoning", "vision"] as const) {
      if (typeof o[key] === "boolean") model[key] = o[key];
    }
    if (o.toolChoice === "any" || o.toolChoice === "required" || o.toolChoice === "auto") model.toolChoice = o.toolChoice;
    if (o.responseFormat === "json_schema" || o.responseFormat === "json_object" || o.responseFormat === "none") model.responseFormat = o.responseFormat;
    if (isCount(o.maxOutputTokens) && o.maxOutputTokens > 0) model.maxOutputTokens = Math.min(o.maxOutputTokens, model.context ?? Infinity);
    models.push(model);
  }
  return models;
}

/** Info: (20261219 - Luphia) 解析收據的欄位；格式不對回傳 null */
export function parseReceipt(v: unknown): Receipt | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!isText(o.id, 100) || !isText(o.request, 64) || !isText(o.model, 200) || typeof o.model_sha256 !== "string" || o.model_sha256.length > 128) return null;
  if (!isCount(o.prompt) || !isCount(o.output)) return null;
  if (typeof o.address !== "string" || !ADDRESS.test(o.address) || typeof o.sig !== "string" || !SIGNATURE.test(o.sig)) return null;
  return { id: o.id, request: o.request, model: o.model, model_sha256: o.model_sha256, prompt: o.prompt, output: o.output, address: o.address.toLowerCase(), sig: o.sig };
}
