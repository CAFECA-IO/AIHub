CREATE TABLE "catalog_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"target" text NOT NULL,
	"action" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "models" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"upstream_id" text NOT NULL,
	"name" text NOT NULL,
	"context_window" integer,
	"max_output_tokens" integer,
	"prices" jsonb NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "providers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text NOT NULL,
	"max_tokens_param" text DEFAULT 'max_tokens' NOT NULL,
	"key_cipher" text,
	"key_last4" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"checked_at" timestamp with time zone,
	"check_ok" boolean,
	"check_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "models" ADD CONSTRAINT "models_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_events_created_idx" ON "catalog_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "models_provider_idx" ON "models" USING btree ("provider_id");--> statement-breakpoint
-- Info: (20261219 - Luphia) 七家上游供應商；金鑰與啟用狀態之後在後臺設定。Anthropic 維持啟用（沿用 ANTHROPIC_API_KEY）。
INSERT INTO "providers" ("id","name","kind","base_url","max_tokens_param","enabled","sort") VALUES
	('anthropic','Anthropic','anthropic','https://api.anthropic.com','max_tokens',true,0),
	('openai','OpenAI','openai','https://api.openai.com/v1','max_completion_tokens',false,10),
	('google','Google Gemini','openai','https://generativelanguage.googleapis.com/v1beta/openai','max_completion_tokens',false,20),
	('xai','xAI Grok','openai','https://api.x.ai/v1','max_completion_tokens',false,30),
	('deepseek','DeepSeek','openai','https://api.deepseek.com','max_tokens',false,40),
	('dashscope','阿里雲百煉 DashScope','openai','https://dashscope-intl.aliyuncs.com/compatible-mode/v1','max_tokens',false,50),
	('moonshot','Moonshot Kimi','openai','https://api.moonshot.ai/v1','max_tokens',false,60);
--> statement-breakpoint
-- Info: (20261219 - Luphia) 模型與上游原價（美元／百萬 token）。Anthropic 以外的模型預設停用，核對牌價後再於後臺啟用。
INSERT INTO "models" ("id","provider_id","upstream_id","name","context_window","max_output_tokens","prices","enabled","sort","note") VALUES
	('anthropic/claude-fable-5-2','anthropic','claude-fable-5-2','Claude Fable 5.2',1000000,128000,'[{"minPromptTokens": 0, "input": "8", "output": "40", "cacheRead": "0.20", "cacheWrite5m": "10", "cacheWrite1h": "16"}]'::jsonb,true,0,'platform.claude.com 定價頁，2026-11-22 核對'),
	('anthropic/claude-opus-5-5','anthropic','claude-opus-5-5','Claude Opus 5.5',1000000,128000,'[{"minPromptTokens": 0, "input": "4", "output": "20", "cacheRead": "0.20", "cacheWrite5m": "5", "cacheWrite1h": "8"}]'::jsonb,true,10,'platform.claude.com 定價頁，2026-11-22 核對'),
	('anthropic/claude-sonnet-5-5','anthropic','claude-sonnet-5-5','Claude Sonnet 5.5',1000000,128000,'[{"minPromptTokens": 0, "input": "2", "output": "10", "cacheRead": "0.10", "cacheWrite5m": "2.50", "cacheWrite1h": "4"}]'::jsonb,true,20,'platform.claude.com 定價頁，2026-11-22 核對'),
	('anthropic/claude-haiku-5-5','anthropic','claude-haiku-5-5','Claude Haiku 5.5',1000000,128000,'[{"minPromptTokens": 0, "input": "0.10", "output": "0.50", "cacheRead": "0.01", "cacheWrite5m": "0.125", "cacheWrite1h": "0.20"}, {"minPromptTokens": 100001, "input": "0.50", "output": "2.50", "cacheRead": "0.05", "cacheWrite5m": "0.625", "cacheWrite1h": "1"}]'::jsonb,true,30,'platform.claude.com 定價頁，2026-11-22 核對；提示超過 100,000 token 整個請求改用較高單價'),
	('openai/gpt-6.2-astra','openai','gpt-6.2-astra','GPT-6.2 Astra',NULL,NULL,'[{"minPromptTokens": 0, "input": "8", "output": "40", "cacheRead": "0.40", "cacheWrite5m": "10", "cacheWrite1h": "20"}, {"minPromptTokens": 272001, "input": "16", "output": "60", "cacheRead": "0.80", "cacheWrite5m": "20", "cacheWrite1h": "40"}]'::jsonb,false,40,'developers.openai.com 定價頁（Standard），2026-12-10 查詢；提示超過 272K token 改用長提示價。快取寫入以 30 分鐘／12 小時價登錄'),
	('openai/gpt-6.2-sol','openai','gpt-6.2-sol','GPT-6.2 Sol',NULL,NULL,'[{"minPromptTokens": 0, "input": "2", "output": "10", "cacheRead": "0.10", "cacheWrite5m": "2.50", "cacheWrite1h": "5"}, {"minPromptTokens": 272001, "input": "4", "output": "15", "cacheRead": "0.20", "cacheWrite5m": "5", "cacheWrite1h": "10"}]'::jsonb,false,50,'developers.openai.com 定價頁（Standard），2026-12-10 查詢；提示超過 272K token 改用長提示價。快取寫入以 30 分鐘／12 小時價登錄'),
	('openai/gpt-6.1-terra','openai','gpt-6.1-terra','GPT-6.1 Terra',NULL,NULL,'[{"minPromptTokens": 0, "input": "1", "output": "5", "cacheRead": "0.05", "cacheWrite5m": "1.25", "cacheWrite1h": "2.50"}, {"minPromptTokens": 272001, "input": "2", "output": "7.50", "cacheRead": "0.10", "cacheWrite5m": "2.50", "cacheWrite1h": "5"}]'::jsonb,false,60,'developers.openai.com 定價頁（Standard），2026-12-10 查詢；提示超過 272K token 改用長提示價。快取寫入以 30 分鐘／12 小時價登錄'),
	('openai/gpt-6-luna','openai','gpt-6-luna','GPT-6 Luna',NULL,NULL,'[{"minPromptTokens": 0, "input": "0.10", "output": "0.50", "cacheRead": "0.01", "cacheWrite5m": "0.125", "cacheWrite1h": "0.25"}, {"minPromptTokens": 272001, "input": "0.20", "output": "0.75", "cacheRead": "0.02", "cacheWrite5m": "0.25", "cacheWrite1h": "0.50"}]'::jsonb,false,70,'developers.openai.com 定價頁（Standard），2026-12-10 查詢；提示超過 272K token 改用長提示價。快取寫入以 30 分鐘／12 小時價登錄'),
	('google/gemini-4-argon','google','gemini-4-argon','Gemini 4 Argon',NULL,NULL,'[{"minPromptTokens": 0, "input": "4", "output": "20", "cacheRead": "0.20", "cacheWrite5m": "4", "cacheWrite1h": "4"}]'::jsonb,false,80,'ai.google.dev 定價頁（Standard），2026-10-28 的頁面存檔；所列為 2026-12-01 起的價格，啟用前請核對'),
	('google/gemini-3.8-flash','google','gemini-3.8-flash','Gemini 3.8 Flash',NULL,NULL,'[{"minPromptTokens": 0, "input": "0.75", "output": "3.75", "cacheRead": "0.075", "cacheWrite5m": "0.75", "cacheWrite1h": "0.75"}]'::jsonb,false,90,'ai.google.dev 定價頁（Standard），2026-10-28 的頁面存檔；優惠價到 2026-12-31，2027-01-01 起為 1.50／7.50／0.15'),
	('google/gemini-3.5-flash-lite','google','gemini-3.5-flash-lite','Gemini 3.5 Flash-Lite',NULL,NULL,'[{"minPromptTokens": 0, "input": "0.30", "output": "2.50", "cacheRead": "0.03", "cacheWrite5m": "0.30", "cacheWrite1h": "0.30"}]'::jsonb,false,100,'ai.google.dev 定價頁（Standard），2026-10-28 的頁面存檔'),
	('xai/grok-4.7','xai','grok-4.7','Grok 4.7',500000,NULL,'[{"minPromptTokens": 0, "input": "2", "output": "6", "cacheRead": "0.50", "cacheWrite5m": "2", "cacheWrite1h": "2"}, {"minPromptTokens": 200000, "input": "4", "output": "12", "cacheRead": "1", "cacheWrite5m": "4", "cacheWrite1h": "4"}]'::jsonb,false,110,'docs.x.ai 定價頁，2026-12-11 查詢；提示達 200K token 整個請求改用長提示價'),
	('xai/grok-4.3','xai','grok-4.3','Grok 4.3',1000000,NULL,'[{"minPromptTokens": 0, "input": "1.25", "output": "2.50", "cacheRead": "0.20", "cacheWrite5m": "1.25", "cacheWrite1h": "1.25"}, {"minPromptTokens": 200000, "input": "2.50", "output": "5", "cacheRead": "0.40", "cacheWrite5m": "2.50", "cacheWrite1h": "2.50"}]'::jsonb,false,120,'docs.x.ai 定價頁，2026-12-11 查詢；提示達 200K token 整個請求改用長提示價'),
	('deepseek/deepseek-v4-pro','deepseek','deepseek-v4-pro','DeepSeek V4 Pro',1000000,384000,'[{"minPromptTokens": 0, "input": "1.32", "output": "3.96", "cacheRead": "0.044", "cacheWrite5m": "1.32", "cacheWrite1h": "1.32"}]'::jsonb,false,130,'api-docs.deepseek.com 定價頁，2026-12-10 查詢。上游分尖峰／離峰（離峰半價），這裡登錄尖峰價'),
	('deepseek/deepseek-flash','deepseek','deepseek-flash','DeepSeek V4.1 Flash',1000000,384000,'[{"minPromptTokens": 0, "input": "0.30", "output": "1.20", "cacheRead": "0.006", "cacheWrite5m": "0.30", "cacheWrite1h": "0.30"}]'::jsonb,false,140,'api-docs.deepseek.com 定價頁，2026-12-10 查詢。上游分尖峰／離峰（離峰半價），這裡登錄尖峰價'),
	('dashscope/qwen4-max','dashscope','qwen4-max','Qwen4 Max',1000000,NULL,'[{"minPromptTokens": 0, "input": "1.50", "output": "4.50", "cacheRead": "0.15", "cacheWrite5m": "1.50", "cacheWrite1h": "1.50"}]'::jsonb,false,150,'alibabacloud.com Model Studio 定價頁（International），2026-12-11 查詢；快取命中以輸入價 10% 登錄'),
	('dashscope/qwen3.8-max','dashscope','qwen3.8-max','Qwen3.8 Max',1000000,NULL,'[{"minPromptTokens": 0, "input": "2", "output": "6", "cacheRead": "0.20", "cacheWrite5m": "2", "cacheWrite1h": "2"}]'::jsonb,false,160,'alibabacloud.com Model Studio 定價頁（International），2026-12-11 查詢；快取命中以輸入價 10% 登錄'),
	('dashscope/qwen3.8-flash','dashscope','qwen3.8-flash','Qwen3.8 Flash',1000000,NULL,'[{"minPromptTokens": 0, "input": "0.15", "output": "0.47", "cacheRead": "0.015", "cacheWrite5m": "0.15", "cacheWrite1h": "0.15"}]'::jsonb,false,170,'alibabacloud.com Model Studio 定價頁（International），2026-12-11 查詢；快取命中以輸入價 10% 登錄'),
	('moonshot/kimi-k3.1-pro','moonshot','kimi-k3.1-pro','Kimi K3.1 Pro',1000000,NULL,'[{"minPromptTokens": 0, "input": "2", "output": "10", "cacheRead": "0.20", "cacheWrite5m": "2", "cacheWrite1h": "2"}]'::jsonb,false,180,'第三方整理的 Moonshot 牌價（2026-11），模型代號與價格需到 platform.kimi.ai 核對'),
	('moonshot/kimi-k3','moonshot','kimi-k3','Kimi K3',1000000,NULL,'[{"minPromptTokens": 0, "input": "3", "output": "15", "cacheRead": "0.30", "cacheWrite5m": "3", "cacheWrite1h": "3"}]'::jsonb,false,190,'第三方整理的 Moonshot 牌價（2026-11），模型代號與價格需到 platform.kimi.ai 核對');
