ALTER TYPE "public"."ledger_entry_type" ADD VALUE 'plan_fee';--> statement-breakpoint
CREATE TABLE "knowledge_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account" text,
	"internal_key_id" uuid,
	"api_key_id" uuid,
	"request_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"format" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"preview" "bytea" NOT NULL,
	"payload" "bytea" NOT NULL,
	"bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_items_owner_ck" CHECK (("knowledge_items"."account" is null) <> ("knowledge_items"."internal_key_id" is null))
);
--> statement-breakpoint
CREATE TABLE "plan_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"points_micro" bigint DEFAULT 0 NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"account" text PRIMARY KEY NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"past_due_at" timestamp with time zone,
	"lapsed_at" timestamp with time zone,
	"knowledge_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_account_users_account_fk" FOREIGN KEY ("account") REFERENCES "public"."users"("account") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_internal_key_id_internal_keys_id_fk" FOREIGN KEY ("internal_key_id") REFERENCES "public"."internal_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_charges" ADD CONSTRAINT "plan_charges_account_users_account_fk" FOREIGN KEY ("account") REFERENCES "public"."users"("account") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_account_users_account_fk" FOREIGN KEY ("account") REFERENCES "public"."users"("account") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_items_account_idx" ON "knowledge_items" USING btree ("account","created_at");--> statement-breakpoint
CREATE INDEX "knowledge_items_internal_idx" ON "knowledge_items" USING btree ("internal_key_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_items_request_uq" ON "knowledge_items" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "plan_charges_account_idx" ON "plan_charges" USING btree ("account","created_at");--> statement-breakpoint
CREATE INDEX "plan_charges_created_idx" ON "plan_charges" USING btree ("created_at");--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES ('plan_fee_usd', '20.00') ON CONFLICT DO NOTHING;
