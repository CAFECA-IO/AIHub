-- Info: (20261219 - Luphia) 改收 BorgChain 的 BOLT：入金紀錄改為通用欄位。既有的列是 Solana devnet 的 USDC 測試紀錄，原樣保留。
ALTER TABLE "deposits" RENAME COLUMN "mint" TO "contract";--> statement-breakpoint
ALTER TABLE "deposits" RENAME COLUMN "tx_signature" TO "tx_hash";--> statement-breakpoint
ALTER TABLE "deposits" RENAME COLUMN "event_index" TO "log_index";--> statement-breakpoint
ALTER TABLE "deposits" RENAME COLUMN "slot" TO "block_number";--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "chain" text;--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "amount_raw" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "rate_micro" numeric(78, 0);--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "payer" text;--> statement-breakpoint
ALTER TABLE "deposits" ADD COLUMN "seq" bigint;--> statement-breakpoint
-- Info: (20261219 - Luphia) USDC 是 6 位小數：鏈上的最小單位等於 micro-USD，1 USDC 折合 1,000,000 micro-USD
UPDATE "deposits" SET "chain" = 'solana:devnet', "amount_raw" = "gross_micro", "rate_micro" = 1000000;--> statement-breakpoint
ALTER TABLE "deposits" ALTER COLUMN "chain" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "deposits" ALTER COLUMN "amount_raw" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "deposits" ALTER COLUMN "rate_micro" SET NOT NULL;--> statement-breakpoint
DROP INDEX "deposits_tx_event_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "deposits_event_uq" ON "deposits" USING btree ("chain","contract","tx_hash","log_index");--> statement-breakpoint
-- Info: (20261219 - Luphia) Solana 版 chain-worker 的游標與設定快照不再使用；留著會讓主控台顯示已失效的入金資訊
DELETE FROM "chain_state" WHERE "key" IN ('deposit_cursor', 'deposit_program', 'deposit_config');
