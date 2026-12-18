-- Bind on-chain payments to a specific invoice.
--
-- payment_intents: created by the share page when the payer clicks Pay.
-- confirm-payment only accepts a stablecoin Transfer that matches an intent
-- exactly (chain, token, recipient, payer, exact amount incl. a random
-- sub-cent reference) and was mined inside the intent's time window.
--
-- invoice_payments.tx_hash is normalised to lowercase and pinned there with
-- a CHECK, so the existing unique index on (chain_id, tx_hash) also covers
-- hashes resubmitted in a different letter case. If two existing rows differ
-- only by case the UPDATE fails on that unique index and the migration
-- aborts (nothing is applied); that would mean one transaction was already
-- credited to two invoices and needs a manual look before deploying.
--
-- Additive for the app: old code ignores the new table and column. Run
-- BEFORE deploying the code (new code selects intent_id).

CREATE TABLE IF NOT EXISTS "payment_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"recipient_address" text NOT NULL,
	"payer_address" text NOT NULL,
	"amount_units" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_tx_hash" text,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "payment_intents_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_intents_invoice_idx" ON "payment_intents" USING btree ("invoice_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_intents_consumed_tx_idx" ON "payment_intents" USING btree ("chain_id","consumed_tx_hash") WHERE "payment_intents"."consumed_tx_hash" is not null;
--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN IF NOT EXISTS "intent_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_intent_id_payment_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."payment_intents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
UPDATE "invoice_payments" SET "tx_hash" = lower("tx_hash") WHERE "tx_hash" <> lower("tx_hash");
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_tx_hash_lower" CHECK ("tx_hash" = lower("tx_hash"));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
