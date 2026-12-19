-- Info: (20261219 - Luphia) 供應商顯示名稱改為 Qwen（供應商 id 與模型名稱 dashscope/… 不變，避免影響既有的呼叫）
UPDATE "providers" SET "name" = 'Qwen', "updated_at" = now() WHERE "id" = 'dashscope' AND "name" = '阿里雲百煉 DashScope';
