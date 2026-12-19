import type { ModelCapabilities } from "./capabilities";

export interface LocutusReport extends Partial<ModelCapabilities> {
  id: string;
  sha256: string;
  formats: string[];
  vision?: boolean;
  context: number | null;
  maxOutputTokens?: number;
  state?: "ready" | "loading" | "unloaded" | "unhealthy" | "expired";
}

interface Source {
  address: string;
  name: string;
  accepting: boolean;
  linkedAt: number;
  models: LocutusReport[];
}

/** Info: (20261219 - Luphia) 同名模型以最早連線且就緒的版本為準，不因佇列滿載而改派不同雜湊。 */
export function locutusSupply(nodes: Source[], enabled: boolean) {
  const groups = new Map<string, { node: Source; model: LocutusReport }[]>();
  for (const node of [...nodes].sort((a, b) => a.linkedAt - b.linkedAt)) {
    for (const model of node.models) {
      const group = groups.get(model.id) ?? [];
      group.push({ node, model });
      groups.set(model.id, group);
    }
  }
  return [...groups].map(([id, sources]) => {
    const test = /^(mock|test|fake)([._:-]|$)/i.test(id);
    const valid = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(id);
    const ready = sources.filter(({ model: m }) => (!m.state || m.state === "ready") && m.formats.includes("openai") && /^[a-f0-9]{64}$/i.test(m.sha256));
    const hash = ready[0]?.model.sha256;
    const same = ready.filter((x) => x.model.sha256 === hash);
    const allowed = enabled && valid && !test ? same.filter((x) => x.node.accepting) : [];
    const specs = (same.length ? same : sources).map((x) => x.model);
    const limit = (key: "context" | "maxOutputTokens") => (specs.every((m) => m[key]) ? Math.min(...specs.map((m) => m[key]!)) : null);
    const all = (key: "tools" | "parallelToolCalls" | "reasoning") => specs.every((m) => m[key] === true);
    const capabilities: ModelCapabilities = {
      tools: all("tools"),
      parallelToolCalls: all("tools") && all("parallelToolCalls"),
      reasoning: all("reasoning"),
      toolChoice: specs.every((m) => m.toolChoice === "any") ? "any" : specs.every((m) => m.toolChoice === "required" || m.toolChoice === "any") ? "required" : "auto",
      responseFormat: specs.every((m) => m.responseFormat === "json_schema")
        ? "json_schema"
        : specs.every((m) => m.responseFormat === "json_schema" || m.responseFormat === "json_object")
          ? "json_object"
          : "none",
    };
    const context = limit("context"),
      maxOutputTokens = limit("maxOutputTokens");
    const revision = JSON.stringify([hash, context, maxOutputTokens, capabilities]);
    return { id, test, valid, sources, hash, conflict: ready.length > same.length, allowed: allowed.map((x) => x.node.address), context, maxOutputTokens, capabilities, revision };
  });
}
