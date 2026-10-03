import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { assertSafeTestDatabaseUrl, replayMigrations, getTestPools } from "./setup-db.js";

const TEST_DB_URL =
  process.env.DATABASE_URL_TEST || "postgresql://postgres:postgres@localhost:5432/raksha_setu_test";

describe("Stage 5 - Least-Privilege Gateway Role Boundaries", () => {
  let gatewayPool: pg.Pool;
  let fixturePool: pg.Pool;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(TEST_DB_URL);
    await replayMigrations(TEST_DB_URL);
    const pools = getTestPools();
    gatewayPool = pools.gatewayPool;
    fixturePool = pools.fixturePool;

    // Seed test users via fixturePool (admin/owner connection)
    await fixturePool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, role, status)
      VALUES
        ('lp_sender', 'ppo_lp_s', 'LP Sender', '+919999900001', 'USER', 'APPROVED'),
        ('lp_recipient', 'ppo_lp_r', 'LP Recipient', '+919999900002', 'USER', 'APPROVED')
      ON CONFLICT (id) DO NOTHING;
    `);
  });

  afterAll(async () => {
    if (gatewayPool) await gatewayPool.end();
    if (fixturePool) await fixturePool.end();
  });

  it("permits required operational SELECTs and column-level DML on messaging tables", async () => {
    // 1. SELECT on users, groups, group_members
    await expect(gatewayPool.query("SELECT id, status, role FROM users LIMIT 1;")).resolves.not.toThrow();
    await expect(gatewayPool.query("SELECT id FROM groups LIMIT 1;")).resolves.not.toThrow();
    await expect(gatewayPool.query("SELECT group_id, user_id FROM group_members LIMIT 1;")).resolves.not.toThrow();

    // 2. INSERT and UPDATE on messages, message_deliveries, sender_counters
    const testMsgId = "lp_test_msg_" + Date.now();
    await expect(
      gatewayPool.query(`
        INSERT INTO messages (
          id, client_msg_id, sender_id, group_id, recipient_id,
          msg_type, sender_counter, ciphertext, ratchet_header
        ) VALUES (
          $1, gen_random_uuid(), 'lp_sender', NULL, 'lp_recipient',
          0, 1, decode('abcd', 'hex'), decode('1234', 'hex')
        );
      `, [testMsgId])
    ).resolves.not.toThrow();

    await expect(
      gatewayPool.query(`
        INSERT INTO message_deliveries (message_id, recipient_id)
        VALUES ($1, 'lp_recipient');
      `, [testMsgId])
    ).resolves.not.toThrow();

    // UPDATE on permitted column (delivered_at)
    await expect(
      gatewayPool.query(`
        UPDATE message_deliveries
        SET delivered_at = CURRENT_TIMESTAMP
        WHERE message_id = $1 AND recipient_id = 'lp_recipient';
      `, [testMsgId])
    ).resolves.not.toThrow();

    await expect(
      gatewayPool.query(`
        UPDATE messages
        SET delivered_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND recipient_id = 'lp_recipient';
      `, [testMsgId])
    ).resolves.not.toThrow();

    // UPDATE on permitted column (last_counter)
    await expect(
      gatewayPool.query(`
        INSERT INTO sender_counters (sender_id, last_counter)
        VALUES ('lp_sender', 1)
        ON CONFLICT (sender_id) DO UPDATE SET last_counter = 2;
      `)
    ).resolves.not.toThrow();
  });

  it("strictly denies DELETE operations on all tables", async () => {
    // Runtime role must never delete messages, deliveries, counters, or user entities
    await expect(
      gatewayPool.query("DELETE FROM messages WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for table messages/);

    await expect(
      gatewayPool.query("DELETE FROM message_deliveries WHERE message_id = 'any_id';")
    ).rejects.toThrow(/permission denied for table message_deliveries/);

    await expect(
      gatewayPool.query("DELETE FROM sender_counters WHERE sender_id = 'any_id';")
    ).rejects.toThrow(/permission denied for table sender_counters/);

    await expect(
      gatewayPool.query("DELETE FROM users WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for table users/);

    await expect(
      gatewayPool.query("DELETE FROM groups WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for table groups/);

    await expect(
      gatewayPool.query("DELETE FROM group_members WHERE group_id = 'any_id';")
    ).rejects.toThrow(/permission denied for table group_members/);
  });

  it("strictly denies UPDATE on protected message columns", async () => {
    // Tamper resistance: ciphertext, ratchet_header, sender_id, seq, client_msg_id cannot be changed
    await expect(
      gatewayPool.query("UPDATE messages SET ciphertext = decode('ffff', 'hex') WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for (column ciphertext of table messages|table messages)/);

    await expect(
      gatewayPool.query("UPDATE messages SET ratchet_header = decode('ffff', 'hex') WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for (column ratchet_header of table messages|table messages)/);

    await expect(
      gatewayPool.query("UPDATE messages SET client_msg_id = gen_random_uuid() WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for (column client_msg_id of table messages|table messages)/);

    await expect(
      gatewayPool.query("UPDATE messages SET sender_id = 'tampered_user' WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for (column sender_id of table messages|table messages)/);

    await expect(
      gatewayPool.query("UPDATE messages SET seq = 999999 WHERE id = 'any_id';")
    ).rejects.toThrow(/permission denied for (column seq of table messages|table messages)/);
  });

  it("strictly denies write access and reads on unrelated backend tables", async () => {
    // Unrelated table 1: verification_requests
    await expect(
      gatewayPool.query("SELECT * FROM verification_requests LIMIT 1;")
    ).rejects.toThrow(/permission denied for table verification_requests/);

    await expect(
      gatewayPool.query(`
        INSERT INTO verification_requests (id, user_id)
        VALUES ('bad_req', 'bad_user');
      `)
    ).rejects.toThrow(/permission denied for table verification_requests/);

    // Unrelated table 2: refresh_tokens
    await expect(
      gatewayPool.query("SELECT * FROM refresh_tokens LIMIT 1;")
    ).rejects.toThrow(/permission denied for table refresh_tokens/);

    await expect(
      gatewayPool.query(`
        INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
        VALUES ('bad_tok', 'bad_user', 'hash', CURRENT_TIMESTAMP);
      `)
    ).rejects.toThrow(/permission denied for table refresh_tokens/);

    // Unrelated table 3: audit_log
    await expect(
      gatewayPool.query("SELECT * FROM audit_log LIMIT 1;")
    ).rejects.toThrow(/permission denied for table audit_log/);
  });

  it("strictly denies DDL and schema modifications", async () => {
    // Attempt CREATE TABLE in public schema
    await expect(
      gatewayPool.query("CREATE TABLE rogue_table (id text primary key);")
    ).rejects.toThrow(/permission denied for schema public/);

    // Attempt DROP TABLE
    await expect(
      gatewayPool.query('DROP TABLE "messages";')
    ).rejects.toThrow(/must be owner of table messages/);

    // Attempt ALTER TABLE
    await expect(
      gatewayPool.query('ALTER TABLE "messages" ADD COLUMN rogue_col text;')
    ).rejects.toThrow(/must be owner of table messages/);

    // Attempt TRUNCATE
    await expect(
      gatewayPool.query('TRUNCATE TABLE "messages";')
    ).rejects.toThrow(/permission denied for table messages/);
  });
});
