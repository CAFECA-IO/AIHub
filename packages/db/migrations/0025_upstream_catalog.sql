ALTER TABLE "models" ADD COLUMN "lifecycle" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "deprecated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "retires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "upstream_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "missing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "reference_prices" jsonb;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "spec_sources" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "probe" jsonb;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "probed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "sync_ok" boolean;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "sync_message" text;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "sync_source" text;