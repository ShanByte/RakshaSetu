import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function assertSafeTestDatabaseUrl(urlStr: string): void {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`Invalid DATABASE_URL_TEST: "${urlStr}"`);
  }

  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  const host = parsed.hostname.toLowerCase();

  if (!dbName.includes("test") && !dbName.includes("scratch") && !host.includes("test") && !host.includes("scratch")) {
    throw new Error(
      `SAFETY VIOLATION: Refusing to run tests against "${urlStr}". Database name or host must contain "test" or "scratch" to prevent corrupting dev/production data.`
    );
  }
}

export async function replayMigrations(databaseUrl: string): Promise<void> {
  assertSafeTestDatabaseUrl(databaseUrl);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    // Drop existing public schema tables for a clean slate
    await client.query(`DROP SCHEMA IF EXISTS "public" CASCADE; CREATE SCHEMA "public";`);

    const repoRoot = path.resolve(__dirname, "../..");
    const migrationFiles = [
      path.join(repoRoot, "backend/prisma/migrations/20260929181140_init/migration.sql"),
      path.join(repoRoot, "backend/prisma/migrations/20260930100000_add_verification_otp/migration.sql"),
      path.join(repoRoot, "backend/prisma/migrations/20260930110000_add_refresh_tokens/migration.sql"),
      path.join(repoRoot, "backend/prisma/migrations/20260930120000_make_group_key_nullable/migration.sql"),
      path.join(repoRoot, "backend/prisma/migrations/20261003000000_gateway_additive/migration.sql")
    ];

    for (const file of migrationFiles) {
      if (!fs.existsSync(file)) {
        throw new Error(`Required migration file not found: ${file}`);
      }
      const sql = fs.readFileSync(file, "utf8");
      await client.query(sql);
    }
  } finally {
    await client.end();
  }
}
