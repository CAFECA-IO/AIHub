CREATE TABLE "chain_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vaults" ALTER COLUMN "vault_address" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ALTER COLUMN "usdt_token_account" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ALTER COLUMN "usdc_token_account" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ALTER COLUMN "opened_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "vaults" ALTER COLUMN "opened_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "symbol" text NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ADD COLUMN "requested_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ADD COLUMN "pending_usdt_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ADD COLUMN "pending_usdc_micro" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "vaults" ADD COLUMN "checked_at" timestamp with time zone;