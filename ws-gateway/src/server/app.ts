import http from "node:http";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { WebSocket, WebSocketServer } from "ws";
import { checkUserApproved, verifyJwtToken } from "../auth/jwt.js";
import { logger } from "../config/logger.js";
import type { EnvConfig } from "../config/env.js";
import {
  drainUndeliveredMessages,
  executeSendMessageTransaction,
  markMessageDelivered,
  validateTargetAndMembership
} from "../handlers/messages.js";
import { ConnectionRegistry, connectionRegistry } from "./registry.js";
import { PubSubCoordinator } from "./pubsub.js";
import {
  authPayloadSchema,
  baseWsFrameSchema,
  messageDeliveredPayloadSchema,
  messageSendPayloadSchema,
  type AuthenticatedUser,
  type MessageAckPayload,
  type WsErrorCode,
  type WsFrame
} from "../types/index.js";

export interface GatewayServer {
  httpServer: http.Server;
  wss: WebSocketServer;
  pubsub: PubSubCoordinator;
  start: (port: number) => Promise<number>;
  stop: () => Promise<void>;
  gatewayDiagnostics?: () => { activeTimersCount: number; preAuthSocketsCount: number };
}

export function sendFrame<T>(ws: WebSocket, event: string, payload: T, id?: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    const frame: WsFrame<T> = {
      v: 1,
      event,
      id,
      payload
    };
    ws.send(JSON.stringify(frame));
  }
}

export function sendError(ws: WebSocket, error: string, code: WsErrorCode, id?: string): void {
  sendFrame(ws, "error", { error, code }, id);
}

export function sendErrorAndClose(
  ws: WebSocket,
  error: string,
  code: WsErrorCode,
  closeCode = 1008,
  id?: string
): void {
  sendError(ws, error, code, id);
  setTimeout(() => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CLOSING) {
      ws.close(closeCode, code);
    }
  }, 25);
}

const PRE_AUTH_MAX_BYTES = 4096; // 4KB maximum frame size before authentication

function getClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy && req.headers["x-forwarded-for"]) {
    const raw = req.headers["x-forwarded-for"];
    const first = Array.isArray(raw) ? raw[0] : raw.split(",")[0];
    return first.trim();
  }
  return req.socket.remoteAddress || "127.0.0.1";
}

export function createGatewayServer(config: EnvConfig, pool: pg.Pool, registry: ConnectionRegistry = connectionRegistry): GatewayServer {
  const dbUrl = config.DATABASE_URL_TEST || config.DATABASE_URL;
  const pubsub = new PubSubCoordinator(dbUrl, config, pool, registry);
  const preAuthSocketsByIp = new Map<string, Set<WebSocket>>();
  const activeConnectionTimers = new Set<NodeJS.Timeout>();

  const getDiagnostics = () => {
    let preAuthCount = 0;
    for (const s of preAuthSocketsByIp.values()) {
      preAuthCount += s.size;
    }
    return {
      activeTimersCount: activeConnectionTimers.size,
      preAuthSocketsCount: preAuthCount
    };
  };

  const httpServer = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Route not found", code: "NOT_FOUND" }));
  });

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: config.MAX_PAYLOAD_BYTES,
    verifyClient: (info, callback) => {
      const origin = info.origin || info.req.headers.origin;
      // Missing Origin is explicitly permitted for native mobile / non-browser clients
      if (!origin) {
        callback(true);
        return;
      }

      // Enforce ALLOWED_ORIGINS only when Origin header is present
      if (config.ALLOWED_ORIGINS.includes(origin)) {
        callback(true);
        return;
      }

      logger.warn({ origin }, "Connection rejected: origin not in ALLOWED_ORIGINS");
      callback(false, 403, "Origin not allowed");
    }
  });

  wss.on("connection", (ws, req) => {
    const clientIp = getClientIp(req, config.TRUST_PROXY);
    let ipSet = preAuthSocketsByIp.get(clientIp);
    if (!ipSet) {
      ipSet = new Set<WebSocket>();
      preAuthSocketsByIp.set(clientIp, ipSet);
    }

    // Pre-auth connection limit per IP
    if (ipSet.size >= config.PRE_AUTH_MAX_SOCKETS_PER_IP) {
      logger.warn({ ip: clientIp }, "Excess unauthenticated socket closed immediately");
      ws.close(1008, "Too many unauthenticated sockets for this IP");
      return;
    }
    ipSet.add(ws);

    let isAuthenticated = false;
    let currentUser: AuthenticatedUser | null = null;
    let isTerminated = false;
    let messageQueue = Promise.resolve();
    (ws as any).drainQueue = () => messageQueue;
    let isAlive = true;

    // Rate limiting state (token bucket)
    let tokens = config.RATE_LIMIT_BURST;
    let lastRefill = Date.now();
    let violationTimestamps: number[] = [];

    const removePreAuthSocket = () => {
      ipSet.delete(ws);
      if (preAuthSocketsByIp.get(clientIp) === ipSet && ipSet.size === 0) {
        preAuthSocketsByIp.delete(clientIp);
      }
    };

    // Track active timers for leak-free cleanup
    const socketTimers = new Set<NodeJS.Timeout>();
    const addTimer = (t: NodeJS.Timeout) => {
      socketTimers.add(t);
      activeConnectionTimers.add(t);
      return t;
    };
    const removeTimer = (t: NodeJS.Timeout) => {
      clearTimeout(t);
      clearInterval(t as any);
      socketTimers.delete(t);
      activeConnectionTimers.delete(t);
    };
    const clearAllTimers = () => {
      for (const t of socketTimers) {
        clearTimeout(t);
        clearInterval(t as any);
        activeConnectionTimers.delete(t);
      }
      socketTimers.clear();
    };

    // Attach session termination helper
    (ws as any).terminateSession = () => {
      isTerminated = true;
      ws.removeAllListeners("message");
      messageQueue = Promise.resolve();
      clearAllTimers();
      removePreAuthSocket();
    };

    (ws as any).pushedMessages = new Map<string, number>();

    // Heartbeat: pong listener
    ws.on("pong", () => {
      isAlive = true;
    });

    // Heartbeat ping interval
    const pingInterval = setInterval(() => {
      if (!isAlive) {
        logger.warn("WebSocket heartbeat missed pong; terminating connection");
        ws.terminate();
        return;
      }
      isAlive = false;
      ws.ping();
    }, config.PING_INTERVAL_MS);
    addTimer(pingInterval as unknown as NodeJS.Timeout);

    // 5-second authentication timeout
    const authTimeout = setTimeout(() => {
      if (!isAuthenticated && !isTerminated) {
        logger.warn("WebSocket closed due to authentication timeout");
        sendErrorAndClose(ws, "Authentication timeout", "AUTH_TIMEOUT", 1008);
      }
    }, 5000);
    addTimer(authTimeout);

    const handleMessage = async (data: any, isBinary: boolean) => {
      if (isTerminated || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        return;
      }
      const byteLength = Buffer.isBuffer(data)
        ? data.length
        : Array.isArray(data)
          ? data.reduce((acc, chunk) => acc + chunk.length, 0)
          : Buffer.byteLength(data.toString());

      // Reject frames over 4KB before authentication
      if (!isAuthenticated && byteLength > PRE_AUTH_MAX_BYTES) {
        logger.warn({ byteLength }, "Unauthenticated frame exceeds pre-auth limit");
        sendErrorAndClose(ws, "Payload exceeds pre-auth limit", "PAYLOAD_TOO_LARGE", 1009);
        return;
      }

      if (isBinary) {
        sendError(ws, "Binary frames not supported; use JSON text frames", "VALIDATION_FAILED");
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(data.toString("utf8"));
      } catch {
        sendError(ws, "Malformed JSON frame", "VALIDATION_FAILED");
        return;
      }

      const frameResult = baseWsFrameSchema.safeParse(parsedJson);
      if (!frameResult.success) {
        sendError(ws, "Invalid frame envelope structure", "VALIDATION_FAILED");
        return;
      }

      const frame = frameResult.data;

      // Rate limit check on authenticated connections
      if (isAuthenticated) {
        const now = Date.now();
        const elapsedSec = (now - lastRefill) / 1000;
        tokens = Math.min(config.RATE_LIMIT_BURST, tokens + elapsedSec * config.RATE_LIMIT_PER_SEC);
        lastRefill = now;

        if (tokens < 1) {
          violationTimestamps.push(now);
          violationTimestamps = violationTimestamps.filter((t) => now - t <= 10000);
          if (violationTimestamps.length >= 3) {
            logger.warn({ userId: currentUser?.userId }, "Client exceeded rate limit 3 times in 10s; closing with 4005");
            sendError(ws, "Too many rate limit violations", "RATE_LIMITED", frame.id);
            ws.close(4005, "RATE_LIMITED");
            return;
          }
          sendError(ws, "Rate limit exceeded", "RATE_LIMITED", frame.id);
          return;
        }
        tokens -= 1;
      }

      // 1. Auth Event
      if (frame.event === "auth") {
        if (isAuthenticated) {
          sendError(ws, "Already authenticated", "VALIDATION_FAILED", frame.id);
          return;
        }

        const payloadResult = authPayloadSchema.safeParse(frame.payload);
        if (!payloadResult.success) {
          sendError(ws, "Invalid auth payload", "VALIDATION_FAILED", frame.id);
          return;
        }

        let user: AuthenticatedUser;
        try {
          user = verifyJwtToken(payloadResult.data.token, config.JWT_SECRET);
        } catch {
          sendErrorAndClose(ws, "Invalid authentication token", "AUTH_INVALID", 1008, frame.id);
          return;
        }

        // Verify user approval status in PostgreSQL
        try {
          const approved = await checkUserApproved(pool, user.userId);
          if (!approved) {
            sendErrorAndClose(ws, "User account is not approved", "USER_NOT_APPROVED", 1008, frame.id);
            return;
          }
        } catch (dbErr) {
          logger.error({ dbErr }, "Database error verifying user approval");
          sendErrorAndClose(ws, "Internal server error", "INTERNAL", 1011, frame.id);
          return;
        }

        // Authentication successful
        isAuthenticated = true;
        currentUser = user;
        removeTimer(authTimeout);
        removePreAuthSocket();

        const connId = randomUUID();
        (ws as any).connId = connId;

        // Register socket as online BEFORE draining backlog; supersede any older sockets
        const superseded = registry.register(user.userId, ws, connId);
        for (const oldWs of superseded) {
          (oldWs as any).terminateSession?.();
          sendErrorAndClose(oldWs, "Session superseded by new login", "SESSION_SUPERSEDED", 4001);
        }
        logger.info({ userId: user.userId, connId }, "User authenticated and registered online");

        sendFrame(ws, "auth:ok", { userId: user.userId }, frame.id);

        // Notify other instances of session kick and presence
        void pubsub.broadcastKick(user.userId, connId);
        void pubsub.broadcastPresenceUpdate(user.userId, true);
        void registry.broadcastPresence(pool, user.userId, true);

        // Schedule token expiration closure at JWT exp
        if (user.exp) {
          const msUntilExp = user.exp * 1000 - Date.now();
          if (msUntilExp <= 0) {
            sendErrorAndClose(ws, "Authentication token expired", "AUTH_INVALID", 1008, frame.id);
            return;
          }
          const safeDelay = Math.min(msUntilExp, 2147483647);
          const expTimer = setTimeout(() => {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CLOSING) {
              sendError(ws, "Authentication token expired", "TOKEN_EXPIRED");
              ws.close(4003, "TOKEN_EXPIRED");
            }
          }, safeDelay);
          addTimer(expTimer);
        }

        // Drain undelivered messages (delivered_at IS NULL, paged by seq)
        try {
          await drainUndeliveredMessages(pool, user.userId, ws, config.SEND_BUFFER_HIGH_WATER);
        } catch (drainErr) {
          logger.error({ drainErr, userId: user.userId }, "Error draining undelivered messages");
        }

        return;
      }

      // Reject unauthenticated requests for all other events
      if (!isAuthenticated || !currentUser) {
        sendErrorAndClose(ws, "Authentication required", "AUTH_REQUIRED", 1008, frame.id);
        return;
      }

      // 2. message:send Event
      if (frame.event === "message:send") {
        const payloadParse = messageSendPayloadSchema.safeParse(frame.payload);
        if (!payloadParse.success) {
          sendError(ws, payloadParse.error.errors[0]?.message || "Validation failed", "VALIDATION_FAILED", frame.id);
          return;
        }

        const payload = payloadParse.data;

        // Target validation
        let targetCheck;
        try {
          targetCheck = await validateTargetAndMembership(
            pool,
            currentUser.userId,
            payload.groupId,
            payload.recipientId
          );
        } catch (targetErr) {
          logger.error({ targetErr }, "Error validating target or membership");
          sendError(ws, "Internal server error", "INTERNAL", frame.id);
          return;
        }

        if (targetCheck.error) {
          sendError(ws, targetCheck.error, targetCheck.code || "VALIDATION_FAILED", frame.id);
          return;
        }

        try {
          // Execute single atomic transaction (NOTIFY gw_msg is sent inside transaction before commit)
          const txRes = await executeSendMessageTransaction(pool, {
            clientMsgId: payload.id,
            senderId: currentUser.userId,
            groupId: payload.groupId,
            recipientId: payload.recipientId,
            msgType: payload.msgType,
            counter: payload.counter,
            ciphertext: payload.ciphertext,
            ratchetHeader: payload.ratchetHeader,
            recipientIds: targetCheck.recipientIds
          });

          // Check sender approval revocation
          if (txRes.isUserNotApproved) {
            sendError(ws, "User account is not approved", "USER_NOT_APPROVED", frame.id);
            return;
          }

          // Check replay counter failure
          if (txRes.isReplay) {
            sendError(ws, "Counter replay detected", "COUNTER_REPLAY", frame.id);
            return;
          }

          // Idempotent duplicate re-ack
          if (txRes.isDuplicate) {
            const ack: MessageAckPayload = {
              id: payload.id,
              status: "stored",
              seq: txRes.seq!,
              sentAt: txRes.sentAt!
            };
            sendFrame(ws, "message:ack", ack, frame.id);
            return;
          }

          // New message stored successfully: ACK sender first
          // Delivery to online recipients is handled uniformly via the pg_notify('gw_msg') listener
          const ack: MessageAckPayload = {
            id: payload.id,
            status: "stored",
            seq: txRes.seq!,
            sentAt: txRes.sentAt!
          };
          sendFrame(ws, "message:ack", ack, frame.id);
        } catch (txErr) {
          logger.error({ txErr }, "Error executing message send transaction");
          sendError(ws, "Internal server error", "INTERNAL", frame.id);
        }

        return;
      }

      // 3. message:delivered Event
      if (frame.event === "message:delivered") {
        const delResult = messageDeliveredPayloadSchema.safeParse(frame.payload);
        if (!delResult.success) {
          sendError(ws, "Invalid message identifier", "VALIDATION_FAILED", frame.id);
          return;
        }

        try {
          const updated = await markMessageDelivered(
            pool,
            currentUser.userId,
            delResult.data.id,
            delResult.data.senderId
          );
          if (!updated) {
            // Unknown or foreign ids return VALIDATION_FAILED without revealing existence
            sendError(ws, "Invalid message identifier", "VALIDATION_FAILED", frame.id);
            return;
          }

          const pushedMap = (ws as any).pushedMessages as Map<string, number> | undefined;
          if (pushedMap) {
            pushedMap.delete(delResult.data.id);
          }
        } catch (dbErr) {
          logger.error({ dbErr }, "Error marking message delivered");
          sendError(ws, "Internal server error", "INTERNAL", frame.id);
        }

        return;
      }

      // 4. Test Event
      if (frame.event === "test:ping") {
        sendFrame(ws, "test:pong", frame.payload, frame.id);
        return;
      }

      sendError(ws, `Unsupported event: ${frame.event}`, "VALIDATION_FAILED", frame.id);
    };

    // Sequential Promise Queue per connection
    ws.on("message", (data, isBinary) => {
      if (isTerminated || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        return;
      }
      messageQueue = messageQueue
        .then(() => {
          if (isTerminated || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
            return;
          }
          return handleMessage(data, isBinary);
        })
        .catch((err) => {
          logger.error({ err }, "Unhandled error in socket message queue");
        });
    });

    ws.on("close", () => {
      clearAllTimers();
      removePreAuthSocket();
      if (currentUser) {
        const wentOffline = registry.unregister(currentUser.userId, ws);
        if (wentOffline) {
          void pubsub.broadcastPresenceUpdate(currentUser.userId, false);
          void registry.broadcastPresence(pool, currentUser.userId, false);
        }
      }
    });

    ws.on("error", (err) => {
      logger.error({ err }, "WebSocket client error");
      clearAllTimers();
      removePreAuthSocket();
    });
  });

  return {
    httpServer,
    wss,
    pubsub,
    start: async (port: number) => {
      await pubsub.start();
      return new Promise((resolve) => {
        httpServer.listen(port, () => {
          const address = httpServer.address();
          const actualPort = typeof address === "object" && address ? address.port : port;
          logger.info({ port: actualPort, instanceId: config.INSTANCE_ID }, "WebSocket Gateway listening");
          resolve(actualPort);
        });
      });
    },
    stop: async () => {
      // 1. Stop accepting new connections
      const closeHttp = new Promise<void>((resolve) => httpServer.close(() => resolve()));
      const closeWss = new Promise<void>((resolve) => wss.close(() => resolve()));

      // 2. Close active client sockets with close code 1001 (Going Away) and collect in-flight queues
      const queuePromises: Promise<void>[] = [];
      for (const client of wss.clients) {
        if (typeof (client as any).drainQueue === "function") {
          queuePromises.push((client as any).drainQueue());
        }
        try {
          if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
            client.close(1001, "Server shutting down");
          }
        } catch {}
      }

      // 3. Drain in-flight message queues (timeout <= 10s)
      if (queuePromises.length > 0) {
        const drainTimeout = new Promise<void>((resolve) => setTimeout(resolve, 10000));
        await Promise.race([
          Promise.all(queuePromises).catch(() => {}),
          drainTimeout
        ]);
      }

      // Wait for servers to close completely
      await Promise.all([closeHttp, closeWss]);

      // 4. Stop pubsub coordinator and background intervals
      await pubsub.stop();
    },
    gatewayDiagnostics: getDiagnostics
  };
}
