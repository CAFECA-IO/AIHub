ALTER TABLE "models" ADD COLUMN "capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Info: (20261219 - Luphia) 預設能力（只存與預設值不同的欄位）。Anthropic 為 2026-12-12 以真實請求確認；其他供應商依官方文件，啟用前請以真實金鑰核對。
-- Info: (20261219 - Luphia) Claude 5.x 的 Opus／Sonnet／Fable 會自行思考，不接受 tool_choice 為 any 或指定工具
UPDATE "models" SET "capabilities" = '{"toolChoice": "auto", "reasoning": true}'::jsonb
	WHERE "id" IN ('anthropic/claude-fable-5-2','anthropic/claude-opus-5-5','anthropic/claude-sonnet-5-5') AND "capabilities" = '{}'::jsonb;
--> statement-breakpoint
-- Info: (20261219 - Luphia) Kimi K3 一律思考：只能 required，指定工具會被拒絕
UPDATE "models" SET "capabilities" = '{"toolChoice": "required", "reasoning": true}'::jsonb
	WHERE "provider_id" = 'moonshot' AND "upstream_id" LIKE 'kimi-k3%' AND "capabilities" = '{}'::jsonb;
--> statement-breakpoint
UPDATE "models" SET "capabilities" = '{"reasoning": true}'::jsonb
	WHERE "provider_id" IN ('google','openai','xai') AND "capabilities" = '{}'::jsonb;
--> statement-breakpoint
-- Info: (20261219 - Luphia) DeepSeek 與 Qwen 的 OpenAI 相容介面只支援 json_object
UPDATE "models" SET "capabilities" = '{"responseFormat": "json_object"}'::jsonb
	WHERE "provider_id" IN ('deepseek','dashscope') AND "capabilities" = '{}'::jsonb;
