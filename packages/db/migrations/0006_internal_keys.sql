CREATE TABLE "internal_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"note" text,
	"key_hash" text NOT NULL,
	"key_prefix" text NOT NULL,
	"budget_micro" bigint,
	"created_by" text NOT NULL,
	"disabled_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "account" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "internal_key_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "internal_keys_key_hash_uq" ON "internal_keys" USING btree ("key_hash");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_internal_key_id_internal_keys_id_fk" FOREIGN KEY ("internal_key_id") REFERENCES "public"."internal_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "requests_internal_key_created_idx" ON "requests" USING btree ("internal_key_id","created_at") WHERE "requests"."internal_key_id" is not null;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_owner_ck" CHECK (("requests"."account" is null) <> ("requests"."internal_key_id" is null));