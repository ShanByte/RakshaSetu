import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createDatabasePool } from "../src/db/pool.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function assertSafeTestDatabaseUrl(urlStr: string, label = "Database URL"): void {
  if (!urlStr || typeof urlStr !== "string") {
    throw new Error(`SAFETY VIOLATION: ${label} is missing or empty.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`SAFETY VIOLATION: ${label} is not a valid URL.`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);

  if (!isLoopback) {
    throw new Error(
      `SAFETY VIOLATION: Refusing connection. ${label} host '${host}' is not a local loopback address (127.0.0.1 or localhost). Non-loopback and remote hosts are strictly rejected.`
    );
  }

  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName.includes("test") && !dbName.includes("scratch")) {
    throw new Error(
      `SAFETY VIOLATION: Refusing connection. ${label} database name '${dbName}' must contain 'test' or 'scratch' to prevent accidental operations on non-test databases.`
    );
  }
}

export async function replayMigrations(databaseUrl: string): Promise<void> {
  assertSafeTestDatabaseUrl(databaseUrl, "DATABASE_URL_TEST");

  const migrationUrl = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL_MIGRATION || databaseUrl;
  assertSafeTestDatabaseUrl(migrationUrl, "DATABASE_URL_OWNER");

  const client = new pg.Client({ connectionString: migrationUrl });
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

    let targetRole = process.env.TEST_GATEWAY_ROLE;
    if (!targetRole && migrationUrl !== databaseUrl) {
      try {
        const parsed = new URL(databaseUrl);
        if (parsed.username && parsed.username !== "postgres") {
          targetRole = parsed.username;
        }
      } catch {
        // ignore
      }
    }

    if (targetRole) {
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${targetRole}') THEN
            CREATE ROLE ${targetRole} WITH LOGIN PASSWORD 'gateway_test_secret_pass';
          END IF;
        END
        $$;
      `);

      await client.query(`
        REVOKE ALL ON SCHEMA public FROM ${targetRole};
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${targetRole};
        REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${targetRole};

        GRANT USAGE ON SCHEMA public TO ${targetRole};

        -- Read-only operational tables
        GRANT SELECT (id, status, role) ON TABLE users TO ${targetRole};
        GRANT SELECT (id) ON TABLE groups TO ${targetRole};
        GRANT SELECT (group_id, user_id) ON TABLE group_members TO ${targetRole};
        GRANT SELECT (id, user_id, key_id, public_key, signature) ON TABLE signed_prekeys TO ${targetRole};
        GRANT SELECT (id, user_id, key_id, public_key) ON TABLE one_time_prekeys TO ${targetRole};

        -- Operational messaging tables (STRICTLY NO DELETE! Column-level UPDATE!)
        GRANT SELECT ON TABLE messages TO ${targetRole};
        GRANT INSERT (id, client_msg_id, sender_id, group_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header) ON TABLE messages TO ${targetRole};
        GRANT UPDATE (delivered_at) ON TABLE messages TO ${targetRole};
        REVOKE DELETE ON TABLE messages FROM ${targetRole};

        GRANT SELECT ON TABLE message_deliveries TO ${targetRole};
        GRANT INSERT (message_id, recipient_id) ON TABLE message_deliveries TO ${targetRole};
        GRANT UPDATE (delivered_at) ON TABLE message_deliveries TO ${targetRole};
        REVOKE DELETE ON TABLE message_deliveries FROM ${targetRole};

        GRANT SELECT ON TABLE sender_counters TO ${targetRole};
        GRANT INSERT (sender_id, last_counter) ON TABLE sender_counters TO ${targetRole};
        GRANT UPDATE (last_counter) ON TABLE sender_counters TO ${targetRole};
        REVOKE DELETE ON TABLE sender_counters FROM ${targetRole};

        -- Sequences
        GRANT USAGE, SELECT ON SEQUENCE messages_seq_seq TO ${targetRole};

        -- Strictly deny unrelated tables and schema creation
        REVOKE ALL ON TABLE verification_requests, refresh_tokens, audit_log FROM ${targetRole};
        REVOKE CREATE ON SCHEMA public FROM ${targetRole};
      `);
    }
  } finally {
    await client.end();
  }
}

export function getTestPools(): { gatewayPool: pg.Pool; fixturePool: pg.Pool } {
  const gatewayUrl =
    process.env.DATABASE_URL_TEST || "postgresql://postgres:postgres@localhost:5432/raksha_setu_test";
  const ownerUrl =
    process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL_MIGRATION || gatewayUrl;
  assertSafeTestDatabaseUrl(gatewayUrl, "DATABASE_URL_TEST");
  assertSafeTestDatabaseUrl(ownerUrl, "DATABASE_URL_OWNER");

  const gatewayPool = createDatabasePool(gatewayUrl, 10);
  const fixturePool = createDatabasePool(ownerUrl, 10);

  return { gatewayPool, fixturePool };
}
