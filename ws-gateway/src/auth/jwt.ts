import jwt from "jsonwebtoken";
import type pg from "pg";
import { z } from "zod";
import type { AuthenticatedUser } from "../types/index.js";

const jwtClaimsSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(["ADMIN", "USER"]),
  exp: z.number().optional()
});

export function verifyJwtToken(token: string, secret: string): AuthenticatedUser {
  // Pinned to HS256, strict issuer and audience match
  // Secret is passed as UTF-8 string directly matching Shantanu's auth middleware
  const decoded = jwt.verify(token, secret, {
    algorithms: ["HS256"],
    issuer: "raksha-setu",
    audience: "raksha-setu-api"
  });

  const parsed = jwtClaimsSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new Error("Invalid JWT token claims structure");
  }

  return {
    userId: parsed.data.userId,
    role: parsed.data.role,
    exp: parsed.data.exp
  };
}

export async function checkUserApproved(pool: pg.Pool, userId: string): Promise<boolean> {
  const result = await pool.query<{ id: string; status: string; role: string }>(
    `SELECT id, status, role FROM users WHERE id = $1;`,
    [userId]
  );

  if (result.rows.length === 0) {
    return false;
  }

  return result.rows[0].status === "APPROVED";
}
