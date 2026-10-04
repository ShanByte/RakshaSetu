import crypto from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadEnv } from "../src/config/env.js";
import { verifySchemaConformance } from "../src/db/pool.js";
import { markMessageDelivered } from "../src/handlers/messages.js";
import { createGatewayServer, type GatewayServer } from "../src/server/app.js";
import { assertSafeTestDatabaseUrl, getTestPools, replayMigrations } from "./setup-db.js";

const TEST_DB_URL =
  process.env.DATABASE_URL_TEST || "postgresql://postgres@127.0.0.1:5433/raksha_setu_test";
const AUTH_SERVICE_URL = process.env.AUTH_SERVICE_URL || "http://127.0.0.1:3000";
// Non-production signing key must be supplied through process environment; zero hard-coded fallback
const JWT_SECRET = process.env.JWT_SECRET;
const REQUIRE_REAL_AUTH = process.env.REQUIRE_REAL_AUTH === "true";

describe("Stage 6 - Real Login Integration Proof & Merge Readiness (Local Backend Source)", () => {
  let isBackendAvailable = false;
  let server: GatewayServer | null = null;
  let serverPort = 0;
  let gatewayPool: pg.Pool;
  let fixturePool: pg.Pool;
  let genuineAccessToken: string | null = null;
  let realAuthenticatedUserId = "";
  const runSuffix = Date.now().toString().slice(-6);
  const testPhone = `+919988${Math.floor(100000 + Math.random() * 900000)}`;
  const testSenderId = `stage6_sender_${runSuffix}`;
  const testPpoId = `PPO-S6-${runSuffix}`;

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

  beforeAll(async () => {
    // 1. Probe local backend auth service health
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${AUTH_SERVICE_URL}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) {
        isBackendAvailable = true;
      }
    } catch {
      isBackendAvailable = false;
    }

    // Fail closed if dedicated integration run was explicitly requested but backend is absent
    if (!isBackendAvailable) {
      if (REQUIRE_REAL_AUTH) {
        throw new Error(
          `DEDICATED INTEGRATION FAILURE: Backend auth service is not reachable at ${AUTH_SERVICE_URL}. Ensure local backend container or service is running.`
        );
      }
      return;
    }

    if (!JWT_SECRET) {
      if (REQUIRE_REAL_AUTH) {
        throw new Error(
          "DEDICATED INTEGRATION FAILURE: Process environment variable JWT_SECRET is required but was not provided."
        );
      }
      return;
    }

    assertSafeTestDatabaseUrl(TEST_DB_URL);
    await replayMigrations(TEST_DB_URL);
    const pools = getTestPools();
    gatewayPool = pools.gatewayPool;
    fixturePool = pools.fixturePool;
    await verifySchemaConformance(gatewayPool);

    // Ensure recipient user exists in database
    await fixturePool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, role, status)
      VALUES
        ('stage6_recipient', 'PPO-REC-01', 'Stage6 Recipient', '+919999954321', 'USER', 'APPROVED')
      ON CONFLICT (id) DO NOTHING;
    `);

    // Ensure sender exists with APPROVED status and verification request in database
    await fixturePool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, role, status)
      VALUES
        ('${testSenderId}', '${testPpoId}', 'Stage6 Officer', '${testPhone}', 'USER', 'APPROVED')
      ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';

      INSERT INTO verification_requests (id, user_id, decision)
      VALUES ('vr-${testSenderId}', '${testSenderId}', 'APPROVE')
      ON CONFLICT (id) DO UPDATE SET decision = 'APPROVE';
    `);

    // 2. Perform real login flow against local backend source REST API:
    // Step A: Request OTP from live endpoint
    const otpRes = await fetch(`${AUTH_SERVICE_URL}/request-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: testPhone })
    });
    expect(otpRes.status).toBe(200);
    const otpData = (await otpRes.json()) as { devOtp?: string; message: string };

    // OTP MUST come strictly from actual /request-otp response; zero hard-coded fallback
    const otpToUse = otpData.devOtp;
    if (!otpToUse) {
      throw new Error(
        "Real POST /request-otp response did not contain devOtp; verify backend is running with NODE_ENV=development."
      );
    }

    // Step B: Authenticate via real POST /login endpoint
    const loginRes = await fetch(`${AUTH_SERVICE_URL}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: testPhone, otp: otpToUse })
    });

    expect(loginRes.status).toBe(200);
    const loginData = (await loginRes.json()) as {
      accessToken: string;
      user: { id: string; role: string; name: string };
    };

    expect(typeof loginData.accessToken).toBe("string");
    expect(loginData.accessToken.length).toBeGreaterThan(50);
    expect(loginData.user).toHaveProperty("id");
    expect(loginData.user.id).toBe(testSenderId);

    // Capture genuine token for session without logging
    genuineAccessToken = loginData.accessToken;
    realAuthenticatedUserId = loginData.user.id;

    // 3. Start ws-gateway server instance using environment-supplied secret
    const testConfig = loadEnv({
      PORT: "0",
      DATABASE_URL: TEST_DB_URL,
      JWT_SECRET: JWT_SECRET,
      ALLOWED_ORIGINS: "http://localhost:5173",
      LOG_LEVEL: "warn"
    });

    server = createGatewayServer(testConfig, gatewayPool);
    serverPort = await server.start(0);
  });

  afterAll(async () => {
    if (server) {
      await server.stop();
    }
    if (gatewayPool) {
      await gatewayPool.end();
    }
    if (fixturePool) {
      await fixturePool.end();
    }
  });

  it("proves integration with local backend source /login: authenticates and verifies claims", async (ctx) => {
    if (!isBackendAvailable || !genuineAccessToken) {
      if (REQUIRE_REAL_AUTH) {
        expect.fail(
          `DEDICATED INTEGRATION FAILURE: Backend service is not reachable at ${AUTH_SERVICE_URL}.`
        );
      }
      ctx.skip();
      return;
    }

    expect(serverPort).toBeGreaterThan(0);

    const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
    await new Promise((resolve) => ws.once("open", resolve));

    // Send auth frame with genuine JWT from /login
    ws.send(
      JSON.stringify({
        v: 1,
        event: "auth",
        id: "auth-stage6-01",
        payload: { token: genuineAccessToken }
      })
    );

    const ack = await waitForMessage(ws);
    expect(ack).toMatchObject({
      v: 1,
      event: "auth:ok",
      id: "auth-stage6-01",
      payload: {
        userId: realAuthenticatedUserId
      }
    });

    ws.close();
  });

  it("proves end-to-end messaging, delivery tracking, and receipt acknowledgment using real session", async (ctx) => {
    if (!isBackendAvailable || !genuineAccessToken) {
      if (REQUIRE_REAL_AUTH) {
        expect.fail(
          `DEDICATED INTEGRATION FAILURE: Backend service is not reachable at ${AUTH_SERVICE_URL}.`
        );
      }
      ctx.skip();
      return;
    }

    const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
    await new Promise((resolve) => ws.once("open", resolve));

    ws.send(
      JSON.stringify({
        v: 1,
        event: "auth",
        id: "auth-stage6-02",
        payload: { token: genuineAccessToken }
      })
    );
    const authAck = await waitForMessage(ws);
    expect(authAck.event).toBe("auth:ok");

    // Send an end-to-end encrypted message frame
    const clientMsgId = crypto.randomUUID();
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "send-stage6-01",
        payload: {
          id: clientMsgId,
          recipientId: "stage6_recipient",
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("This is an encrypted ciphertext blob.").toString("base64"),
          ratchetHeader: Buffer.from("ratchet-header-data").toString("base64")
        }
      })
    );

    const sendAck = await waitForMessage(ws);
    expect(sendAck).toMatchObject({
      v: 1,
      event: "message:ack",
      id: "send-stage6-01",
      payload: {
        id: clientMsgId,
        status: "stored"
      }
    });

    // Verify database persistence via fixturePool
    const msgRow = await fixturePool.query(
      "SELECT id, sender_id, recipient_id, sender_counter FROM messages WHERE client_msg_id = $1::uuid;",
      [clientMsgId]
    );
    expect(msgRow.rows.length).toBe(1);
    expect(msgRow.rows[0].sender_id).toBe(realAuthenticatedUserId);
    expect(msgRow.rows[0].recipient_id).toBe("stage6_recipient");
    expect(Number(msgRow.rows[0].sender_counter)).toBe(1);

    // Verify message delivery tracking record created for recipient
    const dbMsgId = msgRow.rows[0].id;
    const initialDelivery = await fixturePool.query(
      "SELECT message_id, recipient_id, delivered_at FROM message_deliveries WHERE message_id = $1;",
      [dbMsgId]
    );
    expect(initialDelivery.rows.length).toBe(1);
    expect(initialDelivery.rows[0].recipient_id).toBe("stage6_recipient");
    expect(initialDelivery.rows[0].delivered_at).toBeNull();

    // Verify recipient delivery receipt acknowledgment
    const marked = await markMessageDelivered(gatewayPool, "stage6_recipient", clientMsgId);
    expect(marked).toBe(true);

    const updatedDelivery = await fixturePool.query(
      "SELECT delivered_at FROM message_deliveries WHERE message_id = $1;",
      [dbMsgId]
    );
    expect(updatedDelivery.rows.length).toBe(1);
    expect(updatedDelivery.rows[0].delivered_at).not.toBeNull();

    ws.close();
  });
});
