import http from "node:http";
import { randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { WebSocket } from "ws";
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";

const jwtSecret = randomBytes(32).toString("base64");
const refreshSecret = randomBytes(32).toString("base64");

let app: ReturnType<typeof import("../src/app.js")["createApp"]>;
let server: http.Server;
let serverPort: number;

let clearMessageStore: () => void;
let getAllMessagesForTest: () => any[];
let clearConnectedClients: () => void;

const aliceUserId = "cuid_alice_commander_1111";
const bobUserId = "cuid_bob_scout_2222";
const charlieUserId = "cuid_charlie_operative_3333";

let aliceToken: string;
let bobToken: string;
let charlieToken: string;

function makeToken(userId: string): string {
  return jwt.sign(
    { userId, role: "USER" },
    jwtSecret,
    {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "15m"
    }
  );
}

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.PORT = "3001";
  process.env.CORS_ORIGINS = "http://localhost:5173";
  process.env.JWT_SECRET = jwtSecret;
  process.env.JWT_REFRESH_SECRET = refreshSecret;

  const msgController = await import("../src/controllers/message.controller.js");
  clearMessageStore = msgController.clearMessageStore;
  getAllMessagesForTest = msgController.getAllMessagesForTest;

  const wsRelay = await import("../src/services/websocket.relay.js");
  clearConnectedClients = wsRelay.clearConnectedClients;

  const { createApp } = await import("../src/app.js");
  app = createApp();
  server = http.createServer(app);
  wsRelay.initWebSocketRelay(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address !== null) {
        serverPort = address.port;
      }
      resolve();
    });
  });

  aliceToken = makeToken(aliceUserId);
  bobToken = makeToken(bobUserId);
  charlieToken = makeToken(charlieUserId);
});

afterAll(async () => {
  clearConnectedClients();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

beforeEach(() => {
  clearMessageStore();
  clearConnectedClients();
});

describe("Real-Time Encrypted Messaging Relay (Stage 3)", () => {
  // Sample base64 ciphertext simulating libsignal PreKeySignalMessage and SignalMessage
  const samplePreKeyCiphertext =
    "MwIId2Y1YTUyOGYyZWQ1MTFkNDg2YmE2MzFkYzc0OGRiYjcSEAoQ3l/z9jS9A2FjODcxYzg3MjEwARog4gP4KqYm8N3";
  const sampleSignalCiphertext =
    "MgIId2Y1YTUyOGYyZWQ1MTFkNDg2YmE2MzFkYzc0OGRiYjcSEAoQ3l/z9jS9A2FjODcxYzg3MjEwARog4gP4KqYm8N3";

  it("rejects unauthenticated message POST requests", async () => {
    const res = await request(app)
      .post("/api/v1/messages")
      .send({
        recipientId: bobUserId,
        ciphertext: samplePreKeyCiphertext,
        ciphertextType: 3
      });

    expect(res.status).toBe(401);
  });

  it("rejects messages with invalid ciphertext type", async () => {
    const res = await request(app)
      .post("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        recipientId: bobUserId,
        ciphertext: samplePreKeyCiphertext,
        ciphertextType: 99 // Invalid type
      });

    expect(res.status).toBe(400);
  });

  it("strictly enforces sender identity from JWT and rejects client sender spoofing", async () => {
    const res = await request(app)
      .post("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        senderId: charlieUserId, // Attempt to spoof sender
        recipientId: bobUserId,
        ciphertext: samplePreKeyCiphertext,
        ciphertextType: 3
      });

    // Zod strict() rejects unauthorized fields like senderId
    expect(res.status).toBe(400);
  });

  it("queues message for offline recipient and never stores plaintext", async () => {
    const clientMsgId = "client-uuid-999";
    const res = await request(app)
      .post("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        recipientId: bobUserId,
        recipientDeviceId: 1,
        ciphertext: samplePreKeyCiphertext,
        ciphertextType: 3,
        clientMessageId: clientMsgId
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.status).toBe("queued");
    expect(res.body.clientMessageId).toBe(clientMsgId);
    expect(res.body.messageId).toBeDefined();

    // Verify stored message in memory
    const stored = getAllMessagesForTest();
    expect(stored).toHaveLength(1);
    expect(stored[0].senderId).toBe(aliceUserId);
    expect(stored[0].recipientId).toBe(bobUserId);
    expect(stored[0].ciphertext).toBe(samplePreKeyCiphertext);
    expect(stored[0].ciphertextType).toBe(3);
    expect(stored[0].delivered).toBe(false);

    // Cryptographic invariant: ZERO plaintext stored
    const jsonDump = JSON.stringify(stored[0]);
    expect(jsonDump).not.toContain("plaintext");
    expect(jsonDump).not.toContain("secret");
  });

  it("retrieves queued messages only for the intended authenticated recipient", async () => {
    // Alice sends to Bob
    await request(app)
      .post("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        recipientId: bobUserId,
        ciphertext: samplePreKeyCiphertext,
        ciphertextType: 3,
        clientMessageId: "msg-for-bob"
      });

    // Charlie queries messages -> should receive NOTHING
    const charlieRes = await request(app)
      .get("/api/v1/messages")
      .set("Authorization", `Bearer ${charlieToken}`);

    expect(charlieRes.status).toBe(200);
    expect(charlieRes.body.messages).toHaveLength(0);

    // Bob queries messages -> should receive Alice's message
    const bobRes = await request(app)
      .get("/api/v1/messages")
      .set("Authorization", `Bearer ${bobToken}`);

    expect(bobRes.status).toBe(200);
    expect(bobRes.body.messages).toHaveLength(1);
    expect(bobRes.body.messages[0].senderId).toBe(aliceUserId);
    expect(bobRes.body.messages[0].ciphertext).toBe(samplePreKeyCiphertext);
    expect(bobRes.body.messages[0].ciphertextType).toBe(3);
  });

  it("acknowledges delivered messages and marks them delivered", async () => {
    // Send message to Bob
    const sendRes = await request(app)
      .post("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        recipientId: bobUserId,
        ciphertext: sampleSignalCiphertext,
        ciphertextType: 2
      });

    const messageId = sendRes.body.messageId;

    // Bob acknowledges message
    const ackRes = await request(app)
      .post("/api/v1/messages/ack")
      .set("Authorization", `Bearer ${bobToken}`)
      .send({
        messageIds: [messageId]
      });

    expect(ackRes.status).toBe(200);
    expect(ackRes.body.acknowledgedCount).toBe(1);

    // Bob queries unread -> should be empty
    const unreadRes = await request(app)
      .get("/api/v1/messages?unreadOnly=true")
      .set("Authorization", `Bearer ${bobToken}`);

    expect(unreadRes.body.messages).toHaveLength(0);
  });

  it("delivers messages in real-time over WebSocket when recipient is connected", async () => {
    // 1. Connect Bob via WebSocket
    const bobWs = new WebSocket(`ws://127.0.0.1:${serverPort}/ws?token=${bobToken}`);
    const receivedMessages: any[] = [];

    bobWs.on("message", (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        receivedMessages.push(data);
      } catch {
        // ignore
      }
    });

    await new Promise<void>((resolve, reject) => {
      bobWs.on("open", () => resolve());
      bobWs.on("error", reject);
    });

    // Wait for auth confirmation frame
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Timed out waiting for WS authentication frame"));
      }, 3000);

      const interval = setInterval(() => {
        if (receivedMessages.some((m) => m.type === "authenticated")) {
          clearInterval(interval);
          clearTimeout(timeout);
          resolve();
        }
      }, 20);
    });

    // 2. Alice sends message to Bob via REST
    const sendRes = await request(app)
      .post("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        recipientId: bobUserId,
        ciphertext: sampleSignalCiphertext,
        ciphertextType: 2,
        clientMessageId: "ws-realtime-1"
      });

    expect(sendRes.status).toBe(201);
    expect(sendRes.body.status).toBe("delivered");

    // 3. Bob should have received the message over WebSocket
    await new Promise<void>((resolve) => {
      const interval = setInterval(() => {
        if (receivedMessages.some((m) => m.type === "message")) {
          clearInterval(interval);
          resolve();
        }
      }, 50);
    });

    const wsMsg = receivedMessages.find((m) => m.type === "message");
    expect(wsMsg).toBeDefined();
    expect(wsMsg.senderId).toBe(aliceUserId);
    expect(wsMsg.recipientId).toBe(bobUserId);
    expect(wsMsg.ciphertext).toBe(sampleSignalCiphertext);
    expect(wsMsg.ciphertextType).toBe(2);
    expect(wsMsg.clientMessageId).toBe("ws-realtime-1");

    // 4. Test bidirectional WebSocket send: Bob replies to Alice via WebSocket frame
    bobWs.send(
      JSON.stringify({
        type: "send_message",
        recipientId: aliceUserId,
        recipientDeviceId: 1,
        ciphertext: sampleSignalCiphertext,
        ciphertextType: 2,
        clientMessageId: "ws-reply-from-bob"
      })
    );

    // Wait for send_ack frame back to Bob
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Timed out waiting for send_ack"));
      }, 3000);

      const interval = setInterval(() => {
        if (receivedMessages.some((m) => m.type === "send_ack")) {
          clearInterval(interval);
          clearTimeout(timeout);
          resolve();
        }
      }, 20);
    });

    const ack = receivedMessages.find((m) => m.type === "send_ack");
    expect(ack).toBeDefined();
    expect(ack.clientMessageId).toBe("ws-reply-from-bob");

    // Alice queries REST messages -> should see Bob's reply
    const aliceRes = await request(app)
      .get("/api/v1/messages")
      .set("Authorization", `Bearer ${aliceToken}`);

    expect(aliceRes.status).toBe(200);
    expect(aliceRes.body.messages.some((m: any) => m.clientMessageId === "ws-reply-from-bob")).toBe(true);

    bobWs.close();
  });
});
