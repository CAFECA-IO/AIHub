CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account" text NOT NULL,
	"cycle_start" timestamp with time zone NOT NULL,
	"cycle_end" timestamp with time zone NOT NULL,
	"usage_micro" bigint NOT NULL,
	"fee_micro" bigint NOT NULL,
	"due_micro" bigint NOT NULL,
	"status" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"seized_micro" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "collateral_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "fee_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "collateral_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "tier" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "cycle_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_account_users_account_fk" FOREIGN KEY ("account") REFERENCES "public"."users"("account") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoices_account_idx" ON "invoices" USING btree ("account","issued_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_open_uq" ON "invoices" USING btree ("account") WHERE "invoices"."status" = 'open';--> statement-breakpoint
-- 既有的預付餘額轉為保證金；達到最低保證金的帳號從現在開始第一期
UPDATE "users" u
SET "collateral_micro" = GREATEST(0, b.total),
    "cycle_started_at" = CASE WHEN b.total >= 100000000 THEN now() END
FROM (SELECT "account", SUM("amount_micro") AS total FROM "ledger_entries" GROUP BY "account") b
WHERE b."account" = u."account";
