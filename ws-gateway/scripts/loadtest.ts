import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import jwt from "jsonwebtoken";
import pg from "pg";
import { WebSocket } from "ws";

// Notice for user
console.log("NOTE: Run `ulimit -n 10240` in your shell before running load tests with >200 sockets (macOS default limit is 256).");
console.log("These metrics reflect single-machine local loopback performance, not a distributed production benchmark.\n");

const DB_URL = process.env.DATABASE_URL_TEST || "postgresql://postgres@127.0.0.1:5433/raksha_setu_test";
const JWT_SECRET = process.env.JWT_SECRET || "loadtest_throwaway_secret_key_at_least_32_chars!!";
const GATEWAY_URL = process.env.GATEWAY_URL || "ws://127.0.0.1:3001";

const NUM_SOCKETS = Number(process.env.LOADTEST_SOCKETS || process.argv[2] || 500);
const TARGET_RATE = Number(process.env.LOADTEST_RATE || process.argv[3] || 200); // msgs/sec
const DURATION_SECONDS = Number(process.env.LOADTEST_DURATION || process.argv[4] || 10);

if (!DB_URL.includes("test") && !DB_URL.includes("scratch")) {
  console.error("SAFETY REFUSAL: DATABASE_URL_TEST must contain 'test' or 'scratch'. Never run load tests against development/production data.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: DB_URL,
  max: 10
});

function createToken(userId: string): string {
  return jwt.sign(
    { userId, role: "USER" },
    JWT_SECRET,
    {
      algorithm: "HS256",
      issuer: "raksha-setu",
      audience: "raksha-setu-api",
      expiresIn: "1h"
    }
  );
}

async function seedUsers(count: number): Promise<string[]> {
  console.log(`Seeding ${count} throwaway users in test DB...`);
  const userIds: string[] = [];
  const client = await pool.connect();

  try {
    await client.query("BEGIN;");
    for (let i = 0; i < count; i++) {
      const id = `cuid_load_${i}`;
      userIds.push(id);
      await client.query(
        `INSERT INTO users (id, service_ppo_id, name, phone, status, role)
         VALUES ($1, $2, $3, $4, 'APPROVED', 'USER')
         ON CONFLICT (id) DO UPDATE SET status = 'APPROVED';`,
        [id, `LOAD-${i}`, `Load User ${i}`, `+91980000${i.toString().padStart(4, "0")}`]
      );
    }
    await client.query("COMMIT;");
  } catch (err) {
    await client.query("ROLLBACK;");
    throw err;
  } finally {
    client.release();
  }

  return userIds;
}

async function cleanupUsers(userIds: string[]): Promise<void> {
  console.log("Cleaning up throwaway test data...");
  try {
    await pool.query(`DELETE FROM message_deliveries WHERE recipient_id = ANY($1::text[]);`, [userIds]);
    await pool.query(`DELETE FROM messages WHERE sender_id = ANY($1::text[]) OR recipient_id = ANY($1::text[]);`, [userIds]);
    await pool.query(`DELETE FROM sender_counters WHERE sender_id = ANY($1::text[]);`, [userIds]);
    await pool.query(`DELETE FROM users WHERE id = ANY($1::text[]);`, [userIds]);
  } catch (err) {
    console.warn("Cleanup warning:", err);
  }
}

async function run(): Promise<void> {
  const rssBefore = process.memoryUsage().rss / (1024 * 1024);
  const userIds = await seedUsers(NUM_SOCKETS);

  console.log(`Connecting ${NUM_SOCKETS} WebSockets to ${GATEWAY_URL}...`);
  const sockets: WebSocket[] = [];
  const pendingAcks = new Map<string, number>();
  const latencies: number[] = [];
  let droppedCount = 0;

  try {
    // Connect & authenticate all sockets
    for (let i = 0; i < NUM_SOCKETS; i++) {
      const ws = new WebSocket(GATEWAY_URL);
      const userId = userIds[i];

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Connection timeout")), 5000);
        ws.once("open", () => {
          ws.send(JSON.stringify({ v: 1, event: "auth", id: `auth-${i}`, payload: { token: createToken(userId) } }));
        });
        ws.on("message", function handler(data) {
          try {
            const frame = JSON.parse(data.toString());
            if (frame.event === "auth:ok") {
              clearTimeout(timeout);
              ws.off("message", handler);
              resolve();
            }
          } catch {}
        });
        ws.once("error", reject);
      });

      ws.on("message", (data) => {
        try {
          const frame = JSON.parse(data.toString());
          if (frame.event === "message:ack" && frame.payload?.id) {
            const start = pendingAcks.get(frame.payload.id);
            if (start) {
              latencies.push(performance.now() - start);
              pendingAcks.delete(frame.payload.id);
            }
          }
        } catch {}
      });

      sockets.push(ws);
    }

    console.log(`All ${NUM_SOCKETS} sockets authenticated. Starting traffic: ${TARGET_RATE} msg/s for ${DURATION_SECONDS}s...`);

    const intervalMs = 1000 / TARGET_RATE;
    const totalMessages = TARGET_RATE * DURATION_SECONDS;
    let sentCount = 0;

    const startTime = performance.now();

    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (sentCount >= totalMessages) {
          clearInterval(timer);
          resolve();
          return;
        }

        const senderIdx = sentCount % NUM_SOCKETS;
        const recIdx = (sentCount + 1) % NUM_SOCKETS;
        const ws = sockets[senderIdx];
        const msgId = crypto.randomUUID();

        pendingAcks.set(msgId, performance.now());
        ws.send(
          JSON.stringify({
            v: 1,
            event: "message:send",
            id: `send-${sentCount}`,
            payload: {
              id: msgId,
              recipientId: userIds[recIdx],
              msgType: 0,
              counter: Math.floor(sentCount / NUM_SOCKETS) + 1,
              ciphertext: Buffer.from("load test payload").toString("base64"),
              ratchetHeader: Buffer.from("load header").toString("base64")
            }
          })
        );

        sentCount++;
      }, intervalMs);
    });

    // Allow in-flight acks to arrive
    console.log("Waiting up to 3s for final in-flight ACKs...");
    await new Promise((r) => setTimeout(r, 3000));

    droppedCount = pendingAcks.size;
    const rssAfter = process.memoryUsage().rss / (1024 * 1024);

    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
    const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
    const p99 = latencies[Math.floor(latencies.length * 0.99)] || 0;

    console.log("\n=======================================================");
    console.log("             LOAD TEST RESULTS SUMMARY                 ");
    console.log("=======================================================");
    console.log(`Sockets Connected:      ${NUM_SOCKETS}`);
    console.log(`Messages Dispatched:    ${sentCount}`);
    console.log(`Messages Acknowledged:  ${latencies.length}`);
    console.log(`Messages Dropped:       ${droppedCount} (${((droppedCount / sentCount) * 100).toFixed(2)}%)`);
    console.log(`p50 ACK Latency:        ${p50.toFixed(2)} ms`);
    console.log(`p95 ACK Latency:        ${p95.toFixed(2)} ms`);
    console.log(`p99 ACK Latency:        ${p99.toFixed(2)} ms`);
    console.log(`Memory RSS Before:      ${rssBefore.toFixed(2)} MB`);
    console.log(`Memory RSS After:       ${rssAfter.toFixed(2)} MB (Delta: +${(rssAfter - rssBefore).toFixed(2)} MB)`);
    console.log(`Database Pool Usage:    Total=${pool.totalCount}, Idle=${pool.idleCount}, Waiting=${pool.waitingCount}`);
    console.log("=======================================================\n");
  } finally {
    for (const ws of sockets) {
      try {
        ws.close();
      } catch {}
    }
    await cleanupUsers(userIds);
    await pool.end();
  }
}

run().catch((err) => {
  console.error("Load test error:", err);
  pool.end().finally(() => process.exit(1));
});
