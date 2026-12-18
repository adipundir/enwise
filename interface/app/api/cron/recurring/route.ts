import { createHash, timingSafeEqual } from "node:crypto";
import { runDueNow } from "@/lib/recurring";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Daily recurring-invoice run. Called at 09:00 UTC by the `cron` service in
 * the self-hosted compose stack with `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return json(503, {
      ok: false,
      error: "CRON_SECRET is not configured on this server.",
    });
  }

  const authHeader = req.headers.get("authorization") ?? "";
  const presented = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  if (!secretMatches(presented, expected)) {
    return json(401, { ok: false, error: "unauthorized" });
  }

  const results = await runDueNow();
  const summary = {
    ok: true,
    processed: results.length,
    generated: results.filter((r) => r.status === "generated").length,
    auto_sent: results.filter((r) => r.status === "auto_sent").length,
    send_failed: results.filter((r) => r.status === "send_failed").length,
    errors: results.filter((r) => r.status === "error").length,
    results,
  };
  return json(200, summary);
}

/** Constant-time compare (hash both sides so lengths always match). */
function secretMatches(presented: string, expected: string): boolean {
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}
