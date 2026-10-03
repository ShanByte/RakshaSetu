import type { Request, Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { AppError } from "../errors/app-error.js";
import { createOtp, hashOtp, sendOtp } from "../utils/otp.js";

const userIdSchema = z.object({ id: z.string().cuid() });
const decisionSchema = z.object({ decision: z.enum(["APPROVE", "REJECT"]) }).strict();
const OTP_EXPIRY_MS = 5 * 60 * 1000;

export async function getVerificationQueue(_request: Request, response: Response): Promise<void> {
  const users = await prisma.user.findMany({
    where: { status: "PENDING" },
    select: {
      id: true,
      servicePpoId: true,
      name: true,
      phone: true,
      status: true,
      createdAt: true
    },
    orderBy: { createdAt: "asc" }
  });

  response.status(200).json({ users });
}

export async function getApprovedUsers(_request: Request, response: Response): Promise<void> {
  const users = await prisma.user.findMany({
    where: { status: "APPROVED" },
    select: {
      id: true,
      servicePpoId: true,
      name: true,
      phone: true,
      role: true,
      status: true,
      createdAt: true
    },
    orderBy: { name: "asc" }
  });

  response.status(200).json({ users });
}

export async function reviewVerificationRequest(request: Request, response: Response): Promise<void> {
  const { id } = userIdSchema.parse(request.params);
  const { decision } = decisionSchema.parse(request.body);
  const actorId = request.auth?.userId;

  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const generatedOtp = decision === "APPROVE" ? createOtp() : null;
  const otpHash = generatedOtp ? await hashOtp(generatedOtp) : null;
  const otpExpiresAt = generatedOtp ? new Date(Date.now() + OTP_EXPIRY_MS) : null;

  let targetPhone: string | null = null;

  await prisma.$transaction(async (transaction) => {
    const user = await transaction.user.findUnique({ where: { id } });
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "The requested user does not exist");
    }
    if (user.status !== "PENDING") {
      throw new AppError(409, "VERIFICATION_ALREADY_REVIEWED", "This user has already been reviewed");
    }

    targetPhone = user.phone;

    const verificationRequest = await transaction.verificationRequest.findFirst({
      where: { userId: id, decision: null },
      orderBy: { submittedAt: "desc" }
    });
    if (!verificationRequest) {
      throw new AppError(409, "VERIFICATION_REQUEST_MISSING", "No pending verification request exists for this user");
    }

    const approved = decision === "APPROVE";
    await transaction.user.update({
      where: { id },
      data: { status: approved ? "APPROVED" : "REJECTED" }
    });
    await transaction.verificationRequest.update({
      where: { id: verificationRequest.id },
      data: {
        reviewedBy: actorId,
        decision,
        otpHash,
        otpExpiresAt
      }
    });
    await transaction.auditLog.create({
      data: {
        actorId,
        action: approved ? "USER_APPROVED" : "USER_REJECTED",
        targetId: id
      }
    });
  });

  if (generatedOtp && targetPhone) {
    await sendOtp(targetPhone, generatedOtp);
  }

  response.status(200).json({
    message: decision === "APPROVE" ? "User approved" : "User rejected",
    ...(decision === "APPROVE" && generatedOtp && env.NODE_ENV === "development" ? { devOtp: generatedOtp } : {})
  });
}
