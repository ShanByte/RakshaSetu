import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { AppError } from "../errors/app-error.js";

const registrationSchema = z.object({
  servicePpoId: z
    .string()
    .trim()
    .toUpperCase()
    .min(3)
    .max(64)
    .regex(/^[A-Z0-9/-]+$/, "servicePpoId may contain only letters, numbers, hyphens, and slashes"),
  name: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .transform((value) => value.replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, "phone must be in E.164 format, for example +919876543210"))
}).strict();

export async function register(request: Request, response: Response): Promise<void> {
  const input = registrationSchema.parse(request.body);

  try {
    const user = await prisma.$transaction(async (transaction) => {
      const createdUser = await transaction.user.create({
        data: {
          servicePpoId: input.servicePpoId,
          name: input.name,
          phone: input.phone,
          status: "PENDING",
          role: "USER"
        }
      });

      await transaction.verificationRequest.create({
        data: { userId: createdUser.id }
      });

      return createdUser;
    });

    response.status(201).json({
      user: {
        id: user.id,
        servicePpoId: user.servicePpoId,
        name: user.name,
        phone: user.phone,
        status: user.status,
        createdAt: user.createdAt
      }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError(409, "DUPLICATE_USER", "A user with this service PPO ID or phone already exists");
    }

    throw error;
  }
}
