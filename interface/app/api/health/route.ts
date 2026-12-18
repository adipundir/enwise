import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Uptime probe: 200 when the app can reach Postgres, 503 when it can't.
 * Deliberately says nothing else (no config echo, version or timings).
 */
export async function GET(): Promise<Response> {
  let dbOk = false;
  try {
    await db.execute(sql`select 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return Response.json(
    { ok: dbOk, db_ok: dbOk },
    { status: dbOk ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
