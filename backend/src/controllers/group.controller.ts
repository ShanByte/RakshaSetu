import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { AppError } from "../errors/app-error.js";

const base64Regex = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const createGroupSchema = z.object({
  name: z.string().trim().min(2, "Group name must be at least 2 characters").max(100),
  groupKeyWrappedDefault: z.string().trim().regex(base64Regex, "groupKeyWrappedDefault must be base64").optional()
}).strict();

const addMemberSchema = z.object({
  userId: z.string().cuid(),
  wrappedGroupKey: z.string().trim().min(1, "wrappedGroupKey is required").regex(base64Regex, "wrappedGroupKey must be base64")
}).strict();

const groupIdParamSchema = z.object({
  id: z.string().cuid()
});

const memberParamsSchema = z.object({
  id: z.string().cuid(),
  userId: z.string().cuid()
});

function bytesToBase64(bytes: Uint8Array | null | undefined): string | null {
  return bytes ? Buffer.from(bytes).toString("base64") : null;
}

export async function createGroup(request: Request, response: Response): Promise<void> {
  const input = createGroupSchema.parse(request.body);
  const actorId = request.auth?.userId;

  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const group = await prisma.$transaction(async (tx) => {
    const created = await tx.group.create({
      data: {
        name: input.name,
        createdBy: actorId,
        groupKeyWrappedDefault: input.groupKeyWrappedDefault
          ? Buffer.from(input.groupKeyWrappedDefault, "base64")
          : null
      }
    });

    await tx.auditLog.create({
      data: {
        actorId,
        action: "GROUP_CREATED",
        targetId: created.id
      }
    });

    return created;
  });

  response.status(201).json({
    group: {
      id: group.id,
      name: group.name,
      createdBy: group.createdBy,
      groupKeyWrappedDefault: bytesToBase64(group.groupKeyWrappedDefault),
      createdAt: group.createdAt
    }
  });
}

export async function getGroups(request: Request, response: Response): Promise<void> {
  const requesterId = request.auth?.userId;
  const requesterRole = request.auth?.role;

  if (!requesterId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const isAdmin = requesterRole === "ADMIN";

  const groups = await prisma.group.findMany({
    where: isAdmin
      ? undefined
      : {
          members: {
            some: {
              userId: requesterId
            }
          }
        },
    orderBy: { createdAt: "desc" },
    include: {
      _count: {
        select: { members: true }
      }
    }
  });

  response.status(200).json({
    groups: groups.map((g) => {
      if (isAdmin) {
        return {
          id: g.id,
          name: g.name,
          createdBy: g.createdBy,
          groupKeyWrappedDefault: bytesToBase64(g.groupKeyWrappedDefault),
          createdAt: g.createdAt,
          memberCount: g._count.members
        };
      }

      return {
        id: g.id,
        name: g.name,
        createdBy: g.createdBy,
        createdAt: g.createdAt,
        memberCount: g._count.members
      };
    })
  });
}

export async function addGroupMember(request: Request, response: Response): Promise<void> {
  const { id } = groupIdParamSchema.parse(request.params);
  const input = addMemberSchema.parse(request.body);
  const actorId = request.auth?.userId;

  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const group = await prisma.group.findUnique({ where: { id } });
  if (!group) {
    throw new AppError(404, "GROUP_NOT_FOUND", "The requested group does not exist");
  }

  const targetUser = await prisma.user.findUnique({ where: { id: input.userId } });
  if (!targetUser) {
    throw new AppError(404, "USER_NOT_FOUND", "The requested user does not exist");
  }

  if (targetUser.status !== "APPROVED") {
    throw new AppError(400, "USER_NOT_APPROVED", "User must be approved before joining a group");
  }

  const existingMember = await prisma.groupMember.findUnique({
    where: {
      groupId_userId: {
        groupId: id,
        userId: input.userId
      }
    }
  });

  if (existingMember) {
    throw new AppError(409, "MEMBER_ALREADY_EXISTS", "User is already a member of this group");
  }

  const member = await prisma.$transaction(async (tx) => {
    const createdMember = await tx.groupMember.create({
      data: {
        groupId: id,
        userId: input.userId,
        wrappedGroupKey: Buffer.from(input.wrappedGroupKey, "base64")
      }
    });

    await tx.auditLog.create({
      data: {
        actorId,
        action: "GROUP_MEMBER_ADDED",
        targetId: input.userId
      }
    });

    return createdMember;
  });

  response.status(201).json({
    member: {
      groupId: member.groupId,
      userId: member.userId,
      wrappedGroupKey: bytesToBase64(member.wrappedGroupKey),
      joinedAt: member.joinedAt
    }
  });
}

export async function getGroupMemberKey(request: Request, response: Response): Promise<void> {
  const { id, userId } = memberParamsSchema.parse(request.params);
  const requesterId = request.auth?.userId;
  const requesterRole = request.auth?.role;

  if (!requesterId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  if (requesterRole !== "ADMIN" && requesterId !== userId) {
    throw new AppError(403, "FORBIDDEN", "You can only retrieve your own wrapped group key");
  }

  const member = await prisma.groupMember.findUnique({
    where: {
      groupId_userId: {
        groupId: id,
        userId
      }
    }
  });

  if (!member) {
    throw new AppError(404, "MEMBER_NOT_FOUND", "Member not found in this group");
  }

  response.status(200).json({
    groupId: member.groupId,
    userId: member.userId,
    wrappedGroupKey: bytesToBase64(member.wrappedGroupKey)
  });
}

export async function removeGroupMember(request: Request, response: Response): Promise<void> {
  const { id, userId } = memberParamsSchema.parse(request.params);
  const actorId = request.auth?.userId;

  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const member = await prisma.groupMember.findUnique({
    where: {
      groupId_userId: {
        groupId: id,
        userId
      }
    }
  });

  if (!member) {
    throw new AppError(404, "MEMBER_NOT_FOUND", "Member not found in this group");
  }

  await prisma.$transaction(async (tx) => {
    await tx.groupMember.delete({
      where: {
        groupId_userId: {
          groupId: id,
          userId
        }
      }
    });

    await tx.auditLog.create({
      data: {
        actorId,
        action: "GROUP_MEMBER_REMOVED",
        targetId: userId
      }
    });
  });

  response.status(200).json({
    message: "Group member removed successfully"
  });
}
