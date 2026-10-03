import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadEnv } from "../src/config/env.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createGatewayServer, type GatewayServer } from "../src/server/app.js";
import { ConnectionRegistry, connectionRegistry } from "../src/server/registry.js";
import { assertSafeTestDatabaseUrl, replayMigrations, getTestPools } from "./setup-db.js";

const TEST_DB_URL =
  process.env.DATABASE_URL_TEST || "postgresql://postgres@127.0.0.1:5433/raksha_setu_test";
const TEST_JWT_SECRET =
  "test_secret_key_with_at_least_32_characters_for_hmac_sha256_testing!!";
const TEST_ISSUER = "raksha-setu";
const TEST_AUDIENCE = "raksha-setu-api";

function createTestToken(userId: string, role = "USER", expiresIn: string | number = "15m"): string {
  return jwt.sign(
    { userId, role },
    TEST_JWT_SECRET,
    {
      algorithm: "HS256",
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      expiresIn
    }
  );
}

function waitForMessage(
  ws: WebSocket,
  predicate?: (msg: any) => boolean,
  timeoutMs = 4000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMsg);
      reject(new Error(`Timeout waiting for message after ${timeoutMs}ms`));
    }, timeoutMs);

    function onMsg(data: any) {
      try {
        const parsed = JSON.parse(data.toString());
        if (!predicate || predicate(parsed)) {
          clearTimeout(timer);
          ws.off("message", onMsg);
          resolve(parsed);
        }
      } catch {}
    }

    ws.on("message", onMsg);
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 4000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for socket close after ${timeoutMs}ms`));
    }, timeoutMs);

    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });
}

describe("Stage 4A - Scale, Reliability, Backpressure, and Multi-Instance", () => {
  let gatewayPool: pg.Pool;
  let fixturePool: pg.Pool;
  let pool: pg.Pool;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(TEST_DB_URL);
    await replayMigrations(TEST_DB_URL);
    const pools = getTestPools();
    gatewayPool = pools.gatewayPool;
    fixturePool = pools.fixturePool;
    pool = fixturePool;
  });

  afterAll(async () => {
    if (gatewayPool) await gatewayPool.end();
    if (fixturePool) await fixturePool.end();
  });

  it("1. Heartbeat termination: server pings and terminates socket that misses pong", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      PING_INTERVAL_MS: "200"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    // Disable automatic pong reply
    (ws as any).pong = () => {};

    await new Promise((resolve) => ws.once("open", resolve));

    // Wait for server to terminate socket due to missing pong
    const closeRes = await waitForClose(ws, 2000);
    expect(closeRes.code).toBeDefined();

    await srv.stop();
  });

  it("2. Rate limits: per-connection token bucket drops frame and 3 violations within 10s closes with 4005", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      RATE_LIMIT_BURST: "3",
      RATE_LIMIT_PER_SEC: "1"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const userId = "cuid_rate_test_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'RL-01', 'Rate User', '+919999900001', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userId]
    );

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws.once("open", resolve));

    // Auth
    ws.send(JSON.stringify({ v: 1, event: "auth", id: "a1", payload: { token: createTestToken(userId) } }));
    await waitForMessage(ws, (m) => m.event === "auth:ok");

    // Burst 3 is consumed by next 3 requests
    for (let i = 0; i < 3; i++) {
      ws.send(JSON.stringify({ v: 1, event: "test:ping", id: `p-${i}`, payload: {} }));
      await waitForMessage(ws, (m) => m.event === "test:pong");
    }

    // Violation 1
    ws.send(JSON.stringify({ v: 1, event: "test:ping", id: "viol-1", payload: {} }));
    const err1 = await waitForMessage(ws, (m) => m.event === "error");
    expect(err1.payload.code).toBe("RATE_LIMITED");

    // Violation 2
    ws.send(JSON.stringify({ v: 1, event: "test:ping", id: "viol-2", payload: {} }));
    const err2 = await waitForMessage(ws, (m) => m.event === "error");
    expect(err2.payload.code).toBe("RATE_LIMITED");

    // Violation 3: triggers 4005 close
    const closePromise = waitForClose(ws);
    ws.send(JSON.stringify({ v: 1, event: "test:ping", id: "viol-3", payload: {} }));
    const closeRes = await closePromise;
    expect(closeRes.code).toBe(4005);

    await srv.stop();
  });

  it("3. Pre-auth per-IP cap: excess unauthenticated sockets are closed immediately", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      PRE_AUTH_MAX_SOCKETS_PER_IP: "2",
      TRUST_PROXY: "false"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws1.once("open", resolve));

    const ws2 = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws2.once("open", resolve));

    // Third unauthenticated connection from same IP
    const ws3 = new WebSocket(`ws://127.0.0.1:${port}`);
    const closeRes = await waitForClose(ws3);
    expect(closeRes.code).toBe(1008);

    ws1.close();
    ws2.close();
    await srv.stop();
  });

  it("3b. Pre-auth per-IP cap with TRUST_PROXY: respects X-Forwarded-For when enabled", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      PRE_AUTH_MAX_SOCKETS_PER_IP: "1",
      TRUST_PROXY: "true"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    // IP 10.0.0.1
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: { "x-forwarded-for": "10.0.0.1" }
    });
    await new Promise((resolve) => ws1.once("open", resolve));

    // IP 10.0.0.2: different IP, so permitted even though cap is 1
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: { "x-forwarded-for": "10.0.0.2" }
    });
    await new Promise((resolve) => ws2.once("open", resolve));

    ws1.close();
    ws2.close();
    await srv.stop();
  });

  it("3c. Pre-auth regression: closing authenticated socket A does not clear unauthenticated socket B tracking", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      PRE_AUTH_MAX_SOCKETS_PER_IP: "2"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const userId = "cuid_regress_ip_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'RG-01', 'Regress IP User', '+919999900099', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userId]
    );

    // 1. Authenticate socket A
    const wsA = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsA.once("open", resolve));
    wsA.send(JSON.stringify({ v: 1, event: "auth", id: "auth-a", payload: { token: createTestToken(userId) } }));
    await waitForMessage(wsA, (m) => m.event === "auth:ok");

    // 2. Open unauthenticated socket B from the same IP
    const wsB = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsB.once("open", resolve));

    // 3. Close A
    wsA.close();
    await waitForClose(wsA);
    await new Promise((r) => setTimeout(r, 50));

    // Assert preAuthSocketsCount is still 1 (socket B)
    expect(srv.gatewayDiagnostics?.().preAuthSocketsCount).toBe(1);

    // 4. Per-IP cap still counts B: one more unauthenticated socket is accepted
    const wsC = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsC.once("open", resolve));
    expect(srv.gatewayDiagnostics?.().preAuthSocketsCount).toBe(2);

    // And a third unauthenticated socket is rejected (closed with 1008)
    const wsD = new WebSocket(`ws://127.0.0.1:${port}`);
    const closeD = await waitForClose(wsD);
    expect(closeD.code).toBe(1008);

    wsB.close();
    wsC.close();
    await srv.stop();
  });

  it("4. Backpressure: live push skips if buffer full; sweep delivers once buffer clears", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      SEND_BUFFER_HIGH_WATER: "1000",
      SWEEP_INTERVAL_MS: "200",
      REDELIVERY_MS: "100"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const senderId = "cuid_bp_sender";
    const recipientId = "cuid_bp_recipient";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'BP-01', 'BP Sender', '+919999900010', 'APPROVED', 'USER'),
              ($2, 'BP-02', 'BP Recipient', '+919999900011', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [senderId, recipientId]
    );

    const wsSender = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsSender.once("open", resolve));
    wsSender.send(JSON.stringify({ v: 1, event: "auth", id: "auth-s", payload: { token: createTestToken(senderId) } }));
    await waitForMessage(wsSender, (m) => m.event === "auth:ok");

    const wsRec = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsRec.once("open", resolve));
    wsRec.send(JSON.stringify({ v: 1, event: "auth", id: "auth-r", payload: { token: createTestToken(recipientId) } }));
    await waitForMessage(wsRec, (m) => m.event === "auth:ok");

    // Simulate high buffer on the server-side recipient socket
    const serverRecSockets = connectionRegistry.getSocketsForUser(recipientId);
    expect(serverRecSockets.length).toBe(1);
    const serverRecWs = serverRecSockets[0];
    Object.defineProperty(serverRecWs, "bufferedAmount", { value: 50000, configurable: true, writable: true });

    const msgId = crypto.randomUUID();
    wsSender.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "send-1",
        payload: {
          id: msgId,
          recipientId,
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("bp ciphertext").toString("base64"),
          ratchetHeader: Buffer.from("bp header").toString("base64")
        }
      })
    );

    // Sender gets ack immediately
    const ack = await waitForMessage(wsSender, (m) => m.event === "message:ack");
    expect(ack.payload.status).toBe("stored");

    // Wait a brief moment: recipient should NOT receive live message because server buffer > 1000
    let receivedBeforeClear = false;
    const msgListener = () => {
      receivedBeforeClear = true;
    };
    wsRec.on("message", msgListener);
    await new Promise((r) => setTimeout(r, 100));
    wsRec.off("message", msgListener);
    expect(receivedBeforeClear).toBe(false);

    // Clear buffer on server socket: sweep runs and delivers message
    Object.defineProperty(serverRecWs, "bufferedAmount", { value: 0, configurable: true, writable: true });

    const receivedMsg = await waitForMessage(wsRec, (m) => m.event === "message:receive", 2000);
    expect(receivedMsg.payload.id).toBe(msgId);

    wsSender.close();
    wsRec.close();
    await srv.stop();
  });

  it("5. TOKEN_EXPIRED: socket closes with 4003 at JWT exp", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const userId = "cuid_token_exp_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'EXP-01', 'Exp User', '+919999900020', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userId]
    );

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws.once("open", resolve));

    // Token expires in 1 second
    const shortToken = createTestToken(userId, "USER", 1);
    ws.send(JSON.stringify({ v: 1, event: "auth", id: "auth-exp", payload: { token: shortToken } }));
    await waitForMessage(ws, (m) => m.event === "auth:ok");

    // Wait for TOKEN_EXPIRED close frame
    const errPromise = waitForMessage(ws, (m) => m.event === "error" && m.payload.code === "TOKEN_EXPIRED");
    const closePromise = waitForClose(ws);

    const [errFrame, closeRes] = await Promise.all([errPromise, closePromise]);
    expect(errFrame.payload.code).toBe("TOKEN_EXPIRED");
    expect(closeRes.code).toBe(4003);

    await srv.stop();
  });

  it("6. Status check revoke: closes with 4004 when user is no longer APPROVED", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      STATUS_CHECK_INTERVAL_MS: "200"
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const userId = "cuid_status_revoke_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'REV-01', 'Revoke User', '+919999900030', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userId]
    );

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws.once("open", resolve));

    ws.send(JSON.stringify({ v: 1, event: "auth", id: "auth-1", payload: { token: createTestToken(userId) } }));
    await waitForMessage(ws, (m) => m.event === "auth:ok");

    // Revoke user status in DB
    await pool.query(`UPDATE users SET status = 'REJECTED' WHERE id = $1;`, [userId]);

    // Status check runs and closes with 4004
    const closeRes = await waitForClose(ws, 3000);
    expect(closeRes.code).toBe(4004);

    await srv.stop();
  });

  it("7. Removed member gets no live push", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const senderId = "cuid_rm_sender";
    const memberId = "cuid_rm_member";
    const groupId = "cuid_rm_group";

    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'RM-01', 'RM Sender', '+919999900040', 'APPROVED', 'USER'),
              ($2, 'RM-02', 'RM Member', '+919999900041', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [senderId, memberId]
    );

    await pool.query(
      `INSERT INTO groups (id, name, created_by, group_key_wrapped_default)
       VALUES ($1, 'RM Group', $2, decode('', 'hex'))
       ON CONFLICT (id) DO NOTHING;`,
      [groupId, senderId]
    );

    await pool.query(
      `INSERT INTO group_members (group_id, user_id, wrapped_group_key)
       VALUES ($1, $2, decode('', 'hex')), ($1, $3, decode('', 'hex'))
       ON CONFLICT (group_id, user_id) DO NOTHING;`,
      [groupId, senderId, memberId]
    );

    const wsSender = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsSender.once("open", resolve));
    wsSender.send(JSON.stringify({ v: 1, event: "auth", id: "as", payload: { token: createTestToken(senderId) } }));
    await waitForMessage(wsSender, (m) => m.event === "auth:ok");

    const wsMember = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsMember.once("open", resolve));
    wsMember.send(JSON.stringify({ v: 1, event: "auth", id: "am", payload: { token: createTestToken(memberId) } }));
    await waitForMessage(wsMember, (m) => m.event === "auth:ok");

    // Remove memberId from group_members BEFORE sending
    await pool.query(`DELETE FROM group_members WHERE group_id = $1 AND user_id = $2;`, [groupId, memberId]);

    let memberReceived = false;
    wsMember.on("message", (data) => {
      const parsed = JSON.parse(data.toString());
      if (parsed.event === "message:receive") {
        memberReceived = true;
      }
    });

    // Sender sends to group
    wsSender.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "send-rm",
        payload: {
          id: crypto.randomUUID(),
          groupId,
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("group secret").toString("base64"),
          ratchetHeader: Buffer.from("group header").toString("base64")
        }
      })
    );

    await waitForMessage(wsSender, (m) => m.event === "message:ack");
    await new Promise((r) => setTimeout(r, 200));

    // Removed member must NOT receive message
    expect(memberReceived).toBe(false);

    // Also assert deliverMessageById's group_members JOIN directly:
    // If a delivery row exists for memberId in message_deliveries, deliverMessageById must drop it
    const postDelivMsgId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO messages (id, client_msg_id, sender_id, group_id, msg_type, sender_counter, ciphertext, ratchet_header)
       VALUES ($1, $2, $3, $4, 0, 999, decode('', 'hex'), decode('', 'hex'));`,
      [postDelivMsgId, crypto.randomUUID(), senderId, groupId]
    );
    await pool.query(
      `INSERT INTO message_deliveries (message_id, recipient_id) VALUES ($1, $2);`,
      [postDelivMsgId, memberId]
    );

    // Trigger deliverMessageById via Postgres NOTIFY gw_msg
    await pool.query(`SELECT pg_notify('gw_msg', $1);`, [postDelivMsgId]);
    await new Promise((r) => setTimeout(r, 200));

    expect(memberReceived).toBe(false);

    wsSender.close();
    wsMember.close();
    await srv.stop();
  });

  it("8. No registry/timer leak after 1000 open/close cycles", async () => {
    connectionRegistry.clearAll();
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      PRE_AUTH_MAX_SOCKETS_PER_IP: "5" // Low value to assert per-IP pre-auth counter decrements properly
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const testUserId = "cuid_leak_test_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'LEAK-01', 'Leak Test User', '+919999900088', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [testUserId]
    );

    const token = createTestToken(testUserId);

    // Pass 1: 1000 authenticated cycles
    for (let i = 0; i < 1000; i++) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((resolve) => ws.once("open", resolve));
      ws.send(JSON.stringify({ v: 1, event: "auth", id: `auth-${i}`, payload: { token } }));
      await waitForMessage(ws, (m) => m.event === "auth:ok");
      expect(connectionRegistry.getSocketsForUser(testUserId).length).toBe(1);
      if (i < 5) {
        expect(srv.gatewayDiagnostics?.().activeTimersCount).toBe(2);
      }
      ws.close();
      await waitForClose(ws);
    }

    // Allow server-side close event loop tick to finish
    await new Promise((r) => setTimeout(r, 50));

    expect(connectionRegistry.getAllOnlineUserIds().length).toBe(0);
    expect(connectionRegistry.getAllSockets().length).toBe(0);

    const diag1 = srv.gatewayDiagnostics?.();
    expect(diag1?.activeTimersCount).toBe(0);
    expect(diag1?.preAuthSocketsCount).toBe(0);

    // Pass 2: 200 unauthenticated cycles closed before 5s auth timeout
    for (let i = 0; i < 200; i++) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((resolve) => ws.once("open", resolve));
      ws.close();
      await waitForClose(ws);
    }

    await new Promise((r) => setTimeout(r, 50));

    const diag2 = srv.gatewayDiagnostics?.();
    expect(diag2?.activeTimersCount).toBe(0);
    expect(diag2?.preAuthSocketsCount).toBe(0);

    await srv.stop();
  });

  it("9. Graceful shutdown: closes active sockets with code 1001", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET
    });
    const srv = createGatewayServer(envConfig, gatewayPool);
    const port = await srv.start(0);

    const userId = "cuid_shutdown_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'SD-01', 'Shutdown User', '+919999900050', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userId]
    );

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws.once("open", resolve));
    ws.send(JSON.stringify({ v: 1, event: "auth", id: "auth-sd", payload: { token: createTestToken(userId) } }));
    await waitForMessage(ws, (m) => m.event === "auth:ok");

    const closePromise = waitForClose(ws);
    await srv.stop();
    const closeRes = await closePromise;
    expect(closeRes.code).toBe(1001);
  });

  it("10. TWO gateway processes on different ports: sender on A receives ack, recipient on B gets message", async () => {
    const envConfigA = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      INSTANCE_ID: "gw_instance_A",
      SWEEP_INTERVAL_MS: "30000"
    });
    const envConfigB = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      INSTANCE_ID: "gw_instance_B",
      SWEEP_INTERVAL_MS: "30000"
    });

    const srvA = createGatewayServer(envConfigA, gatewayPool, new ConnectionRegistry());
    const srvB = createGatewayServer(envConfigB, gatewayPool, new ConnectionRegistry());

    const portA = await srvA.start(0);
    const portB = await srvB.start(0);

    const userA = "cuid_multi_user_a";
    const userB = "cuid_multi_user_b";

    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'M-01', 'User A', '+919999900060', 'APPROVED', 'USER'),
              ($2, 'M-02', 'User B', '+919999900061', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userA, userB]
    );

    // User A connects to Instance A
    const wsA = new WebSocket(`ws://127.0.0.1:${portA}`);
    await new Promise((resolve) => wsA.once("open", resolve));
    wsA.send(JSON.stringify({ v: 1, event: "auth", id: "auth-a", payload: { token: createTestToken(userA) } }));
    await waitForMessage(wsA, (m) => m.event === "auth:ok");

    // User B connects to Instance B
    const wsB = new WebSocket(`ws://127.0.0.1:${portB}`);
    await new Promise((resolve) => wsB.once("open", resolve));
    wsB.send(JSON.stringify({ v: 1, event: "auth", id: "auth-b", payload: { token: createTestToken(userB) } }));
    await waitForMessage(wsB, (m) => m.event === "auth:ok");

    // User A on Instance A sends message to User B on Instance B
    const msgId = crypto.randomUUID();
    wsA.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "send-cross",
        payload: {
          id: msgId,
          recipientId: userB,
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("cross-instance payload").toString("base64"),
          ratchetHeader: Buffer.from("cross header").toString("base64")
        }
      })
    );

    // User A gets ack on Instance A
    const ack = await waitForMessage(wsA, (m) => m.event === "message:ack");
    expect(ack.payload.status).toBe("stored");

    // User B gets message on Instance B via Postgres LISTEN/NOTIFY
    const received = await waitForMessage(wsB, (m) => m.event === "message:receive", 1000);
    expect(received.payload.id).toBe(msgId);
    expect(received.payload.senderId).toBe(userA);

    wsA.close();
    wsB.close();
    await srvA.stop();
    await srvB.stop();
  });

  it("11. Cross-instance kick: auth on instance B closes instance A connection with 4001", async () => {
    const envConfigA = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      INSTANCE_ID: "gw_kick_A"
    });
    const envConfigB = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      INSTANCE_ID: "gw_kick_B"
    });

    const srvA = createGatewayServer(envConfigA, gatewayPool, new ConnectionRegistry());
    const srvB = createGatewayServer(envConfigB, gatewayPool, new ConnectionRegistry());

    const portA = await srvA.start(0);
    const portB = await srvB.start(0);

    const userId = "cuid_kick_test_user";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'KICK-01', 'Kick User', '+919999900070', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [userId]
    );

    // Socket 1 connects to Instance A
    const ws1 = new WebSocket(`ws://127.0.0.1:${portA}`);
    await new Promise((resolve) => ws1.once("open", resolve));
    ws1.send(JSON.stringify({ v: 1, event: "auth", id: "auth-1", payload: { token: createTestToken(userId) } }));
    await waitForMessage(ws1, (m) => m.event === "auth:ok");

    // Socket 2 connects to Instance B for same user
    const ws2 = new WebSocket(`ws://127.0.0.1:${portB}`);
    await new Promise((resolve) => ws2.once("open", resolve));

    const kickClosePromise = waitForClose(ws1);
    ws2.send(JSON.stringify({ v: 1, event: "auth", id: "auth-2", payload: { token: createTestToken(userId) } }));
    await waitForMessage(ws2, (m) => m.event === "auth:ok");

    // Socket 1 on Instance A must be kicked with code 4001
    const closeRes = await kickClosePromise;
    expect(closeRes.code).toBe(4001);

    ws2.close();
    await srvA.stop();
    await srvB.stop();
  });

  it("12. Kill LISTEN connection and prove sweep still delivers, then reconnects LISTEN for live push", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      SWEEP_INTERVAL_MS: "30000",
      REDELIVERY_MS: "10000"
    });
    const srv = createGatewayServer(envConfig, gatewayPool, new ConnectionRegistry());
    const port = await srv.start(0);

    const senderId = "cuid_kill_sender";
    const recipientId = "cuid_kill_recipient";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'KILL-01', 'Kill Sender', '+919999900080', 'APPROVED', 'USER'),
              ($2, 'KILL-02', 'Kill Recipient', '+919999900081', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [senderId, recipientId]
    );

    const wsRec = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsRec.once("open", resolve));
    wsRec.send(JSON.stringify({ v: 1, event: "auth", id: "ar", payload: { token: createTestToken(recipientId) } }));
    await waitForMessage(wsRec, (m) => m.event === "auth:ok");

    // Terminate LISTEN connection in Postgres
    await pool.query(`
      SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
      WHERE query LIKE '%LISTEN gw_msg%' AND pid != pg_backend_pid();
    `);

    // Sender inserts message directly into DB
    const msgId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO messages (id, client_msg_id, sender_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header)
       VALUES (gen_random_uuid()::text, $1, $2, $3, 0, 1, decode('abcd', 'hex'), decode('1234', 'hex'))
       RETURNING id;`,
      [msgId, senderId, recipientId]
    );
    await pool.query(
      `INSERT INTO message_deliveries (message_id, recipient_id)
       VALUES ((SELECT id FROM messages WHERE client_msg_id = $1), $2);`,
      [msgId, recipientId]
    );

    // Even though LISTEN was killed, sweep must deliver the message
    const sweepMsgPromise = waitForMessage(wsRec, (m) => m.event === "message:receive", 4000);
    await srv.pubsub.runSweep();
    const msg = await sweepMsgPromise;
    expect(msg.payload.id).toBe(msgId);

    // Gateway reconnects LISTEN within 3s
    let reconnected = false;
    for (let i = 0; i < 30; i++) {
      const res = await pool.query(
        `SELECT pid FROM pg_stat_activity WHERE query LIKE '%LISTEN gw_msg%' AND pid != pg_backend_pid();`
      );
      if (res.rows.length > 0) {
        reconnected = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(reconnected).toBe(true);

    // Small delay for listener subscription to be ready
    await new Promise((r) => setTimeout(r, 100));

    // Connect sender and send live message: with pg_notify and LISTEN handler, delivers immediately via NOTIFY
    const wsSender = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsSender.once("open", resolve));
    wsSender.send(JSON.stringify({ v: 1, event: "auth", id: "as", payload: { token: createTestToken(senderId) } }));
    await waitForMessage(wsSender, (m) => m.event === "auth:ok");

    const liveMsgId = crypto.randomUUID();
    const ackPromise = waitForMessage(wsSender, (m) => m.event === "message:ack");
    const liveMsgPromise = waitForMessage(wsRec, (m) => m.event === "message:receive" && m.payload.id === liveMsgId, 1000);

    wsSender.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "send-live",
        payload: {
          id: liveMsgId,
          recipientId,
          msgType: 0,
          counter: 2,
          ciphertext: Buffer.from("live payload").toString("base64"),
          ratchetHeader: Buffer.from("live header").toString("base64")
        }
      })
    );

    await ackPromise;
    // Receive live message: with pg_notify and LISTEN handler active, arrives immediately (< 1000ms, faster than sweep)
    const liveMsg = await liveMsgPromise;
    expect(liveMsg.payload.id).toBe(liveMsgId);

    wsSender.close();
    wsRec.close();
    await srv.stop();
  });

  it("13. Sweep does not duplicate within REDELIVERY_MS", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      SWEEP_INTERVAL_MS: "150",
      REDELIVERY_MS: "10000" // 10s redelivery window
    });
    const srv = createGatewayServer(envConfig, gatewayPool, new ConnectionRegistry());
    const port = await srv.start(0);

    const senderId = "cuid_nodupe_sender";
    const recipientId = "cuid_nodupe_recipient";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'ND-01', 'ND Sender', '+919999900090', 'APPROVED', 'USER'),
              ($2, 'ND-02', 'ND Recipient', '+919999900091', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [senderId, recipientId]
    );

    // Pre-insert undelivered message
    const msgId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO messages (id, client_msg_id, sender_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header)
       VALUES (gen_random_uuid()::text, $1, $2, $3, 0, 1, decode('abcd', 'hex'), decode('1234', 'hex'));`,
      [msgId, senderId, recipientId]
    );
    await pool.query(
      `INSERT INTO message_deliveries (message_id, recipient_id)
       VALUES ((SELECT id FROM messages WHERE client_msg_id = $1), $2);`,
      [msgId, recipientId]
    );

    const wsRec = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => wsRec.once("open", resolve));

    let receiveCount = 0;
    wsRec.on("message", (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        if (parsed.event === "message:receive" && parsed.payload.id === msgId) {
          receiveCount++;
        }
      } catch {}
    });

    wsRec.send(JSON.stringify({ v: 1, event: "auth", id: "ar", payload: { token: createTestToken(recipientId) } }));
    await waitForMessage(wsRec, (m) => m.event === "auth:ok");

    // Wait 600ms (multiple sweep intervals at 150ms)
    await new Promise((r) => setTimeout(r, 600));

    // Message must be received exactly once
    expect(receiveCount).toBe(1);

    wsRec.close();
    await srv.stop();
  });

  it("14. Batched sweep: user with > 50 undelivered rows does not starve another user in the same sweep", async () => {
    const envConfig = loadEnv({
      DATABASE_URL_TEST: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      SWEEP_INTERVAL_MS: "200",
      REDELIVERY_MS: "10000",
      RATE_LIMIT_BURST: "200",
      RATE_LIMIT_PER_SEC: "100"
    });
    const srv = createGatewayServer(envConfig, gatewayPool, new ConnectionRegistry());
    const port = await srv.start(0);

    const senderId = "cuid_sweep_batch_sender";
    const userA = "cuid_sweep_batch_user_a";
    const userB = "cuid_sweep_batch_user_b";

    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'SB-00', 'Batch Sender', '+919999900100', 'APPROVED', 'USER'),
              ($2, 'SB-01', 'Batch User A', '+919999900101', 'APPROVED', 'USER'),
              ($3, 'SB-02', 'Batch User B', '+919999900102', 'APPROVED', 'USER')
       ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
      [senderId, userA, userB]
    );

    // Connect userA and userB sockets first so they are online
    const wsA = new WebSocket(`ws://127.0.0.1:${port}`);
    const wsB = new WebSocket(`ws://127.0.0.1:${port}`);
    await Promise.all([
      new Promise((resolve) => wsA.once("open", resolve)),
      new Promise((resolve) => wsB.once("open", resolve))
    ]);

    const receivedA: any[] = [];
    const receivedB: any[] = [];
    wsA.on("message", (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        if (parsed.event === "message:receive") receivedA.push(parsed.payload);
      } catch {}
    });
    wsB.on("message", (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        if (parsed.event === "message:receive") receivedB.push(parsed.payload);
      } catch {}
    });

    wsA.send(JSON.stringify({ v: 1, event: "auth", id: "auth-a", payload: { token: createTestToken(userA) } }));
    wsB.send(JSON.stringify({ v: 1, event: "auth", id: "auth-b", payload: { token: createTestToken(userB) } }));
    await Promise.all([
      waitForMessage(wsA, (m) => m.event === "auth:ok"),
      waitForMessage(wsB, (m) => m.event === "auth:ok")
    ]);

    // Pre-insert 60 messages for userA (more than the per-recipient cap of 50) directly into DB
    for (let i = 1; i <= 60; i++) {
      const mId = crypto.randomUUID();
      const cId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO messages (id, client_msg_id, sender_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header)
         VALUES ($1, $2, $3, $4, 0, $5, decode('abcd', 'hex'), decode('1234', 'hex'));`,
        [mId, cId, senderId, userA, i]
      );
      await pool.query(
        `INSERT INTO message_deliveries (message_id, recipient_id) VALUES ($1, $2);`,
        [mId, userA]
      );
    }

    // Pre-insert 1 message for userB directly into DB
    const msgIdB = crypto.randomUUID();
    const clientMsgIdB = crypto.randomUUID();
    await pool.query(
      `INSERT INTO messages (id, client_msg_id, sender_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header)
       VALUES ($1, $2, $3, $4, 0, 1, decode('abcd', 'hex'), decode('1234', 'hex'));`,
      [msgIdB, clientMsgIdB, senderId, userB]
    );
    await pool.query(
      `INSERT INTO message_deliveries (message_id, recipient_id) VALUES ($1, $2);`,
      [msgIdB, userB]
    );

    // Wait for user B to receive their message from the sweep
    await waitForMessage(wsB, (m) => m.event === "message:receive", 2000);
    expect(receivedB.length).toBe(1);
    expect(receivedB[0].id).toBe(clientMsgIdB);

    // User A was capped at exactly 50 messages in this sweep, proving user B was not starved
    expect(receivedA.length).toBe(50);
    for (let i = 0; i < 50; i++) {
      expect(receivedA[i].counter).toBe(i + 1);
    }

    wsA.close();
    wsB.close();
    await srv.stop();
  });
});
