import "dotenv/config";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  // The statements below are fixed SQL with no interpolated values.
  const sql = (strings: TemplateStringsArray) => pool.query(strings.join(""));

  // Required for generated `name_normalized` columns and pg_trgm GIN indexes.
  // Idempotent; safe to run on every migrate.
  await sql`CREATE EXTENSION IF NOT EXISTS unaccent`;
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`;

  // Drizzle's unaccent() call must be IMMUTABLE to be usable in a GENERATED column.
  // The stock unaccent() is STABLE. wrap it so the column definition is accepted.
  // Schema-qualified: pg_restore runs with an empty search_path, and an
  // unqualified call there fails, so clients/products could not be restored.
  await sql`
    CREATE OR REPLACE FUNCTION public.immutable_unaccent(text)
    RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$
  `;

  const db = drizzle({ client: pool });

  console.log("running migrations...");
  await migrate(db, { migrationsFolder: "./lib/db/migrations" });
  console.log("migrations complete");

  // Trigram indexes for fuzzy search on clients.name_normalized and products.name_normalized.
  // Created separately because drizzle-kit doesn't emit GIN + gin_trgm_ops.
  await sql`
    CREATE INDEX IF NOT EXISTS clients_name_trgm_idx
    ON clients USING gin (name_normalized gin_trgm_ops)
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS products_name_trgm_idx
    ON products USING gin (name_normalized gin_trgm_ops)
  `;
  console.log("trigram indexes ensured");
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
