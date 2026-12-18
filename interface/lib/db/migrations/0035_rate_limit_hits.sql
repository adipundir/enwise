-- Fixed-window rate-limit counters used by lib/rateLimit.ts (sign-in,
-- MCP API, uploads, invoice email, public wallet-payment routes).
-- New table only; safe to run before or after deploying the code (the
-- limiter fails open if the table is missing).

CREATE TABLE IF NOT EXISTS "rate_limit_hits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_hits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rate_limit_hits_window_idx" ON "rate_limit_hits" USING btree ("window_start");
