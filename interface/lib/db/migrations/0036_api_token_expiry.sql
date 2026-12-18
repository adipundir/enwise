-- API keys can expire. New keys get expires_at = created + 365 days.
-- Existing rows keep NULL (no expiry) so keys already configured in
-- agents keep working until the user rotates them from the dashboard.
-- Run BEFORE deploying the code (new code selects/filters expires_at).

ALTER TABLE "api_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
