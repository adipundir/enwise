import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
export { clientIp, ipBucket, ipSubject } from "@/lib/net/clientIp";

/**
 * Fixed-window rate limiting backed by Postgres (table rate_limit_hits).
 * The app runs as a single instance, so this is simply a shared counter
 * that survives restarts. Each check is one upsert. If the database call
 * fails the request is allowed (fail open) and a warning is logged.
 *
 * Keys are "<rule>:<subject>", where the subject is an account id, an
 * invoice slug or a client IP bucket (IPv4 address, or the IPv6 /64).
 */

export type Rule = {
  /** Stable name, part of the key. */
  name: string;
  /** Allowed units per window. */
  limit: number;
  windowSec: number;
};

export const RULES = {
  // MCP API
  mcpIp: { name: "mcp-ip", limit: 300, windowSec: 60 },
  mcpUser: { name: "mcp-user", limit: 120, windowSec: 60 },
  // Uploads (POST /api/upload and the request_attachment_upload tool)
  uploadIp: { name: "upload-ip", limit: 60, windowSec: 3600 },
  uploadUser: { name: "upload-user", limit: 30, windowSec: 3600 },
  // Invoice email (send_invoice)
  emailUser: { name: "email-user", limit: 20, windowSec: 3600 },
  emailIp: { name: "email-ip", limit: 40, windowSec: 3600 },
  emailRecipientsUser: { name: "email-rcpt-user", limit: 150, windowSec: 86400 },
  // Sign-in / sign-up (OAuth start + callback)
  authIp: { name: "auth-ip", limit: 30, windowSec: 600 },
  // Public wallet-payment routes
  payIntentIp: { name: "pay-intent-ip", limit: 20, windowSec: 600 },
  payIntentSlug: { name: "pay-intent-slug", limit: 30, windowSec: 3600 },
  payConfirmIp: { name: "pay-confirm-ip", limit: 20, windowSec: 600 },
  payConfirmSlug: { name: "pay-confirm-slug", limit: 30, windowSec: 3600 },
} satisfies Record<string, Rule>;

export type LimitCheck = { rule: Rule; subject: string; cost?: number };

export type LimitResult =
  | { ok: true }
  | { ok: false; rule: string; retryAfterSec: number };

/**
 * Count one request (or `cost` units) against every check and report the
 * first one that is over its limit. All checks are counted even if an
 * earlier one fails, so a blocked caller keeps using up its own budget.
 */
export async function rateLimit(checks: LimitCheck[]): Promise<LimitResult> {
  const now = Date.now();
  let blocked: LimitResult = { ok: true };
  for (const c of checks) {
    const windowMs = c.rule.windowSec * 1000;
    const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
    const key = `${c.rule.name}:${c.subject}`;
    const cost = Math.max(1, Math.floor(c.cost ?? 1));
    let count: number;
    try {
      const res = await db.execute<{ count: number }>(sql`
        INSERT INTO rate_limit_hits (key, window_start, count)
        VALUES (${key}, ${windowStart.toISOString()}, ${cost})
        ON CONFLICT (key, window_start)
        DO UPDATE SET count = rate_limit_hits.count + ${cost}
        RETURNING count
      `);
      count = Number(res.rows[0]?.count ?? 0);
    } catch (err) {
      console.warn(`[rate-limit] ${c.rule.name} check failed, allowing:`, (err as Error).message);
      continue;
    }
    if (count > c.rule.limit && blocked.ok) {
      blocked = {
        ok: false,
        rule: c.rule.name,
        retryAfterSec: Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now) / 1000)),
      };
    }
  }
  maybeSweep(now);
  return blocked;
}

let lastSweep = 0;
function maybeSweep(now: number) {
  // Drop finished windows about once an hour. Longest window is one day.
  if (now - lastSweep < 3600_000) return;
  lastSweep = now;
  void db
    .execute(sql`DELETE FROM rate_limit_hits WHERE window_start < now() - interval '2 days'`)
    .catch(() => {});
}

export function tooManyRequests(r: Extract<LimitResult, { ok: false }>): Response {
  return new Response(
    JSON.stringify({ error: "rate limited, try again later", retry_after_seconds: r.retryAfterSec }),
    {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(r.retryAfterSec),
        "cache-control": "no-store",
      },
    },
  );
}
