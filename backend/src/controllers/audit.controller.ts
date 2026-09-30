import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";

const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  actorId: z.string().cuid().optional(),
  action: z.string().trim().optional(),
  startDate: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), "startDate must be a valid date format")
    .optional(),
  endDate: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), "endDate must be a valid date format")
    .optional()
});

export async function getAuditLogs(request: Request, response: Response): Promise<void> {
  const query = auditQuerySchema.parse(request.query);
  const { page, limit, actorId, action, startDate, endDate } = query;

  const where: Prisma.AuditLogWhereInput = {};
  if (actorId) {
    where.actorId = actorId;
  }
  if (action) {
    where.action = action;
  }
  if (startDate || endDate) {
    where.timestamp = {};
    if (startDate) {
      where.timestamp.gte = new Date(startDate);
    }
    if (endDate) {
      where.timestamp.lte = new Date(endDate);
    }
  }

  const [total, logs] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { timestamp: "desc" },
      include: {
        actor: {
          select: {
            id: true,
            name: true,
            phone: true,
            role: true
          }
        }
      }
    })
  ]);

  response.status(200).json({
    logs,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  });
}
