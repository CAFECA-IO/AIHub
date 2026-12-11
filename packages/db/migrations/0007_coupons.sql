ALTER TYPE "public"."ledger_entry_type" ADD VALUE 'coupon';--> statement-breakpoint
ALTER TYPE "public"."ledger_entry_type" ADD VALUE 'coupon_expire';--> statement-breakpoint
CREATE TABLE "coupon_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid NOT NULL,
	"account" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"used_micro" bigint DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"expired_micro" bigint,
	"expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_grants_used_ck" CHECK ("coupon_grants"."used_micro" >= 0 and "coupon_grants"."used_micro" + coalesce("coupon_grants"."expired_micro", 0) <= "coupon_grants"."amount_micro")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"amount_micro" bigint NOT NULL,
	"max_redemptions" integer,
	"redeem_until" timestamp with time zone,
	"valid_days" integer,
	"expires_at" timestamp with time zone,
	"note" text,
	"created_by" text NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "points_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coupon_grants" ADD CONSTRAINT "coupon_grants_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_grants" ADD CONSTRAINT "coupon_grants_account_users_account_fk" FOREIGN KEY ("account") REFERENCES "public"."users"("account") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_grants_coupon_account_uq" ON "coupon_grants" USING btree ("coupon_id","account");--> statement-breakpoint
CREATE INDEX "coupon_grants_account_idx" ON "coupon_grants" USING btree ("account");--> statement-breakpoint
CREATE INDEX "coupon_grants_expiry_idx" ON "coupon_grants" USING btree ("expires_at") WHERE "coupon_grants"."expired_at" is null and "coupon_grants"."expires_at" is not null;