import type pg from "pg";
import { WebSocket } from "ws";
import { logger } from "../config/logger.js";
import { sendFrame } from "./app.js";

export class ConnectionRegistry {
  private userSockets = new Map<string, WebSocket>();

  /**
   * Registers a socket for the user, returning any previous active socket that is superseded.
   * Enforces one active socket per user.
   */
  public register(userId: string, ws: WebSocket): WebSocket[] {
    const superseded: WebSocket[] = [];
    const existing = this.userSockets.get(userId);
    if (existing && existing !== ws && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      superseded.push(existing);
    }
    this.userSockets.set(userId, ws);
    return superseded;
  }

  public unregister(userId: string, ws: WebSocket): boolean {
    const existing = this.userSockets.get(userId);
    if (!existing || existing !== ws) return false;
    this.userSockets.delete(userId);
    return true; // user is now completely offline
  }

  public getSocketsForUser(userId: string): WebSocket[] {
    const ws = this.userSockets.get(userId);
    if (!ws) return [];
    if (ws.readyState === WebSocket.OPEN) {
      return [ws];
    }
    return [];
  }

  public isUserOnline(userId: string): boolean {
    const ws = this.userSockets.get(userId);
    return Boolean(ws && ws.readyState === WebSocket.OPEN);
  }

  public async broadcastPresence(
    pool: pg.Pool,
    userId: string,
    online: boolean
  ): Promise<void> {
    try {
      const coMembersQuery = `
        SELECT DISTINCT user_id
        FROM group_members
        WHERE group_id IN (
          SELECT group_id FROM group_members WHERE user_id = $1
        ) AND user_id != $1;
      `;
      const res = await pool.query<{ user_id: string }>(coMembersQuery, [userId]);
      for (const row of res.rows) {
        const peerSockets = this.getSocketsForUser(row.user_id);
        for (const peerWs of peerSockets) {
          sendFrame(peerWs, "presence:update", { userId, online });
        }
      }
    } catch (err) {
      logger.error({ err, userId }, "Failed to broadcast presence update");
    }
  }
}

export const connectionRegistry = new ConnectionRegistry();
