import type { Request, Response } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { AppError } from "../errors/app-error.js";
import {
  dispatchToUser,
  registerWebSocketMessageHandler
} from "../services/websocket.relay.js";

const sendMessageSchema = z.object({
  recipientId: z.string().trim().min(1, "recipientId is required"),
  recipientDeviceId: z.number().int().positive().default(1),
  ciphertext: z.string().trim().min(1, "ciphertext is required"),
  ciphertextType: z
    .number()
    .int()
    .refine((val) => val === 2 || val === 3, {
      message: "ciphertextType must be 2 (SignalMessage) or 3 (PreKeySignalMessage)"
    }),
  clientMessageId: z.string().trim().optional()
}).strict();

const ackMessagesSchema = z.object({
  messageIds: z.array(z.string().trim().min(1)).min(1, "At least one messageId is required")
}).strict();

export interface StoredEncryptedMessage {
  id: string;
  senderId: string;
  senderDeviceId: number;
  recipientId: string;
  recipientDeviceId: number;
  ciphertext: string;
  ciphertextType: number;
  timestamp: number;
  clientMessageId?: string;
  delivered: boolean;
  deliveredAt?: Date;
  createdAt: Date;
}

// In-memory queue / relay store
const messageStore = new Map<string, StoredEncryptedMessage>();

export function clearMessageStore(): void {
  messageStore.clear();
}

export function getAllMessagesForTest(): StoredEncryptedMessage[] {
  return Array.from(messageStore.values());
}

/**
 * Sends an encrypted Signal message to a recipient.
 *
 * Route: POST /api/v1/messages and POST /messages
 *
 * CRYPTOGRAPHIC INVARIANTS:
 * - Plaintext messages are NEVER received, processed, logged, or stored by the backend.
 * - Ciphertext is stored temporarily for offline delivery.
 * - Sender identity is strictly derived from the validated JWT token (request.auth.userId).
 */
export async function sendMessage(request: Request, response: Response): Promise<void> {
  const senderId = request.auth?.userId;
  if (!senderId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const input = sendMessageSchema.parse(request.body);

  const messageRecord: StoredEncryptedMessage = {
    id: randomUUID(),
    senderId,
    senderDeviceId: 1,
    recipientId: input.recipientId,
    recipientDeviceId: input.recipientDeviceId,
    ciphertext: input.ciphertext,
    ciphertextType: input.ciphertextType,
    timestamp: Date.now(),
    clientMessageId: input.clientMessageId,
    delivered: false,
    createdAt: new Date()
  };

  messageStore.set(messageRecord.id, messageRecord);

  // Attempt real-time delivery via WebSocket
  const dispatched = dispatchToUser(input.recipientId, {
    type: "message",
    id: messageRecord.id,
    senderId: messageRecord.senderId,
    senderDeviceId: messageRecord.senderDeviceId,
    recipientId: messageRecord.recipientId,
    recipientDeviceId: messageRecord.recipientDeviceId,
    ciphertext: messageRecord.ciphertext,
    ciphertextType: messageRecord.ciphertextType,
    timestamp: messageRecord.timestamp,
    clientMessageId: messageRecord.clientMessageId
  });

  if (dispatched) {
    messageRecord.delivered = true;
    messageRecord.deliveredAt = new Date();
  }

  response.status(201).json({
    success: true,
    messageId: messageRecord.id,
    timestamp: messageRecord.timestamp,
    status: messageRecord.delivered ? "delivered" : "queued",
    clientMessageId: messageRecord.clientMessageId
  });
}

/**
 * Retrieves pending or past encrypted messages for the authenticated user.
 *
 * Route: GET /api/v1/messages and GET /messages
 */
export async function getMessages(request: Request, response: Response): Promise<void> {
  const actorId = request.auth?.userId;
  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const since = request.query.since ? Number(request.query.since) : 0;
  const unreadOnly = request.query.unreadOnly !== "false";

  const messages = Array.from(messageStore.values())
    .filter((msg) => msg.recipientId === actorId)
    .filter((msg) => (!since || msg.timestamp > since))
    .filter((msg) => (!unreadOnly || !msg.delivered))
    .sort((a, b) => a.timestamp - b.timestamp);

  response.json({
    success: true,
    count: messages.length,
    messages: messages.map((m) => ({
      id: m.id,
      senderId: m.senderId,
      senderDeviceId: m.senderDeviceId,
      recipientId: m.recipientId,
      recipientDeviceId: m.recipientDeviceId,
      ciphertext: m.ciphertext,
      ciphertextType: m.ciphertextType,
      timestamp: m.timestamp,
      clientMessageId: m.clientMessageId,
      delivered: m.delivered
    }))
  });
}

/**
 * Acknowledges receipt of messages by the recipient.
 *
 * Route: POST /api/v1/messages/ack and POST /messages/ack
 */
export async function acknowledgeMessages(request: Request, response: Response): Promise<void> {
  const actorId = request.auth?.userId;
  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const input = ackMessagesSchema.parse(request.body);

  let ackCount = 0;
  for (const id of input.messageIds) {
    const msg = messageStore.get(id);
    if (msg && msg.recipientId === actorId) {
      msg.delivered = true;
      msg.deliveredAt = new Date();
      ackCount++;

      // Notify the original sender if active
      dispatchToUser(msg.senderId, {
        type: "delivery_ack",
        messageId: msg.id,
        clientMessageId: msg.clientMessageId,
        deliveredAt: msg.deliveredAt.toISOString()
      });
    }
  }

  response.json({
    success: true,
    acknowledgedCount: ackCount
  });
}

// Wire incoming messages sent directly through WebSocket frames
registerWebSocketMessageHandler((senderId, rawPayload, senderSocket) => {
  try {
    const parsed = sendMessageSchema.safeParse({
      recipientId: rawPayload.recipientId,
      recipientDeviceId: rawPayload.recipientDeviceId ?? 1,
      ciphertext: rawPayload.ciphertext,
      ciphertextType: rawPayload.ciphertextType,
      clientMessageId: rawPayload.clientMessageId
    });

    if (!parsed.success) {
      senderSocket.send(
        JSON.stringify({
          type: "error",
          message: "Invalid message payload",
          errors: parsed.error.issues
        })
      );
      return;
    }

    const input = parsed.data;
    const messageRecord: StoredEncryptedMessage = {
      id: randomUUID(),
      senderId,
      senderDeviceId: 1,
      recipientId: input.recipientId,
      recipientDeviceId: input.recipientDeviceId,
      ciphertext: input.ciphertext,
      ciphertextType: input.ciphertextType,
      timestamp: Date.now(),
      clientMessageId: input.clientMessageId,
      delivered: false,
      createdAt: new Date()
    };

    messageStore.set(messageRecord.id, messageRecord);

    // Forward to recipient
    const delivered = dispatchToUser(input.recipientId, {
      type: "message",
      id: messageRecord.id,
      senderId: messageRecord.senderId,
      senderDeviceId: messageRecord.senderDeviceId,
      recipientId: messageRecord.recipientId,
      recipientDeviceId: messageRecord.recipientDeviceId,
      ciphertext: messageRecord.ciphertext,
      ciphertextType: messageRecord.ciphertextType,
      timestamp: messageRecord.timestamp,
      clientMessageId: messageRecord.clientMessageId
    });

    if (delivered) {
      messageRecord.delivered = true;
      messageRecord.deliveredAt = new Date();
    }

    // Send ACK back to sender socket
    senderSocket.send(
      JSON.stringify({
        type: "send_ack",
        messageId: messageRecord.id,
        clientMessageId: messageRecord.clientMessageId,
        timestamp: messageRecord.timestamp,
        status: delivered ? "delivered" : "queued"
      })
    );
  } catch (err) {
    senderSocket.send(
      JSON.stringify({
        type: "error",
        message: "Internal error processing message frame"
      })
    );
  }
});
