import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { AppError } from "../errors/app-error.js";

const bearerTokenSchema = z.string().regex(/^Bearer [A-Za-z0-9._-]+$/, "Invalid bearer token format");
const jwtPayloadSchema = z.object({
  userId: z.string().cuid(),
  role: z.enum(["ADMIN", "USER"])
});

export function requireAuth(request: Request, _response: Response, next: NextFunction): void {
  try {
    const authorization = bearerTokenSchema.parse(request.header("authorization"));
    const token = authorization.slice("Bearer ".length);
    const payload = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      audience: "raksha-setu-api",
      issuer: "raksha-setu"
    });

    request.auth = jwtPayloadSchema.parse(payload);
    next();
  } catch {
    next(new AppError(401, "UNAUTHORIZED", "A valid access token is required"));
  }
}
