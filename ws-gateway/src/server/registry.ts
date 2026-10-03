import type pg from "pg";
import { WebSocket } from "ws";
import { logger } from "../config/logger.js";
import { sendFrame } from "./app.js";

export class ConnectionRegistry {
  private userSockets = new Map<string, Set<WebSocket>>();

  public register(userId: string, ws: WebSocket): void {
    let sockets = this.userSockets.get(userId);
    if (!sockets) {
      sockets = new Set();
      this.userSockets.set(userId, sockets);
    }
    sockets.add(ws);
  }

  public unregister(userId: string, ws: WebSocket): boolean {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return false;
    sockets.delete(ws);
    if (sockets.size === 0) {
      this.userSockets.delete(userId);
      return true; // user is now completely offline
    }
    return false;
  }

  public getSocketsForUser(userId: string): WebSocket[] {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return [];
    return Array.from(sockets).filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  public isUserOnline(userId: string): boolean {
    const sockets = this.userSockets.get(userId);
    return Boolean(sockets && sockets.size > 0);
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
