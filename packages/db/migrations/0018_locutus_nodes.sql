CREATE TABLE "locutus_nodes" (
	"address" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"agent" text,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "locutus_receipts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"request_id" uuid,
	"node_address" text NOT NULL,
	"request_hash" text NOT NULL,
	"model" text NOT NULL,
	"model_sha256" text NOT NULL,
	"prompt_tokens" bigint NOT NULL,
	"output_tokens" bigint NOT NULL,
	"signature" text NOT NULL,
	"valid" boolean NOT NULL,
	"invalid_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "locutus_receipts_job_uq" ON "locutus_receipts" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "locutus_receipts_node_created_idx" ON "locutus_receipts" USING btree ("node_address","created_at");