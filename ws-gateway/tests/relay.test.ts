import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadEnv } from "../src/config/env.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createGatewayServer, type GatewayServer } from "../src/server/app.js";
import { assertSafeTestDatabaseUrl, replayMigrations } from "./setup-db.js";

const TEST_DB_URL =
  process.env.DATABASE_URL_TEST || "postgresql://postgres@127.0.0.1:5433/raksha_setu_test";
const TEST_JWT_SECRET =
  "test_secret_key_with_at_least_32_characters_for_hmac_sha256_testing!!";
const TEST_ISSUER = "raksha-setu";
const TEST_AUDIENCE = "raksha-setu-api";

describe("Stage 3 - Real-Time Relay, Transactions, Replay Defense & Backlog", () => {
  let pool: pg.Pool;
  let server: GatewayServer;
  let serverPort: number;

  function createTestToken(userId: string, role = "USER"): string {
    return jwt.sign(
      { userId, role },
      TEST_JWT_SECRET,
      {
        algorithm: "HS256",
        issuer: TEST_ISSUER,
        audience: TEST_AUDIENCE,
        expiresIn: "15m"
      }
    );
  }

  const socketQueues = new WeakMap<WebSocket, any[]>();
  const socketWaiters = new WeakMap<
    WebSocket,
    Array<{ predicate: (msg: any) => boolean; resolve: (msg: any) => void; reject: (err: any) => void }>
  >();

  function attachQueue(ws: WebSocket): void {
    if (socketQueues.has(ws)) return;
    const queue: any[] = [];
    const waiters: Array<{
      predicate: (msg: any) => boolean;
      resolve: (msg: any) => void;
      reject: (err: any) => void;
    }> = [];
    socketQueues.set(ws, queue);
    socketWaiters.set(ws, waiters);

    ws.on("message", (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        const waiterIdx = waiters.findIndex((w) => w.predicate(parsed));
        if (waiterIdx !== -1) {
          const waiter = waiters.splice(waiterIdx, 1)[0];
          waiter.resolve(parsed);
        } else {
          queue.push(parsed);
        }
      } catch (err) {
        if (waiters.length > 0) {
          const waiter = waiters.shift()!;
          waiter.reject(err);
        }
      }
    });

    ws.on("error", (err) => {
      while (waiters.length > 0) {
        const waiter = waiters.shift()!;
        waiter.reject(err);
      }
    });
  }

  function waitForMessage(ws: WebSocket, predicate: (msg: any) => boolean = () => true): Promise<any> {
    attachQueue(ws);
    const queue = socketQueues.get(ws)!;
    const waiters = socketWaiters.get(ws)!;

    const idx = queue.findIndex(predicate);
    if (idx !== -1) {
      return Promise.resolve(queue.splice(idx, 1)[0]);
    }

    return new Promise((resolve, reject) => {
      waiters.push({ predicate, resolve, reject });
    });
  }

  function waitForEvent(ws: WebSocket, eventName: string): Promise<any> {
    return waitForMessage(ws, (msg) => msg.event === eventName);
  }

  function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) => {
      ws.once("close", (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });
  }

  async function connectAndAuth(userId: string): Promise<WebSocket> {
    const ws = new WebSocket(`ws://127.0.0.1:${serverPort}`);
    await new Promise((resolve) => ws.once("open", resolve));
    attachQueue(ws);
    const token = createTestToken(userId);
    ws.send(JSON.stringify({ v: 1, event: "auth", id: `auth-${userId}`, payload: { token } }));
    const authRes = await waitForEvent(ws, "auth:ok");
    expect(authRes.event).toBe("auth:ok");
    expect(authRes.payload.userId).toBe(userId);
    return ws;
  }

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(TEST_DB_URL);
    await replayMigrations(TEST_DB_URL);
    pool = createDatabasePool(TEST_DB_URL);

    const testConfig = loadEnv({
      PORT: "0",
      DATABASE_URL: TEST_DB_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      MAX_PAYLOAD_BYTES: "16384" // 16KB max payload
    });

    server = createGatewayServer(testConfig, pool);
    serverPort = await server.start(0);
  });

  afterAll(async () => {
    if (server) await server.stop();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    await pool.query(`
      DELETE FROM message_deliveries;
      DELETE FROM messages;
      DELETE FROM sender_counters;
      DELETE FROM group_members;
      DELETE FROM groups;
      DELETE FROM users;
    `);
  });

  it("0. Ceiling check: frame exceeding ws maxPayload terminates with 1009 without error frame", async () => {
    const userId = "cuid_user_ceiling";
    await pool.query(
      `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
       VALUES ($1, 'PPO-CEIL', 'Major Ceiling', '+919999900010', 'APPROVED', 'USER');`,
      [userId]
    );

    const ws = await connectAndAuth(userId);

    // Send payload > 16384 bytes ceiling
    const oversizedPayload = "A".repeat(20000);
    ws.send(JSON.stringify({ v: 1, event: "test:ping", payload: { data: oversizedPayload } }));

    // WebSocket library closes with 1009 directly at transport level; no JSON error frame is emitted
    const closeInfo = await waitForClose(ws);
    expect(closeInfo.code).toBe(1009);
  });

  it("1. Idempotency: retrying message:send with same id after lost ack returns identical ack without duplicate row", async () => {
    const senderId = "cuid_sender_idempotent";
    const recipientId = "cuid_recipient_idempotent";
    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${senderId}', 'PPO-IDEM-1', 'Sender A', '+919999900011', 'APPROVED', 'USER'),
      ('${recipientId}', 'PPO-IDEM-2', 'Recipient B', '+919999900012', 'APPROVED', 'USER');
    `);

    const ws = await connectAndAuth(senderId);
    const clientMsgId = crypto.randomUUID();

    const sendFrameObj = {
      v: 1,
      event: "message:send",
      id: "send-1",
      payload: {
        id: clientMsgId,
        recipientId,
        msgType: 0,
        counter: 10,
        ciphertext: Buffer.from("Secret payload").toString("base64"),
        ratchetHeader: Buffer.from("Header").toString("base64")
      }
    };

    // First send
    ws.send(JSON.stringify(sendFrameObj));
    const firstAck = await waitForMessage(ws);
    expect(firstAck.event).toBe("message:ack");
    expect(firstAck.payload.id).toBe(clientMsgId);
    expect(firstAck.payload.status).toBe("stored");

    // Second send (simulating client retry after lost ack)
    ws.send(JSON.stringify({ ...sendFrameObj, id: "send-2" }));
    const secondAck = await waitForMessage(ws);
    expect(secondAck.event).toBe("message:ack");
    expect(secondAck.payload.id).toBe(clientMsgId);
    expect(secondAck.payload.seq).toBe(firstAck.payload.seq);
    expect(secondAck.payload.sentAt).toBe(firstAck.payload.sentAt);

    // Verify DB contains exactly 1 row
    const dbRows = await pool.query(`SELECT id FROM messages WHERE client_msg_id = $1;`, [clientMsgId]);
    expect(dbRows.rows.length).toBe(1);

    ws.close();
  });

  it("2. Stale counter: rejects send with counter <= last_counter and rolls back transaction", async () => {
    const senderId = "cuid_sender_stale";
    const recipientId = "cuid_recipient_stale";
    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${senderId}', 'PPO-STALE-1', 'Sender Stale', '+919999900013', 'APPROVED', 'USER'),
      ('${recipientId}', 'PPO-STALE-2', 'Recipient Stale', '+919999900014', 'APPROVED', 'USER');
    `);

    const ws = await connectAndAuth(senderId);

    // First send with counter 20
    const msgId1 = crypto.randomUUID();
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "msg-1",
        payload: {
          id: msgId1,
          recipientId,
          msgType: 0,
          counter: 20,
          ciphertext: Buffer.from("Message 1").toString("base64"),
          ratchetHeader: Buffer.from("Header 1").toString("base64")
        }
      })
    );
    const ack1 = await waitForMessage(ws);
    expect(ack1.event).toBe("message:ack");

    // Second send with stale counter 20 (equal)
    const msgId2 = crypto.randomUUID();
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "msg-2",
        payload: {
          id: msgId2,
          recipientId,
          msgType: 0,
          counter: 20,
          ciphertext: Buffer.from("Message 2").toString("base64"),
          ratchetHeader: Buffer.from("Header 2").toString("base64")
        }
      })
    );
    const err2 = await waitForMessage(ws);
    expect(err2.event).toBe("error");
    expect(err2.payload.code).toBe("COUNTER_REPLAY");

    // Third send with stale counter 15 (lesser)
    const msgId3 = crypto.randomUUID();
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "msg-3",
        payload: {
          id: msgId3,
          recipientId,
          msgType: 0,
          counter: 15,
          ciphertext: Buffer.from("Message 3").toString("base64"),
          ratchetHeader: Buffer.from("Header 3").toString("base64")
        }
      })
    );
    const err3 = await waitForMessage(ws);
    expect(err3.event).toBe("error");
    expect(err3.payload.code).toBe("COUNTER_REPLAY");

    // Verify rolled back messages were NOT stored
    const checkMsg2 = await pool.query(`SELECT id FROM messages WHERE client_msg_id = $1;`, [msgId2]);
    expect(checkMsg2.rows.length).toBe(0);
    const checkMsg3 = await pool.query(`SELECT id FROM messages WHERE client_msg_id = $1;`, [msgId3]);
    expect(checkMsg3.rows.length).toBe(0);

    ws.close();
  });

  it("3. Sequential socket queue: pipelined sends on single socket process strictly sequentially without counter replay", async () => {
    const senderId = "cuid_concurrent_sender";
    const recipientId = "cuid_concurrent_recipient";
    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${senderId}', 'PPO-CONC-1', 'Sender Conc', '+919999900015', 'APPROVED', 'USER'),
      ('${recipientId}', 'PPO-CONC-2', 'Recipient Conc', '+919999900016', 'APPROVED', 'USER');
    `);

    const ws = await connectAndAuth(senderId);

    const msgId1 = crypto.randomUUID();
    const msgId2 = crypto.randomUUID();

    // Fire sends pipelined on the socket without awaiting first ack
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "c-1",
        payload: {
          id: msgId1,
          recipientId,
          msgType: 0,
          counter: 50,
          ciphertext: Buffer.from("Payload 1").toString("base64"),
          ratchetHeader: Buffer.from("H1").toString("base64")
        }
      })
    );

    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "c-2",
        payload: {
          id: msgId2,
          recipientId,
          msgType: 0,
          counter: 51,
          ciphertext: Buffer.from("Payload 2").toString("base64"),
          ratchetHeader: Buffer.from("H2").toString("base64")
        }
      })
    );

    const res1 = await waitForEvent(ws, "message:ack");
    const res2 = await waitForEvent(ws, "message:ack");

    expect(res1.id).toBe("c-1");
    expect(res1.payload.id).toBe(msgId1);
    expect(res2.id).toBe("c-2");
    expect(res2.payload.id).toBe(msgId2);

    // Both messages stored in database in order
    const dbCheck = await pool.query(
      `SELECT client_msg_id FROM messages WHERE sender_id = $1 ORDER BY seq ASC;`,
      [senderId]
    );
    expect(dbCheck.rows.length).toBe(2);
    expect(dbCheck.rows[0].client_msg_id).toBe(msgId1);
    expect(dbCheck.rows[1].client_msg_id).toBe(msgId2);

    ws.close();
  });

  it("4. Group of 3 with one offline: online member gets real-time message, offline member drains on connect", async () => {
    const userA = "cuid_user_a";
    const userB = "cuid_user_b";
    const userC = "cuid_user_c";
    const groupId = "cuid_group_alpha";

    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${userA}', 'PPO-GRP-A', 'Major Alpha', '+919999900021', 'APPROVED', 'USER'),
      ('${userB}', 'PPO-GRP-B', 'Captain Bravo', '+919999900022', 'APPROVED', 'USER'),
      ('${userC}', 'PPO-GRP-C', 'Lt Charlie', '+919999900023', 'APPROVED', 'USER');

      INSERT INTO groups (id, name, created_by) VALUES ('${groupId}', 'Task Force', '${userA}');

      INSERT INTO group_members (group_id, user_id, wrapped_group_key) VALUES
      ('${groupId}', '${userA}', '\\x01'),
      ('${groupId}', '${userB}', '\\x02'),
      ('${groupId}', '${userC}', '\\x03');
    `);

    // Connect User A and User B (User C remains offline)
    const wsA = await connectAndAuth(userA);
    const wsB = await connectAndAuth(userB);

    // User A sends group message
    const groupMsgId = crypto.randomUUID();
    const rawCiphertext = Buffer.from("Encrypted group payload");
    const rawHeader = Buffer.from("Group ratchet header");

    wsA.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "grp-send-1",
        payload: {
          id: groupMsgId,
          groupId,
          msgType: 0,
          counter: 1,
          ciphertext: rawCiphertext.toString("base64"),
          ratchetHeader: rawHeader.toString("base64")
        }
      })
    );

    // User A receives ack
    const ackA = await waitForEvent(wsA, "message:ack");
    expect(ackA.event).toBe("message:ack");
    expect(ackA.payload.id).toBe(groupMsgId);

    // User B receives real-time receive frame
    const recvB = await waitForEvent(wsB, "message:receive");
    expect(recvB.event).toBe("message:receive");
    expect(recvB.payload.id).toBe(groupMsgId);
    expect(recvB.payload.senderId).toBe(userA);
    expect(recvB.payload.groupId).toBe(groupId);

    // Verify deliveries in DB: User B and User C both have undelivered rows
    const delivRows = await pool.query(
      `SELECT recipient_id, delivered_at FROM message_deliveries
       WHERE message_id = (SELECT id FROM messages WHERE client_msg_id = $1);`,
      [groupMsgId]
    );
    expect(delivRows.rows.length).toBe(2);
    expect(delivRows.rows.every((r) => r.delivered_at === null)).toBe(true);

    // User B acknowledges delivery
    wsB.send(JSON.stringify({ v: 1, event: "message:delivered", payload: { id: groupMsgId } }));
    await new Promise((r) => setTimeout(r, 50)); // let DB update

    const checkDelivB = await pool.query(
      `SELECT delivered_at FROM message_deliveries
       WHERE recipient_id = $1 AND message_id = (SELECT id FROM messages WHERE client_msg_id = $2);`,
      [userB, groupMsgId]
    );
    expect(checkDelivB.rows[0].delivered_at).not.toBeNull();

    // Now User C connects and authenticates -> backlog must drain automatically
    const wsC = await connectAndAuth(userC);

    const backlogC = await waitForEvent(wsC, "message:receive");
    expect(backlogC.event).toBe("message:receive");
    expect(backlogC.payload.id).toBe(groupMsgId);
    expect(backlogC.payload.senderId).toBe(userA);
    expect(backlogC.payload.groupId).toBe(groupId);
    expect(backlogC.payload.senderId).toBe(userA);
    expect(backlogC.payload.groupId).toBe(groupId);

    wsA.close();
    wsB.close();
    wsC.close();
  });

  it("5. Non-member send: rejects message to group if sender is not in group_members", async () => {
    const userA = "cuid_nonmember_sender";
    const userOwner = "cuid_owner";
    const groupId = "cuid_group_restricted";

    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${userA}', 'PPO-NM-1', 'Outsider', '+919999900031', 'APPROVED', 'USER'),
      ('${userOwner}', 'PPO-OWNER', 'Owner', '+919999900032', 'APPROVED', 'USER');

      INSERT INTO groups (id, name, created_by) VALUES ('${groupId}', 'Classified Ops', '${userOwner}');
    `);

    const ws = await connectAndAuth(userA);

    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "nm-1",
        payload: {
          id: crypto.randomUUID(),
          groupId,
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("Secret").toString("base64"),
          ratchetHeader: Buffer.from("Header").toString("base64")
        }
      })
    );

    const res = await waitForMessage(ws);
    expect(res.event).toBe("error");
    expect(res.payload.code).toBe("NOT_A_MEMBER");

    ws.close();
  });

  it("6. Recipient validation: rejects send to nonexistent or non-approved recipient with RECIPIENT_NOT_FOUND", async () => {
    const senderId = "cuid_sender_rec_test";
    const pendingId = "cuid_pending_rec";

    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${senderId}', 'PPO-REC-1', 'Valid Sender', '+919999900041', 'APPROVED', 'USER'),
      ('${pendingId}', 'PPO-REC-2', 'Pending Rec', '+919999900042', 'PENDING', 'USER');
    `);

    const ws = await connectAndAuth(senderId);

    // Nonexistent recipient
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "none-1",
        payload: {
          id: crypto.randomUUID(),
          recipientId: "nonexistent_recipient_id",
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("Hi").toString("base64"),
          ratchetHeader: Buffer.from("H").toString("base64")
        }
      })
    );
    const resNone = await waitForMessage(ws);
    expect(resNone.event).toBe("error");
    expect(resNone.payload.code).toBe("RECIPIENT_NOT_FOUND");

    // Pending recipient
    ws.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        id: "pend-1",
        payload: {
          id: crypto.randomUUID(),
          recipientId: pendingId,
          msgType: 0,
          counter: 2,
          ciphertext: Buffer.from("Hi").toString("base64"),
          ratchetHeader: Buffer.from("H").toString("base64")
        }
      })
    );
    const resPend = await waitForMessage(ws);
    expect(resPend.event).toBe("error");
    expect(resPend.payload.code).toBe("RECIPIENT_NOT_FOUND");

    ws.close();
  });

  it("7. Delivery receipt security: foreign user cannot mark delivery; valid user updates delivery timestamp", async () => {
    const senderId = "cuid_sender_deliv_test";
    const recipientId = "cuid_rec_deliv_test";
    const foreignId = "cuid_foreign_deliv_test";

    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${senderId}', 'PPO-D-1', 'Sender D', '+919999900051', 'APPROVED', 'USER'),
      ('${recipientId}', 'PPO-D-2', 'Rec D', '+919999900052', 'APPROVED', 'USER'),
      ('${foreignId}', 'PPO-D-3', 'Foreign D', '+919999900053', 'APPROVED', 'USER');
    `);

    const wsSender = await connectAndAuth(senderId);
    const msgId = crypto.randomUUID();

    wsSender.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        payload: {
          id: msgId,
          recipientId,
          msgType: 0,
          counter: 1,
          ciphertext: Buffer.from("Confidential").toString("base64"),
          ratchetHeader: Buffer.from("H").toString("base64")
        }
      })
    );
    await waitForMessage(wsSender);

    // Foreign user attempts to acknowledge delivery
    const wsForeign = await connectAndAuth(foreignId);
    wsForeign.send(
      JSON.stringify({
        v: 1,
        event: "message:delivered",
        id: "foreign-ack",
        payload: { id: msgId }
      })
    );
    const foreignRes = await waitForMessage(wsForeign);
    expect(foreignRes.event).toBe("error");
    expect(foreignRes.payload.code).toBe("VALIDATION_FAILED");

    // Real recipient acknowledges delivery
    const wsRec = await connectAndAuth(recipientId);
    wsRec.send(
      JSON.stringify({
        v: 1,
        event: "message:delivered",
        id: "rec-ack",
        payload: { id: msgId }
      })
    );
    await new Promise((r) => setTimeout(r, 50));

    const checkDeliv = await pool.query(
      `SELECT delivered_at FROM message_deliveries
       WHERE recipient_id = $1 AND message_id = (SELECT id FROM messages WHERE client_msg_id = $2);`,
      [recipientId, msgId]
    );
    expect(checkDeliv.rows[0].delivered_at).not.toBeNull();

    wsSender.close();
    wsForeign.close();
    wsRec.close();
  });

  it("8. Ciphertext byte fidelity: binary ciphertext round-trips byte-for-byte identical", async () => {
    const senderId = "cuid_sender_bytes";
    const recipientId = "cuid_rec_bytes";

    await pool.query(`
      INSERT INTO users (id, service_ppo_id, name, phone, status, role) VALUES
      ('${senderId}', 'PPO-B-1', 'Sender Bytes', '+919999900061', 'APPROVED', 'USER'),
      ('${recipientId}', 'PPO-B-2', 'Rec Bytes', '+919999900062', 'APPROVED', 'USER');
    `);

    const wsSender = await connectAndAuth(senderId);
    const wsRec = await connectAndAuth(recipientId);

    // Generate arbitrary binary bytes (including null bytes and full 0-255 spectrum)
    const rawCiphertextBuffer = crypto.randomBytes(64);
    const rawHeaderBuffer = crypto.randomBytes(32);

    const b64Ciphertext = rawCiphertextBuffer.toString("base64");
    const b64Header = rawHeaderBuffer.toString("base64");
    const msgId = crypto.randomUUID();

    wsSender.send(
      JSON.stringify({
        v: 1,
        event: "message:send",
        payload: {
          id: msgId,
          recipientId,
          msgType: 0,
          counter: 1,
          ciphertext: b64Ciphertext,
          ratchetHeader: b64Header
        }
      })
    );

    await waitForMessage(wsSender); // wait for ack
    const receiveFrame = await waitForMessage(wsRec);

    expect(receiveFrame.event).toBe("message:receive");

    // Decode received base64
    const receivedCiphertextBuffer = Buffer.from(receiveFrame.payload.ciphertext, "base64");
    const receivedHeaderBuffer = Buffer.from(receiveFrame.payload.ratchetHeader, "base64");

    // Exact byte equality check
    expect(Buffer.compare(rawCiphertextBuffer, receivedCiphertextBuffer)).toBe(0);
    expect(Buffer.compare(rawHeaderBuffer, receivedHeaderBuffer)).toBe(0);

    // Verify database stored the identical bytea bytes
    const dbCheck = await pool.query<{ ciphertext: Buffer; ratchet_header: Buffer }>(
      `SELECT ciphertext, ratchet_header FROM messages WHERE client_msg_id = $1;`,
      [msgId]
    );
    expect(Buffer.compare(rawCiphertextBuffer, dbCheck.rows[0].ciphertext)).toBe(0);
    expect(Buffer.compare(rawHeaderBuffer, dbCheck.rows[0].ratchet_header)).toBe(0);

    wsSender.close();
    wsRec.close();
  });
});
