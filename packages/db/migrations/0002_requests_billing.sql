ALTER TABLE "model_prices" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "models" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "provider_keys" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "model_prices" CASCADE;--> statement-breakpoint
DROP TABLE "models" CASCADE;--> statement-breakpoint
DROP TABLE "provider_keys" CASCADE;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "stream" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "cache_read_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "cache_write_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "reserve_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "upstream_id" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "requests_api_key_idx" ON "requests" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "requests_pending_idx" ON "requests" USING btree ("created_at") WHERE "requests"."status" = 'pending';