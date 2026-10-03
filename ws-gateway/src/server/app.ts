import http from "node:http";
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
import { connectionRegistry } from "./registry.js";
import {
  authPayloadSchema,
  baseWsFrameSchema,
  messageDeliveredPayloadSchema,
  messageSendPayloadSchema,
  type AuthenticatedUser,
  type MessageAckPayload,
  type MessageReceivePayload,
  type WsErrorCode,
  type WsFrame
} from "../types/index.js";

export interface GatewayServer {
  httpServer: http.Server;
  wss: WebSocketServer;
  start: (port: number) => Promise<number>;
  stop: () => Promise<void>;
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

export function createGatewayServer(config: EnvConfig, pool: pg.Pool): GatewayServer {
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
    // The library-level ceiling equals the maximum message size exactly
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
    let isAuthenticated = false;
    let currentUser: AuthenticatedUser | null = null;
    let isTerminated = false;
    let messageQueue = Promise.resolve();

    // Attach session termination helper to clear queue and prevent further processing
    (ws as any).terminateSession = () => {
      isTerminated = true;
      ws.removeAllListeners("message");
      messageQueue = Promise.resolve();
    };

    // 5-second authentication timeout
    const authTimeout = setTimeout(() => {
      if (!isAuthenticated && !isTerminated) {
        logger.warn("WebSocket closed due to authentication timeout");
        sendErrorAndClose(ws, "Authentication timeout", "AUTH_TIMEOUT", 1008);
      }
    }, 5000);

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
        clearTimeout(authTimeout);

        // Register socket as online BEFORE draining backlog; supersede any older sockets
        const superseded = connectionRegistry.register(user.userId, ws);
        for (const oldWs of superseded) {
          (oldWs as any).terminateSession?.();
          sendErrorAndClose(oldWs, "Session superseded by new login", "SESSION_SUPERSEDED", 4001);
        }
        logger.info({ userId: user.userId }, "User authenticated and registered online");

        sendFrame(ws, "auth:ok", { userId: user.userId }, frame.id);

        // Broadcast presence update to co-members
        void connectionRegistry.broadcastPresence(pool, user.userId, true);

        // Drain undelivered messages (delivered_at IS NULL, paged by seq)
        try {
          await drainUndeliveredMessages(pool, user.userId, ws);
        } catch (drainErr) {
          logger.error({ drainErr, userId: user.userId }, "Error draining undelivered messages");
        }

        return;
      }

      // Any other event requires active authentication
      if (!isAuthenticated || !currentUser) {
        sendError(ws, "Authentication required", "AUTH_REQUIRED", frame.id);
        return;
      }

      // 2. message:send Event
      if (frame.event === "message:send") {
        const sendResult = messageSendPayloadSchema.safeParse(frame.payload);
        if (!sendResult.success) {
          sendError(ws, "Validation failed: invalid message payload", "VALIDATION_FAILED", frame.id);
          return;
        }

        const payload = sendResult.data;

        // Target and membership check
        const targetCheck = await validateTargetAndMembership(
          pool,
          currentUser.userId,
          payload.groupId,
          payload.recipientId
        );

        if (targetCheck.error) {
          sendError(ws, targetCheck.error, targetCheck.code!, frame.id);
          return;
        }

        try {
          // Execute single atomic transaction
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
          const ack: MessageAckPayload = {
            id: payload.id,
            status: "stored",
            seq: txRes.seq!,
            sentAt: txRes.sentAt!
          };
          sendFrame(ws, "message:ack", ack, frame.id);

          // Fan-out to online recipients
          const receivePayload: MessageReceivePayload = {
            id: payload.id,
            senderId: currentUser.userId,
            groupId: payload.groupId || null,
            msgType: payload.msgType,
            counter: Number(payload.counter),
            ciphertext: payload.ciphertext,
            ratchetHeader: payload.ratchetHeader,
            sentAt: txRes.sentAt!,
            seq: txRes.seq!
          };

          for (const recId of targetCheck.recipientIds) {
            const recSockets = connectionRegistry.getSocketsForUser(recId);
            for (const recWs of recSockets) {
              sendFrame(recWs, "message:receive", receivePayload);
            }
          }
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
          const updated = await markMessageDelivered(pool, currentUser.userId, delResult.data.id);
          if (!updated) {
            // Unknown or foreign ids return VALIDATION_FAILED without revealing existence
            sendError(ws, "Invalid message identifier", "VALIDATION_FAILED", frame.id);
            return;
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
      clearTimeout(authTimeout);
      if (currentUser) {
        const wentOffline = connectionRegistry.unregister(currentUser.userId, ws);
        if (wentOffline) {
          void connectionRegistry.broadcastPresence(pool, currentUser.userId, false);
        }
      }
    });

    ws.on("error", (err) => {
      logger.error({ err }, "WebSocket client error");
      clearTimeout(authTimeout);
    });
  });

  return {
    httpServer,
    wss,
    start: (port: number) => {
      return new Promise((resolve) => {
        httpServer.listen(port, () => {
          const address = httpServer.address();
          const actualPort = typeof address === "object" && address ? address.port : port;
          logger.info({ port: actualPort }, "WebSocket Gateway listening");
          resolve(actualPort);
        });
      });
    },
    stop: () => {
      return new Promise<void>((resolve, reject) => {
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {}
        }
        wss.close((wsErr) => {
          if (wsErr) {
            logger.warn({ wsErr }, "Error closing WebSocket server");
          }
          httpServer.close((httpErr) => {
            if (httpErr) {
              reject(httpErr);
            } else {
              resolve();
            }
          });
        });
      });
    }
  };
}
