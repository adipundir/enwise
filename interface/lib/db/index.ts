import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set");
}

// One long-lived pool per server process. Postgres runs on the same machine
// (self-hosted), so a TCP pool beats Neon's per-query HTTP driver.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DATABASE_POOL_MAX ?? 10),
  idleTimeoutMillis: 30_000,
});

export const db = drizzle({ client: pool, schema, casing: "snake_case" });

export { schema };
