import type pg from "pg";
import type { WebSocket } from "ws";
import { logger } from "../config/logger.js";
import { sendFrame } from "../server/app.js";
import type { MessageReceivePayload, WsErrorCode } from "../types/index.js";

export interface TargetValidationResult {
  error?: string;
  code?: WsErrorCode;
  recipientIds: string[];
}

export async function validateTargetAndMembership(
  pool: pg.Pool,
  senderId: string,
  groupId?: string | null,
  recipientId?: string | null
): Promise<TargetValidationResult> {
  if (recipientId) {
    const res = await pool.query<{ id: string; status: string }>(
      `SELECT id, status FROM users WHERE id = $1;`,
      [recipientId]
    );
    if (res.rows.length === 0 || res.rows[0].status !== "APPROVED") {
      return {
        error: "Recipient not found or not approved",
        code: "RECIPIENT_NOT_FOUND",
        recipientIds: []
      };
    }
    return { recipientIds: [recipientId] };
  }

  if (groupId) {
    const membersRes = await pool.query<{ user_id: string }>(
      `SELECT user_id FROM group_members WHERE group_id = $1;`,
      [groupId]
    );

    const memberIds = membersRes.rows.map((r) => r.user_id);
    if (!memberIds.includes(senderId)) {
      return {
        error: "You are not a member of this group",
        code: "NOT_A_MEMBER",
        recipientIds: []
      };
    }

    const recipients = memberIds.filter((id) => id !== senderId);
    return { recipientIds: recipients };
  }

  return {
    error: "Target validation failed",
    code: "VALIDATION_FAILED",
    recipientIds: []
  };
}

export interface SendMessageParams {
  clientMsgId: string;
  senderId: string;
  groupId?: string | null;
  recipientId?: string | null;
  msgType: number;
  counter: bigint;
  ciphertext: string;
  ratchetHeader: string;
  recipientIds: string[];
}

export interface SendMessageTxResult {
  isDuplicate?: boolean;
  isReplay?: boolean;
  isUserNotApproved?: boolean;
  seq?: number;
  sentAt?: string;
}

export async function executeSendMessageTransaction(
  pool: pg.Pool,
  params: SendMessageParams
): Promise<SendMessageTxResult> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN;");

    // 0. Re-check sender approval status inside transaction
    const senderCheck = await client.query<{ status: string }>(
      `SELECT status FROM users WHERE id = $1;`,
      [params.senderId]
    );

    if (senderCheck.rows.length === 0 || senderCheck.rows[0].status !== "APPROVED") {
      await client.query("ROLLBACK;");
      return { isUserNotApproved: true };
    }

    // 1. Insert message with ON CONFLICT (sender_id, client_msg_id) DO NOTHING
    const insertSql = `
      INSERT INTO messages (
        id, client_msg_id, sender_id, group_id, recipient_id,
        msg_type, sender_counter, ciphertext, ratchet_header
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, decode($7, 'base64'), decode($8, 'base64')
      )
      ON CONFLICT (sender_id, client_msg_id) DO NOTHING
      RETURNING id, seq, sent_at;
    `;

    const insertRes = await client.query<{ id: string; seq: string; sent_at: Date }>(insertSql, [
      params.clientMsgId,
      params.senderId,
      params.groupId || null,
      params.recipientId || null,
      params.msgType,
      params.counter.toString(),
      params.ciphertext,
      params.ratchetHeader
    ]);

    // Check duplicate
    if (insertRes.rowCount === 0) {
      const selectSql = `
        SELECT seq, sent_at FROM messages
        WHERE sender_id = $1 AND client_msg_id = $2;
      `;
      const selectRes = await client.query<{ seq: string; sent_at: Date }>(selectSql, [
        params.senderId,
        params.clientMsgId
      ]);
      await client.query("COMMIT;");

      const row = selectRes.rows[0];
      return {
        isDuplicate: true,
        seq: Number(row.seq),
        sentAt: row.sent_at.toISOString()
      };
    }

    const messageId = insertRes.rows[0].id;
    const seq = Number(insertRes.rows[0].seq);
    const sentAt = insertRes.rows[0].sent_at.toISOString();

    // 2. Counter enforcement: atomic update in same transaction
    const counterSql = `
      INSERT INTO sender_counters (sender_id, last_counter)
      VALUES ($1, $2)
      ON CONFLICT (sender_id) DO UPDATE
      SET last_counter = EXCLUDED.last_counter
      WHERE sender_counters.last_counter < EXCLUDED.last_counter
      RETURNING 1;
    `;

    const counterRes = await client.query(counterSql, [params.senderId, params.counter.toString()]);
    if (counterRes.rowCount === 0) {
      // Counter replay: rollback removes the inserted message row
      await client.query("ROLLBACK;");
      return { isReplay: true };
    }

    // 3. Insert message_deliveries rows
    if (params.recipientIds.length > 0) {
      const valuesPlaceholders: string[] = [];
      const queryParams: any[] = [messageId];
      params.recipientIds.forEach((recId, idx) => {
        queryParams.push(recId);
        valuesPlaceholders.push(`($1, $${idx + 2})`);
      });

      await client.query(
        `INSERT INTO message_deliveries (message_id, recipient_id) VALUES ${valuesPlaceholders.join(", ")};`,
        queryParams
      );
    }

    await client.query("COMMIT;");

    return {
      isDuplicate: false,
      isReplay: false,
      seq,
      sentAt
    };
  } catch (err) {
    await client.query("ROLLBACK;").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function markMessageDelivered(
  pool: pg.Pool,
  recipientId: string,
  clientMsgId: string
): Promise<boolean> {
  const updateDeliverySql = `
    UPDATE message_deliveries
    SET delivered_at = CURRENT_TIMESTAMP
    WHERE recipient_id = $1
      AND delivered_at IS NULL
      AND message_id = (SELECT id FROM messages WHERE client_msg_id = $2)
    RETURNING message_id;
  `;

  const res = await pool.query(updateDeliverySql, [recipientId, clientMsgId]);
  if (res.rowCount === 0) {
    return false;
  }

  // If 1:1 message, also update messages.delivered_at
  await pool.query(
    `UPDATE messages
     SET delivered_at = CURRENT_TIMESTAMP
     WHERE client_msg_id = $1 AND recipient_id = $2 AND delivered_at IS NULL;`,
    [clientMsgId, recipientId]
  );

  return true;
}

export async function drainUndeliveredMessages(
  pool: pg.Pool,
  recipientId: string,
  ws: WebSocket
): Promise<void> {
  const pageSize = 100;
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const query = `
      SELECT
        m.client_msg_id AS id,
        m.sender_id,
        m.group_id,
        m.msg_type,
        m.sender_counter,
        encode(m.ciphertext, 'base64') AS ciphertext,
        encode(m.ratchet_header, 'base64') AS ratchet_header,
        m.sent_at,
        m.seq
      FROM message_deliveries d
      JOIN messages m ON m.id = d.message_id
      LEFT JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = d.recipient_id
      WHERE d.recipient_id = $1
        AND d.delivered_at IS NULL
        AND (m.group_id IS NULL OR gm.group_id IS NOT NULL)
      ORDER BY m.seq ASC
      LIMIT $2 OFFSET $3;
    `;

    const res = await pool.query<{
      id: string;
      sender_id: string;
      group_id: string | null;
      msg_type: number;
      sender_counter: string;
      ciphertext: string;
      ratchet_header: string;
      sent_at: Date;
      seq: string;
    }>(query, [recipientId, pageSize, offset]);

    for (const row of res.rows) {
      const receivePayload: MessageReceivePayload = {
        id: row.id,
        senderId: row.sender_id,
        groupId: row.group_id,
        msgType: row.msg_type,
        counter: Number(row.sender_counter),
        ciphertext: row.ciphertext,
        ratchetHeader: row.ratchet_header,
        sentAt: row.sent_at.toISOString(),
        seq: Number(row.seq)
      };
      sendFrame(ws, "message:receive", receivePayload);
    }

    if (res.rows.length < pageSize) {
      hasMore = false;
    } else {
      offset += pageSize;
    }
  }
}
