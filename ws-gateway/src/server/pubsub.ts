import pg from "pg";
import type { WebSocket } from "ws";
import type { EnvConfig } from "../config/env.js";
import { logger } from "../config/logger.js";
import type { MessageReceivePayload } from "../types/index.js";
import { sendErrorAndClose, sendFrame } from "./app.js";
import type { ConnectionRegistry } from "./registry.js";

export class PubSubCoordinator {
  private dedicatedClient: pg.Client | null = null;
  private isStopped = false;
  private isConnected = false;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private sweepInterval: NodeJS.Timeout | null = null;
  private statusInterval: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;

  constructor(
    private readonly dbUrl: string,
    private readonly config: EnvConfig,
    private readonly pool: pg.Pool,
    private readonly registry: ConnectionRegistry
  ) {}

  public async start(): Promise<void> {
    this.isStopped = false;
    await this.connectAndListen();

    // Start background sweep job
    this.sweepInterval = setInterval(() => {
      void this.runSweep();
    }, this.config.SWEEP_INTERVAL_MS);

    // Start background status check job
    this.statusInterval = setInterval(() => {
      void this.runStatusCheck();
    }, this.config.STATUS_CHECK_INTERVAL_MS);
  }

  public async stop(): Promise<void> {
    this.isStopped = true;

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.sweepInterval) {
      clearInterval(this.sweepInterval);
      this.sweepInterval = null;
    }
    if (this.statusInterval) {
      clearInterval(this.statusInterval);
      this.statusInterval = null;
    }

    if (this.dedicatedClient) {
      try {
        await this.dedicatedClient.end();
      } catch (err) {
        logger.warn({ err }, "Error ending dedicated LISTEN client");
      }
      this.dedicatedClient = null;
    }
    this.isConnected = false;
  }

  private async connectAndListen(): Promise<void> {
    if (this.isStopped) return;

    try {
      const client = new pg.Client({ connectionString: this.dbUrl });
      this.dedicatedClient = client;

      client.on("notification", (msg) => {
        void this.handleNotification(msg);
      });

      client.on("error", (err) => {
        logger.warn({ err }, "Dedicated LISTEN client error");
        this.handleDisconnect();
      });

      client.on("end", () => {
        logger.warn("Dedicated LISTEN client connection ended");
        this.handleDisconnect();
      });

      await client.connect();
      await client.query("LISTEN gw_msg; LISTEN gw_presence; LISTEN gw_kick;");

      this.isConnected = true;
      this.reconnectAttempts = 0;
      logger.info({ instanceId: this.config.INSTANCE_ID }, "LISTEN client connected and subscribed");

      // Immediate sweep after reconnecting to catch any in-flight messages
      void this.runSweep();
    } catch (err) {
      logger.error({ err }, "Failed to connect dedicated LISTEN client");
      this.handleDisconnect();
    }
  }

  private handleDisconnect(): void {
    if (this.isStopped) return;
    this.isConnected = false;

    if (this.dedicatedClient) {
      try {
        this.dedicatedClient.removeAllListeners();
        void this.dedicatedClient.end();
      } catch {}
      this.dedicatedClient = null;
    }

    if (this.reconnectTimeout) return;

    // Exponential backoff with jitter
    const delay = Math.min(5000, 200 * Math.pow(1.5, this.reconnectAttempts)) + Math.random() * 100;
    this.reconnectAttempts++;

    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      void this.connectAndListen();
    }, delay);
  }

  private async handleNotification(msg: pg.Notification): Promise<void> {
    try {
      if (msg.channel === "gw_msg") {
        const messageId = msg.payload;
        if (!messageId) return;
        await this.deliverMessageById(messageId);
      } else if (msg.channel === "gw_presence") {
        if (!msg.payload) return;
        const data = JSON.parse(msg.payload) as { userId: string; online: boolean; instanceId: string };
        await this.handlePresenceNotification(data.userId, data.online);
      } else if (msg.channel === "gw_kick") {
        if (!msg.payload) return;
        const data = JSON.parse(msg.payload) as { userId: string; connId: string };
        this.handleKickNotification(data.userId, data.connId);
      }
    } catch (err) {
      logger.error({ err, channel: msg.channel }, "Error processing pubsub notification");
    }
  }

  private async deliverMessageById(messageId: string): Promise<void> {
    const localOnlineUserIds = this.registry.getAllOnlineUserIds();
    if (localOnlineUserIds.length === 0) return;

    const query = `
      SELECT
        d.recipient_id,
        m.id AS message_id,
        m.client_msg_id,
        m.sender_id,
        m.group_id,
        m.msg_type,
        m.sender_counter,
        encode(m.ciphertext, 'base64') AS ciphertext,
        encode(m.ratchet_header, 'base64') AS ratchet_header,
        m.sent_at,
        m.seq
      FROM message_deliveries d
      JOIN messages m ON d.message_id = m.id
      LEFT JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = d.recipient_id
      WHERE m.id = $1
        AND d.delivered_at IS NULL
        AND d.recipient_id = ANY($2::text[])
        AND (m.group_id IS NULL OR gm.group_id IS NOT NULL);
    `;

    const res = await this.pool.query<{
      recipient_id: string;
      message_id: string;
      client_msg_id: string;
      sender_id: string;
      group_id: string | null;
      msg_type: number;
      sender_counter: string;
      ciphertext: string;
      ratchet_header: string;
      sent_at: Date;
      seq: string;
    }>(query, [messageId, localOnlineUserIds]);

    const now = Date.now();
    for (const row of res.rows) {
      const sockets = this.registry.getSocketsForUser(row.recipient_id);
      for (const ws of sockets) {
        try {
          if (ws.bufferedAmount >= this.config.SEND_BUFFER_HIGH_WATER) {
            logger.warn({ recipientId: row.recipient_id, buffered: ws.bufferedAmount }, "Backpressure: skipping live push");
            continue; // skipped; sweep will deliver when buffer clears
          }

          const receivePayload: MessageReceivePayload = {
            id: row.client_msg_id,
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

          const pushedMap = (ws as any).pushedMessages as Map<string, number> | undefined;
          if (pushedMap) {
            pushedMap.set(row.message_id, now);
            pushedMap.set(row.client_msg_id, now);
          }
        } catch (pushErr) {
          logger.error({ pushErr, recipientId: row.recipient_id }, "Error delivering message to recipient socket");
        }
      }
    }
  }

  private async handlePresenceNotification(userId: string, online: boolean): Promise<void> {
    const localOnlineUserIds = this.registry.getAllOnlineUserIds();
    if (localOnlineUserIds.length === 0) return;

    const coMembersQuery = `
      SELECT DISTINCT gm2.user_id
      FROM group_members gm1
      JOIN group_members gm2 ON gm1.group_id = gm2.group_id
      WHERE gm1.user_id = $1 AND gm2.user_id != $1 AND gm2.user_id = ANY($2::text[]);
    `;
    const res = await this.pool.query<{ user_id: string }>(coMembersQuery, [userId, localOnlineUserIds]);
    for (const row of res.rows) {
      const peerSockets = this.registry.getSocketsForUser(row.user_id);
      for (const peerWs of peerSockets) {
        sendFrame(peerWs, "presence:update", { userId, online });
      }
    }
  }

  private handleKickNotification(userId: string, connId: string): void {
    const sockets = this.registry.getSocketsForUser(userId);
    for (const ws of sockets) {
      if ((ws as any).connId !== connId) {
        logger.info({ userId, connId, oldConnId: (ws as any).connId }, "Cross-instance session superseded");
        if (typeof (ws as any).terminateSession === "function") {
          (ws as any).terminateSession();
        }
        sendErrorAndClose(ws, "Session superseded by a new connection", "SESSION_SUPERSEDED", 4001);
      }
    }
  }

  public async runSweep(): Promise<void> {
    const localOnlineUserIds = this.registry.getAllOnlineUserIds();
    if (localOnlineUserIds.length === 0) return;

    const now = Date.now();

    try {
      const query = `
        WITH ranked AS (
          SELECT
            d.recipient_id,
            m.id AS message_id,
            m.client_msg_id,
            m.sender_id,
            m.group_id,
            m.msg_type,
            m.sender_counter,
            encode(m.ciphertext, 'base64') AS ciphertext,
            encode(m.ratchet_header, 'base64') AS ratchet_header,
            m.sent_at,
            m.seq,
            ROW_NUMBER() OVER (PARTITION BY d.recipient_id ORDER BY m.seq ASC) AS rn
          FROM message_deliveries d
          JOIN messages m ON d.message_id = m.id
          LEFT JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = d.recipient_id
          WHERE d.recipient_id = ANY($1::text[])
            AND d.delivered_at IS NULL
            AND (m.group_id IS NULL OR gm.group_id IS NOT NULL)
        )
        SELECT
          recipient_id,
          message_id,
          client_msg_id,
          sender_id,
          group_id,
          msg_type,
          sender_counter,
          ciphertext,
          ratchet_header,
          sent_at,
          seq
        FROM ranked
        WHERE rn <= 50
        ORDER BY seq ASC;
      `;

      const res = await this.pool.query<{
        recipient_id: string;
        message_id: string;
        client_msg_id: string;
        sender_id: string;
        group_id: string | null;
        msg_type: number;
        sender_counter: string;
        ciphertext: string;
        ratchet_header: string;
        sent_at: Date;
        seq: string;
      }>(query, [localOnlineUserIds]);

      for (const row of res.rows) {
        const sockets = this.registry.getSocketsForUser(row.recipient_id);
        for (const ws of sockets) {
          try {
            const pushedMap = (ws as any).pushedMessages as Map<string, number> | undefined;
            const lastPushed = pushedMap?.get(row.message_id) || pushedMap?.get(row.client_msg_id);

            // Redelivery check: resend only if older than REDELIVERY_MS
            if (lastPushed && now - lastPushed < this.config.REDELIVERY_MS) {
              continue;
            }

            if (ws.bufferedAmount >= this.config.SEND_BUFFER_HIGH_WATER) {
              continue;
            }

            const receivePayload: MessageReceivePayload = {
              id: row.client_msg_id,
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

            if (pushedMap) {
              pushedMap.set(row.message_id, now);
              pushedMap.set(row.client_msg_id, now);
            }
          } catch (pushErr) {
            logger.error({ pushErr, recipientId: row.recipient_id }, "Error sweeping message to socket");
          }
        }
      }
    } catch (err) {
      logger.error({ err }, "Error during undelivered message sweep");
    }
  }

  public async runStatusCheck(): Promise<void> {
    const localOnlineUserIds = this.registry.getAllOnlineUserIds();
    if (localOnlineUserIds.length === 0) return;

    try {
      const query = `SELECT id, status FROM users WHERE id = ANY($1::text[]);`;
      const res = await this.pool.query<{ id: string; status: string }>(query, [localOnlineUserIds]);
      const approvedUsers = new Set(res.rows.filter((r) => r.status === "APPROVED").map((r) => r.id));

      for (const userId of localOnlineUserIds) {
        if (!approvedUsers.has(userId)) {
          logger.warn({ userId }, "User status no longer APPROVED; terminating active sessions");
          const sockets = this.registry.getSocketsForUser(userId);
          for (const ws of sockets) {
            if (typeof (ws as any).terminateSession === "function") {
              (ws as any).terminateSession();
            }
            sendErrorAndClose(ws, "User account is no longer approved", "ACCOUNT_DISABLED", 4004);
          }
        }
      }
    } catch (err) {
      logger.error({ err }, "Error checking live user account status");
    }
  }

  public async broadcastKick(userId: string, connId: string): Promise<void> {
    try {
      await this.pool.query("SELECT pg_notify('gw_kick', $1);", [
        JSON.stringify({ userId, connId })
      ]);
    } catch (err) {
      logger.error({ err, userId, connId }, "Failed to broadcast gw_kick");
    }
  }

  public async broadcastPresenceUpdate(userId: string, online: boolean): Promise<void> {
    try {
      await this.pool.query("SELECT pg_notify('gw_presence', $1);", [
        JSON.stringify({ userId, online, instanceId: this.config.INSTANCE_ID })
      ]);
    } catch (err) {
      logger.error({ err, userId }, "Failed to broadcast gw_presence");
    }
  }
}
