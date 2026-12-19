CREATE TABLE "finance_estimates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"context" text,
	"model_id" text NOT NULL,
	"fx_rate_percent" text NOT NULL,
	"fx_reason" text NOT NULL,
	"hw_monthly_usd" text NOT NULL,
	"hw_reason" text NOT NULL,
	"previous" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "finance_estimates_created_idx" ON "finance_estimates" USING btree ("created_at");--> statement-breakpoint
-- Info: (20261219 - Luphia) 估算參數的初始值（估算值，請在後臺依實際帳單修改）
INSERT INTO "settings" ("key", "value") VALUES ('fx_rate_percent', '0.50'), ('fx_base', 'upstream'), ('hw_monthly_usd', '120.00') ON CONFLICT DO NOTHING;
