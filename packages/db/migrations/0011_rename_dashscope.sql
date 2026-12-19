-- Info: (20261219 - Luphia) 供應商顯示名稱改為 DashScope（取代 0010 的 Qwen；供應商 id 與模型名稱 dashscope/… 不變）
UPDATE "providers" SET "name" = 'DashScope', "updated_at" = now() WHERE "id" = 'dashscope' AND "name" IN ('Qwen', '阿里雲百煉 DashScope');
