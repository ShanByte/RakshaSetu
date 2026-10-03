import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer, IncomingMessage } from "node:http";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export interface WebSocketAuthPayload {
  userId: string;
  role: string;
}

export interface RelayMessagePayload {
  type: "message";
  id: string;
  senderId: string;
  senderDeviceId: number;
  recipientId: string;
  recipientDeviceId: number;
  ciphertext: string;
  ciphertextType: number;
  timestamp: number;
  clientMessageId?: string;
}

export interface DeliveryAckPayload {
  type: "delivery_ack";
  messageId: string;
  clientMessageId?: string;
  deliveredAt: string;
}

// User ID -> Active WebSocket connections
const connectedClients = new Map<string, Set<WebSocket>>();

export function getConnectedClientCount(): number {
  let count = 0;
  for (const set of connectedClients.values()) {
    count += set.size;
  }
  return count;
}

export function isUserOnline(userId: string): boolean {
  const sockets = connectedClients.get(userId);
  return !!sockets && sockets.size > 0;
}

/**
 * Dispatches a message or event to all active sockets belonging to the target userId.
 * Returns true if dispatched to at least one active connection.
 */
export function dispatchToUser(userId: string, data: unknown): boolean {
  const sockets = connectedClients.get(userId);
  if (!sockets || sockets.size === 0) {
    return false;
  }

  const payload = JSON.stringify(data);
  let delivered = false;

  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(payload);
        delivered = true;
      } catch (err) {
        // Socket send error, will be cleaned up on close
      }
    }
  }

  return delivered;
}

export function clearConnectedClients(): void {
  for (const sockets of connectedClients.values()) {
    for (const socket of sockets) {
      try {
        socket.close();
      } catch {
        // ignore
      }
    }
  }
  connectedClients.clear();
}

/**
 * Validates a JWT token and returns the authenticated user payload.
 */
export function verifyWebSocketToken(token: string): WebSocketAuthPayload | null {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      audience: "raksha-setu-api",
      issuer: "raksha-setu"
    }) as { userId: string; role: string };

    if (!decoded.userId) return null;
    return {
      userId: decoded.userId,
      role: decoded.role || "USER"
    };
  } catch {
    return null;
  }
}

/**
 * Initializes the WebSocket relay attached to an HTTP server instance.
 */
export function initWebSocketRelay(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request: IncomingMessage, socket, head) => {
    const url = new URL(request.url || "/", "http://localhost");
    const pathname = url.pathname;

    // Support both /ws and /api/v1/ws endpoints
    if (pathname !== "/ws" && pathname !== "/api/v1/ws") {
      socket.destroy();
      return;
    }

    // Check token from query param or sec-websocket-protocol header
    const secProtocol = request.headers["sec-websocket-protocol"];
    const protocolToken = Array.isArray(secProtocol)
      ? secProtocol[0]?.trim()
      : secProtocol?.split(",")[0]?.trim();

    const token = url.searchParams.get("token") || protocolToken || null;

    let authUser: WebSocketAuthPayload | null = null;
    if (token) {
      authUser = verifyWebSocketToken(token);
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request, authUser);
    });
  });

  wss.on("connection", (ws: WebSocket, request: IncomingMessage, initialAuth: WebSocketAuthPayload | null) => {
    let authenticatedUserId: string | null = initialAuth?.userId ?? null;

    if (authenticatedUserId) {
      registerClient(authenticatedUserId, ws);
      ws.send(
        JSON.stringify({
          type: "authenticated",
          userId: authenticatedUserId,
          message: "Authenticated successfully"
        })
      );
    } else {
      // Allow 10 seconds for authentication frame before closing
      const authTimeout = setTimeout(() => {
        if (!authenticatedUserId) {
          ws.close(4001, "Authentication timeout");
        }
      }, 10000);

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "auth" && typeof msg.token === "string") {
            const auth = verifyWebSocketToken(msg.token);
            if (auth) {
              clearTimeout(authTimeout);
              authenticatedUserId = auth.userId;
              registerClient(authenticatedUserId, ws);
              ws.send(
                JSON.stringify({
                  type: "authenticated",
                  userId: authenticatedUserId,
                  message: "Authenticated successfully"
                })
              );
            } else {
              ws.close(4003, "Invalid authentication token");
            }
          }
        } catch {
          // ignore non-json
        }
      });
    }

    ws.on("message", (raw) => {
      if (!authenticatedUserId) return;

      try {
        const msg = JSON.parse(raw.toString());

        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong", timestamp: Date.now() }));
          return;
        }

        // Real-time message relaying initiated directly over WebSocket
        if (msg.type === "send_message") {
          // Dynamic import or callback to message controller logic
          handleIncomingWebSocketMessage(authenticatedUserId, msg, ws);
        }
      } catch {
        // ignore
      }
    });

    ws.on("close", () => {
      if (authenticatedUserId) {
        unregisterClient(authenticatedUserId, ws);
      }
    });

    ws.on("error", () => {
      if (authenticatedUserId) {
        unregisterClient(authenticatedUserId, ws);
      }
    });
  });

  return wss;
}

function registerClient(userId: string, ws: WebSocket): void {
  let sockets = connectedClients.get(userId);
  if (!sockets) {
    sockets = new Set();
    connectedClients.set(userId, sockets);
  }
  sockets.add(ws);
}

function unregisterClient(userId: string, ws: WebSocket): void {
  const sockets = connectedClients.get(userId);
  if (sockets) {
    sockets.delete(ws);
    if (sockets.size === 0) {
      connectedClients.delete(userId);
    }
  }
}

// Injected handler to process messages sent via WebSocket frame
type MessageHandler = (
  senderId: string,
  payload: Record<string, unknown>,
  senderSocket: WebSocket
) => void;

let incomingMessageHandler: MessageHandler | null = null;

export function registerWebSocketMessageHandler(handler: MessageHandler): void {
  incomingMessageHandler = handler;
}

function handleIncomingWebSocketMessage(
  senderId: string,
  payload: Record<string, unknown>,
  senderSocket: WebSocket
): void {
  if (incomingMessageHandler) {
    incomingMessageHandler(senderId, payload, senderSocket);
  }
}
