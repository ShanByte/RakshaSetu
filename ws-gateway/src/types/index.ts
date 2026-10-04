import { z } from "zod";

export const WsErrorCodes = [
  "AUTH_REQUIRED",
  "AUTH_INVALID",
  "AUTH_TIMEOUT",
  "USER_NOT_APPROVED",
  "SESSION_SUPERSEDED",
  "VALIDATION_FAILED",
  "NOT_A_MEMBER",
  "RECIPIENT_NOT_FOUND",
  "COUNTER_REPLAY",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "SLOW_CONSUMER",
  "TOKEN_EXPIRED",
  "ACCOUNT_DISABLED",
  "INTERNAL"
] as const;

export type WsErrorCode = (typeof WsErrorCodes)[number];

export interface WsErrorPayload {
  error: string;
  code: WsErrorCode;
}

export interface WsFrame<T = unknown> {
  v: 1;
  event: string;
  id?: string;
  payload: T;
}

export const authPayloadSchema = z.object({
  token: z.string().min(1, "token must not be empty")
}).strict();

export type AuthPayload = z.infer<typeof authPayloadSchema>;

export const baseWsFrameSchema = z.object({
  v: z.literal(1),
  event: z.string().min(1),
  id: z.string().optional(),
  payload: z.unknown()
}).strict();

export interface AuthenticatedUser {
  userId: string;
  role: "ADMIN" | "USER";
  exp?: number;
}

const base64Regex = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const messageSendPayloadSchema = z
  .object({
    id: z.string().uuid("id must be a valid UUID"),
    groupId: z.string().min(1).nullable().optional(),
    recipientId: z.string().min(1).nullable().optional(),
    msgType: z.number().int().min(0).max(32767).default(0),
    counter: z.coerce.bigint().refine((n) => n >= 0n, "counter must be a non-negative integer"),
    ciphertext: z
      .string()
      .min(1, "ciphertext must not be empty")
      .max(61440, "ciphertext exceeds 60KB limit")
      .regex(base64Regex, "ciphertext must be valid base64"),
    ratchetHeader: z
      .string()
      .min(1, "ratchetHeader must not be empty")
      .max(2048, "ratchetHeader exceeds 2KB limit")
      .regex(base64Regex, "ratchetHeader must be valid base64")
  })
  .strict()
  .refine(
    (data) => (Boolean(data.groupId) && !Boolean(data.recipientId)) || (!Boolean(data.groupId) && Boolean(data.recipientId)),
    {
      message: "Exactly one of groupId or recipientId must be provided and non-null",
      path: ["groupId"]
    }
  );

export type MessageSendPayload = z.infer<typeof messageSendPayloadSchema>;

export const messageDeliveredPayloadSchema = z
  .object({
    id: z.string().uuid("id must be a valid UUID"),
    senderId: z.string().optional()
  })
  .strict();

export type MessageDeliveredPayload = z.infer<typeof messageDeliveredPayloadSchema>;

export interface MessageAckPayload {
  id: string;
  status: "stored";
  seq: number;
  sentAt: string;
}

export interface MessageReceivePayload {
  id: string;
  senderId: string;
  groupId: string | null;
  msgType: number;
  counter: number;
  ciphertext: string;
  ratchetHeader: string;
  sentAt: string;
  seq: number;
}

export interface PresenceUpdatePayload {
  userId: string;
  online: boolean;
}
