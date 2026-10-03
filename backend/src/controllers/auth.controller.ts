import { createHash, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { AppError } from "../errors/app-error.js";
import {
  clearRefreshTokenCookie,
  getRefreshTokenFromRequest,
  setRefreshTokenCookie
} from "../utils/cookie.js";
import { createOtp, hashOtp, sendOtp } from "../utils/otp.js";

const phoneSchema = z
  .string()
  .transform((val) => val.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, "phone must be in E.164 format, for example +919876543210"));

const loginSchema = z.object({
  phone: phoneSchema,
  otp: z.string().trim().regex(/^\d{6}$/, "otp must be a 6-digit numeric string")
}).strict();

const requestOtpSchema = z.object({
  phone: phoneSchema
}).strict();

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const OTP_EXPIRY_MS = 5 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function requestOtp(request: Request, response: Response): Promise<void> {
  const { phone } = requestOtpSchema.parse(request.body);

  const user = await prisma.user.findUnique({
    where: { phone }
  });

  // Generic 200 response if user not found or not approved to prevent enumeration
  if (!user || user.status !== "APPROVED") {
    response.status(200).json({
      message: "If this phone number is registered and approved, an OTP has been sent."
    });
    return;
  }

  const latestApproval = await prisma.verificationRequest.findFirst({
    where: {
      userId: user.id,
      decision: "APPROVE"
    },
    orderBy: { submittedAt: "desc" }
  });

  if (!latestApproval) {
    response.status(200).json({
      message: "If this phone number is registered and approved, an OTP has been sent."
    });
    return;
  }

  const otp = createOtp();
  const otpHash = await hashOtp(otp);
  const otpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

  // STRICTLY UPDATE the existing approved row — never INSERT
  await prisma.verificationRequest.update({
    where: { id: latestApproval.id },
    data: {
      otpHash,
      otpExpiresAt
    }
  });

  await sendOtp(phone, otp);

  response.status(200).json({
    message: "If this phone number is registered and approved, an OTP has been sent.",
    ...(env.NODE_ENV === "development" ? { devOtp: otp } : {})
  });
}

export async function login(request: Request, response: Response): Promise<void> {
  const { phone, otp } = loginSchema.parse(request.body);

  const user = await prisma.user.findUnique({
    where: { phone }
  });

  if (!user || user.status !== "APPROVED") {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid phone number or OTP");
  }

  const verificationRequest = await prisma.verificationRequest.findFirst({
    where: {
      userId: user.id,
      decision: "APPROVE",
      otpHash: { not: null }
    },
    orderBy: { submittedAt: "desc" }
  });

  if (!verificationRequest || !verificationRequest.otpHash) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid phone number or OTP");
  }

  if (!verificationRequest.otpExpiresAt || verificationRequest.otpExpiresAt.getTime() <= Date.now()) {
    throw new AppError(401, "OTP_EXPIRED", "Verification code has expired. Please request a new one.");
  }

  const isMatch = await bcrypt.compare(otp, verificationRequest.otpHash);
  if (!isMatch) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid phone number or OTP");
  }

  // Clear OTP on successful authentication to prevent replay attacks
  await prisma.verificationRequest.update({
    where: { id: verificationRequest.id },
    data: {
      otpHash: null,
      otpExpiresAt: null
    }
  });

  const accessToken = jwt.sign(
    { userId: user.id, role: user.role },
    env.JWT_SECRET,
    {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "15m"
    }
  );

  const tokenId = randomUUID();
  const refreshToken = jwt.sign(
    { userId: user.id, tokenId },
    env.JWT_REFRESH_SECRET,
    {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "7d"
    }
  );

  const tokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + SEVEN_DAYS_MS);

  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt
    }
  });

  setRefreshTokenCookie(response, refreshToken);

  response.status(200).json({
    accessToken,
    user: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      role: user.role
    }
  });
}

export async function refreshToken(request: Request, response: Response): Promise<void> {
  const token = getRefreshTokenFromRequest(request);
  if (!token) {
    throw new AppError(401, "UNAUTHORIZED", "A valid refresh token is required");
  }

  let payload: jwt.JwtPayload;
  try {
    const verified = jwt.verify(token, env.JWT_REFRESH_SECRET, {
      algorithms: ["HS256"],
      audience: "raksha-setu-api",
      issuer: "raksha-setu"
    });
    if (typeof verified === "string" || !verified.userId) {
      throw new Error("Invalid payload");
    }
    payload = verified;
  } catch {
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid or expired");
  }

  const tokenHash = hashToken(token);
  const storedToken = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { user: true }
  });

  if (!storedToken) {
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token not recognized");
  }

  if (storedToken.revokedAt !== null) {
    throw new AppError(401, "REVOKED_REFRESH_TOKEN", "Refresh token has been revoked");
  }

  if (storedToken.expiresAt.getTime() <= Date.now()) {
    throw new AppError(401, "EXPIRED_REFRESH_TOKEN", "Refresh token has expired");
  }

  if (storedToken.user.id !== payload.userId || storedToken.user.status !== "APPROVED") {
    throw new AppError(401, "UNAUTHORIZED", "User is no longer active");
  }

  const accessToken = jwt.sign(
    { userId: storedToken.user.id, role: storedToken.user.role },
    env.JWT_SECRET,
    {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "15m"
    }
  );

  response.status(200).json({
    accessToken,
    user: {
      id: storedToken.user.id,
      name: storedToken.user.name,
      phone: storedToken.user.phone,
      role: storedToken.user.role
    }
  });
}

export async function logout(request: Request, response: Response): Promise<void> {
  const token = getRefreshTokenFromRequest(request);
  if (token) {
    const tokenHash = hashToken(token);
    await prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() }
    });
  }

  clearRefreshTokenCookie(response);
  response.status(200).json({ message: "Logged out successfully" });
}
