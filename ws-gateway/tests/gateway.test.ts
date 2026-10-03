import jwt from "jsonwebtoken";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadEnv } from "../src/config/env.js";
import { logger } from "../src/config/logger.js";
import { createDatabasePool, verifySchemaConformance } from "../src/db/pool.js";
import { createGatewayServer, type GatewayServer } from "../src/server/app.js";
import { assertSafeTestDatabaseUrl, replayMigrations, getTestPools } from "./setup-db.js";

const TEST_DB_URL =
  process.env.DATABASE_URL_TEST || "postgresql://postgres@127.0.0.1:5433/raksha_setu_test";
const TEST_JWT_SECRET =
  "test_secret_key_with_at_least_32_characters_for_hmac_sha256_testing!!";
const TEST_ISSUER = "raksha-setu";
const TEST_AUDIENCE = "raksha-setu-api";

describe("Stage 2 - WebSocket Gateway Skeleton & Hardening", () => {
  let pool: pg.Pool;
  let server: GatewayServer;
  let serverPort: number;

  function createTestToken(
    payload: { userId: string; role?: string },
    options: {
      secret?: string;
      algorithm?: jwt.Algorithm;
      issuer?: string;
      audience?: string;
      expiresIn?: string;
    } = {}
  ): string {
    const {
      secret = TEST_JWT_SECRET,
      algorithm = "HS256",
      issuer = TEST_ISSUER,
      audience = TEST_AUDIENCE,
      expiresIn = "15m"
    } = options;

    return jwt.sign(
      { userId: payload.userId, role: payload.role || "USER" },
      secret,
      {
        algorithm,
        issuer,
        audience,
        expiresIn
      }
    );
  }

  function waitForMessage(ws: WebSocket): Promise<any> {
    return new Promise((resolve, reject) => {
      ws.once("message", (data) => {
        try {
          resolve(JSON.parse(data.toString()));
        } catch (e) {
          reject(e);
        }
      });
      ws.once("error", reject);
    });
  }

  function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) => {
      ws.once("close", (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });
  }

  let gatewayPool: pg.Pool;
  let fixturePool: pg.Pool;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(TEST_DB_URL);
    await replayMigrations(TEST_DB_URL);
    const pools = getTestPools();
    gatewayPool = pools.gatewayPool;
    fixturePool = pools.fixturePool;
    pool = fixturePool;
    await verifySchemaConformance(gatewayPool);

    const testConfig = loadEnv({
      PORT: "0",
      DATABASE_URL: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      ALLOWED_ORIGINS: "http://localhost:5173,https://admin.rakshasetu.internal",
      MAX_PAYLOAD_BYTES: "65536"
    });

    server = createGatewayServer(testConfig, gatewayPool);
    serverPort = await server.start(0);
  });

  afterAll(async () => {
    if (server) await server.stop();
    if (gatewayPool) await gatewayPool.end();
    if (fixturePool) await fixturePool.end();
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM users;`);
  });

  describe("1. Origin Enforcement", () => {
    it("allows connection with MISSING Origin header (native mobile clients)", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    });

    it("allows connection when Origin is in ALLOWED_ORIGINS", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`, {
        headers: { Origin: "http://localhost:5173" }
      });
      await new Promise((resolve) => ws.once("open", resolve));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      ws.close();
    });

    it("rejects connection when Origin is NOT in ALLOWED_ORIGINS with 403", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`, {
        headers: { Origin: "http://evil-origin.com" }
      });
      const errorEvent = await new Promise<any>((resolve) => ws.once("error", resolve));
      expect(errorEvent.message).toMatch(/403/);
    });
  });

  describe("2. Authentication & Error Frame Delivery Before Close", () => {
    it("delivers auth:ok { userId } frame on successful authentication", async () => {
      const userId = "cuid_approved_user";
      await pool.query(
        `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
         VALUES ($1, 'PPO-001', 'Major Sharma', '+919999900001', 'APPROVED', 'USER');`,
        [userId]
      );

      const token = createTestToken({ userId });
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", id: "auth-1", payload: { token } }));
      const res = await waitForMessage(ws);

      expect(res).toEqual({
        v: 1,
        event: "auth:ok",
        id: "auth-1",
        payload: { userId }
      });
      ws.close();
    });

    it("sends error frame { code: AUTH_REQUIRED } when non-auth event is sent first", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "test:ping", id: "ping-unauth", payload: {} }));
      const res = await waitForMessage(ws);

      expect(res).toEqual({
        v: 1,
        event: "error",
        id: "ping-unauth",
        payload: { error: "Authentication required", code: "AUTH_REQUIRED" }
      });
      ws.close();
    });

    it("sends error frame { code: AUTH_INVALID } BEFORE closing socket on bad token", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", id: "auth-bad", payload: { token: "corrupted.jwt" } }));
      const res = await waitForMessage(ws);

      expect(res).toEqual({
        v: 1,
        event: "error",
        id: "auth-bad",
        payload: { error: "Invalid authentication token", code: "AUTH_INVALID" }
      });

      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });

    it("sends error frame { code: USER_NOT_APPROVED } BEFORE closing socket", async () => {
      const pendingUserId = "cuid_pending_user";
      await pool.query(
        `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
         VALUES ($1, 'PPO-002', 'Cadet Verma', '+919999900002', 'PENDING', 'USER');`,
        [pendingUserId]
      );

      const token = createTestToken({ userId: pendingUserId });
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", id: "auth-pending", payload: { token } }));
      const res = await waitForMessage(ws);

      expect(res).toEqual({
        v: 1,
        event: "error",
        id: "auth-pending",
        payload: { error: "User account is not approved", code: "USER_NOT_APPROVED" }
      });

      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });

    it("sends error frame { code: PAYLOAD_TOO_LARGE } BEFORE closing socket with 1009", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      // PRE_AUTH_MAX_BYTES is 4096; send 5KB payload (less than MAX_PAYLOAD_BYTES 65536)
      const largePayload = "A".repeat(5000);
      ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token: largePayload } }));

      const res = await waitForMessage(ws);
      expect(res).toEqual({
        v: 1,
        event: "error",
        payload: { error: "Payload exceeds pre-auth limit", code: "PAYLOAD_TOO_LARGE" }
      });

      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1009);
    });

    it("sends error frame { code: AUTH_TIMEOUT } BEFORE closing socket on 5s timeout", async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      const res = await waitForMessage(ws);
      expect(res).toEqual({
        v: 1,
        event: "error",
        payload: { error: "Authentication timeout", code: "AUTH_TIMEOUT" }
      });

      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    }, 10000);
  });

  describe("3. JWT Verification Scenarios", () => {
    it("rejects token with alg: none", async () => {
      // Create unsigned token with alg: none
      const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
      const claims = Buffer.from(
        JSON.stringify({ userId: "user-none", role: "USER", iss: TEST_ISSUER, aud: TEST_AUDIENCE })
      ).toString("base64url");
      const unsignedToken = `${header}.${claims}.`;

      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token: unsignedToken } }));
      const res = await waitForMessage(ws);

      expect(res.payload.code).toBe("AUTH_INVALID");
      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });

    it("rejects token with wrong issuer", async () => {
      const token = createTestToken({ userId: "u1" }, { issuer: "fraudulent-issuer" });
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token } }));
      const res = await waitForMessage(ws);

      expect(res.payload.code).toBe("AUTH_INVALID");
      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });

    it("rejects token with wrong audience", async () => {
      const token = createTestToken({ userId: "u1" }, { audience: "wrong-audience-api" });
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token } }));
      const res = await waitForMessage(ws);

      expect(res.payload.code).toBe("AUTH_INVALID");
      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });

    it("rejects token signed with wrong secret", async () => {
      const token = createTestToken(
        { userId: "u1" },
        { secret: "another_secret_key_at_least_32_characters_long_for_test!!" }
      );
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token } }));
      const res = await waitForMessage(ws);

      expect(res.payload.code).toBe("AUTH_INVALID");
      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });

    it("rejects validly signed token for a nonexistent user with USER_NOT_APPROVED", async () => {
      const nonexistentUserId = "cuid_nonexistent_user_999";
      const token = createTestToken({ userId: nonexistentUserId });

      const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
      await new Promise((resolve) => ws.once("open", resolve));

      ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token } }));
      const res = await waitForMessage(ws);

      expect(res.payload.code).toBe("USER_NOT_APPROVED");
      const closeInfo = await waitForClose(ws);
      expect(closeInfo.code).toBe(1008);
    });
  });

  describe("4. Startup & Schema Conformance Validations", () => {
    it("fails startup configuration if JWT_SECRET is blank or too short (<32 chars)", () => {
      expect(() => loadEnv({ JWT_SECRET: "" })).toThrow(/JWT_SECRET/);
      expect(() => loadEnv({ JWT_SECRET: "short_secret_key" })).toThrow(/at least 32 characters/);
      expect(() =>
        loadEnv({ JWT_SECRET: "valid_secret_with_32_characters_or_more_test!!" })
      ).not.toThrow();
    });

    it("verifies conformance check inspects required columns across all tables", async () => {
      await expect(verifySchemaConformance(pool)).resolves.not.toThrow();

      // Drop column in another table (e.g. sender_counters.last_counter)
      const adminUrl = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL_MIGRATION;
      const adminClient = adminUrl ? new pg.Client({ connectionString: adminUrl }) : null;
      if (adminClient) await adminClient.connect();
      const execClient = adminClient || pool;

      try {
        await execClient.query(`ALTER TABLE "sender_counters" DROP COLUMN "last_counter";`);
        await expect(verifySchemaConformance(pool)).rejects.toThrow(
          /Missing required column: public.sender_counters.last_counter/
        );

        // Restore
        await execClient.query(`ALTER TABLE "sender_counters" ADD COLUMN "last_counter" BIGINT NOT NULL;`);
        await expect(verifySchemaConformance(pool)).resolves.not.toThrow();
      } finally {
        if (adminClient) await adminClient.end();
      }
    });
  });

  describe("5. Log Redaction During Failed Auth", () => {
    it("captures logs during failed auth and verifies no token substring is leaked", async () => {
      const loggedMessages: string[] = [];
      const originalWrite = process.stdout.write.bind(process.stdout);

      // Intercept stdout to inspect log lines
      process.stdout.write = (chunk: any, ...args: any[]) => {
        loggedMessages.push(chunk.toString());
        return originalWrite(chunk, ...args);
      };

      const sensitiveProbe = "LEAK_PROBE_SECRET_JWT_TOKEN_ABC123456789";

      try {
        const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
        await new Promise((resolve) => ws.once("open", resolve));

        ws.send(JSON.stringify({ v: 1, event: "auth", payload: { token: sensitiveProbe } }));
        await waitForMessage(ws);
        await waitForClose(ws);
      } finally {
        process.stdout.write = originalWrite;
      }

      const combinedLogs = loggedMessages.join("\n");
      expect(combinedLogs).not.toContain(sensitiveProbe);
    });
  });
});
