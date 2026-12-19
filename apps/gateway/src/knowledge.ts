import type { ApiKeyInfo } from "./app";

/** Info: (20261219 - Luphia) 一筆要保存的知識經驗（內容尚未加密） */
export interface KnowledgeEntry {
  key: ApiKeyInfo;
  requestId: string;
  modelId: string;
  format: "chat" | "messages";
  promptTokens: number;
  completionTokens: number;
  preview: string;
  record: Record<string, unknown>;
}

export type SaveKnowledge = (e: KnowledgeEntry) => Promise<void>;

/**
 * Info: (20261219 - Luphia) 只有成功（status ok）的呼叫才保存；金鑰沒有開啟時不做任何事。
 * 保存在背景進行，失敗只記錄日誌，不影響回應與計費。
 */
export function captureKnowledge(save: SaveKnowledge | undefined, e: KnowledgeEntry): void {
  if (!save || !e.key.captureKnowledge) return;
  void save(e).catch((err) => console.error("knowledge save failed", e.requestId, err instanceof Error ? err.message : err));
}
