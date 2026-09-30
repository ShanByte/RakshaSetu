import type { Request, Response } from "express";
import { env } from "../config/env.js";

const REFRESH_COOKIE_NAME = "refreshToken";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function setRefreshTokenCookie(response: Response, token: string): void {
  response.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: SEVEN_DAYS_MS,
    path: "/"
  });
}

export function clearRefreshTokenCookie(response: Response): void {
  response.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 0,
    path: "/"
  });
}

export function getRefreshTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.cookie;
  if (cookieHeader) {
    const cookies = cookieHeader.split(";").map((c) => c.trim());
    for (const cookie of cookies) {
      if (cookie.startsWith(`${REFRESH_COOKIE_NAME}=`)) {
        const val = decodeURIComponent(cookie.slice(REFRESH_COOKIE_NAME.length + 1));
        if (val) {
          return val;
        }
      }
    }
  }

  if (request.body && typeof request.body.refreshToken === "string" && request.body.refreshToken.trim().length > 0) {
    return request.body.refreshToken.trim();
  }

  return null;
}
