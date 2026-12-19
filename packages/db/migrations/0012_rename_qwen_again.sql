-- Info: (20261219 - Luphia) 供應商顯示名稱定為 Qwen（服務名稱 QwenCloud）；供應商 id、上游網址與模型名稱 dashscope/… 不變
UPDATE "providers" SET "name" = 'Qwen', "updated_at" = now() WHERE "id" = 'dashscope' AND "name" IN ('DashScope', '阿里雲百煉 DashScope');
