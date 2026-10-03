import pg from "pg";
import { logger } from "../config/logger.js";

const { Pool, types } = pg;

// OID 1114: TIMESTAMP without time zone
// Treat string representation from PostgreSQL as UTC by appending 'Z'
types.setTypeParser(1114, (stringValue: string) => {
  return new Date(`${stringValue.replace(" ", "T")}Z`);
});

export function createDatabasePool(connectionString: string, maxConnections = 10): pg.Pool {
  const pool = new Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });

  pool.on("error", (err) => {
    logger.error({ err }, "Unexpected error on idle database client");
  });

  return pool;
}

const REQUIRED_TABLES_COLUMNS: Record<string, string[]> = {
  users: ["id", "status", "role"],
  groups: ["id"],
  group_members: ["group_id", "user_id"],
  messages: [
    "id",
    "client_msg_id",
    "sender_id",
    "group_id",
    "recipient_id",
    "msg_type",
    "sender_counter",
    "seq",
    "ciphertext",
    "ratchet_header",
    "sent_at",
    "delivered_at"
  ],
  message_deliveries: ["message_id", "recipient_id", "delivered_at"],
  sender_counters: ["sender_id", "last_counter"],
  signed_prekeys: ["id", "user_id", "key_id", "public_key", "signature"],
  one_time_prekeys: ["id", "user_id", "key_id", "public_key"]
};

export async function verifySchemaConformance(pool: pg.Pool): Promise<void> {
  const query = `
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public';
  `;

  const result = await pool.query<{ table_name: string; column_name: string }>(query);
  const found = new Map<string, Set<string>>();

  for (const row of result.rows) {
    if (!found.has(row.table_name)) {
      found.set(row.table_name, new Set());
    }
    found.get(row.table_name)!.add(row.column_name);
  }

  const missingErrors: string[] = [];

  for (const [table, columns] of Object.entries(REQUIRED_TABLES_COLUMNS)) {
    if (!found.has(table)) {
      missingErrors.push(`Missing required table: public.${table}`);
      continue;
    }
    const tableCols = found.get(table)!;
    for (const col of columns) {
      if (!tableCols.has(col)) {
        missingErrors.push(`Missing required column: public.${table}.${col}`);
      }
    }
  }

  if (missingErrors.length > 0) {
    const errorMsg = `Schema conformance check failed:\n  ${missingErrors.join("\n  ")}`;
    logger.error(errorMsg);
    throw new Error(errorMsg);
  }

  logger.info("Database schema conformance verified successfully.");
}
