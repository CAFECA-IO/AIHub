CREATE TABLE "internal_key_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor" text,
	"request_id" uuid,
	"status" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "internal_keys" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "internal_key_events" ADD CONSTRAINT "internal_key_events_key_id_internal_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."internal_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "internal_key_events_key_time_idx" ON "internal_key_events" USING btree ("key_id","created_at");--> statement-breakpoint
CREATE INDEX "internal_key_events_time_idx" ON "internal_key_events" USING btree ("created_at");