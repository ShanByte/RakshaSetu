import { randomBytes, randomInt, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const runId = randomUUID().replace(/-/g, "").slice(0, 16);
const runDigits = randomInt(1_000_000, 10_000_000).toString();
const jwtSecret = randomBytes(32).toString("base64");
const refreshSecret = randomBytes(32).toString("base64");

let app: ReturnType<typeof import("../src/app.js")["createApp"]>;
let prisma: typeof import("../src/config/prisma.js")["prisma"];
const createdUserIds: string[] = [];
const createdGroupIds: string[] = [];

function testPhone(sequence: number): string {
  return `+91${runDigits}${sequence.toString().padStart(4, "0")}`;
}

function testServicePpoId(sequence: number): string {
  return `TEST-${runId.toUpperCase()}-${sequence}`;
}

function createToken(userId: string, role: "ADMIN" | "USER"): string {
  return jwt.sign({ userId, role }, jwtSecret, {
    algorithm: "HS256",
    audience: "raksha-setu-api",
    issuer: "raksha-setu",
    expiresIn: "1h"
  });
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for Stage 4 integration tests");
  }

  process.env.NODE_ENV = "test";
  process.env.CORS_ORIGINS = "http://localhost:5173";
  process.env.JWT_SECRET = jwtSecret;
  process.env.JWT_REFRESH_SECRET = refreshSecret;

  ({ prisma } = await import("../src/config/prisma.js"));
  const { createApp } = await import("../src/app.js");
  app = createApp();
});

afterAll(async () => {
  if (!prisma) {
    return;
  }

  if (createdGroupIds.length > 0) {
    await prisma.groupMember.deleteMany({ where: { groupId: { in: createdGroupIds } } });
  }
  await prisma.auditLog.deleteMany({
    where: {
      OR: [
        { actorId: { in: createdUserIds } },
        { targetId: { in: createdUserIds } },
        { targetId: { in: createdGroupIds } }
      ]
    }
  });
  if (createdGroupIds.length > 0) {
    await prisma.group.deleteMany({ where: { id: { in: createdGroupIds } } });
  }
  if (createdUserIds.length > 0) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.verificationRequest.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await prisma.$disconnect();
});

describe.sequential("Stage 4 Groups & Audit Log integration tests", () => {
  let adminUser: { id: string; phone: string; role: "ADMIN" };
  let adminToken: string;
  let regularUser1: { id: string; phone: string; role: "USER" };
  let regularToken1: string;
  let regularUser2: { id: string; phone: string; role: "USER" };
  let regularToken2: string;
  let pendingUser: { id: string; phone: string; role: "USER" };
  let testGroupId: string;

  const dummyKeyBase64 = Buffer.from("dummy-encrypted-group-key-12345").toString("base64");

  it("sets up test users (admin, approved regular users, pending user)", async () => {
    const admin = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(1),
        name: "Stage 4 Admin User",
        phone: testPhone(1),
        status: "APPROVED",
        role: "ADMIN"
      }
    });
    createdUserIds.push(admin.id);
    adminUser = { id: admin.id, phone: admin.phone, role: "ADMIN" };
    adminToken = createToken(admin.id, "ADMIN");

    const user1 = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(2),
        name: "Stage 4 Regular User 1",
        phone: testPhone(2),
        status: "APPROVED",
        role: "USER"
      }
    });
    createdUserIds.push(user1.id);
    regularUser1 = { id: user1.id, phone: user1.phone, role: "USER" };
    regularToken1 = createToken(user1.id, "USER");

    const user2 = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(3),
        name: "Stage 4 Regular User 2",
        phone: testPhone(3),
        status: "APPROVED",
        role: "USER"
      }
    });
    createdUserIds.push(user2.id);
    regularUser2 = { id: user2.id, phone: user2.phone, role: "USER" };
    regularToken2 = createToken(user2.id, "USER");

    const userPending = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(4),
        name: "Stage 4 Pending User",
        phone: testPhone(4),
        status: "PENDING",
        role: "USER"
      }
    });
    createdUserIds.push(userPending.id);
    pendingUser = { id: userPending.id, phone: userPending.phone, role: "USER" };
  });

  describe("POST /groups", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const response = await request(app)
        .post("/groups")
        .send({ name: "Alpha Squad" });

      expect(response.status).toBe(401);
      expect(response.body.code).toBe("UNAUTHORIZED");
    });

    it("rejects non-admin users with 403", async () => {
      const response = await request(app)
        .post("/groups")
        .set("Authorization", `Bearer ${regularToken1}`)
        .send({ name: "Alpha Squad" });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe("FORBIDDEN");
    });

    it("allows admin to create group without groupKeyWrappedDefault (optional)", async () => {
      const response = await request(app)
        .post("/groups")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Alpha Squad" });

      expect(response.status).toBe(201);
      expect(response.body.group).toBeDefined();
      expect(response.body.group.name).toBe("Alpha Squad");
      expect(response.body.group.createdBy).toBe(adminUser.id);
      expect(response.body.group.groupKeyWrappedDefault).toBeNull();

      testGroupId = response.body.group.id;
      createdGroupIds.push(testGroupId);

      // Verify audit log
      const audit = await prisma.auditLog.findFirst({
        where: {
          targetId: testGroupId,
          action: "GROUP_CREATED"
        }
      });
      expect(audit).not.toBeNull();
      expect(audit?.actorId).toBe(adminUser.id);
    });

    it("allows admin to create group with groupKeyWrappedDefault", async () => {
      const response = await request(app)
        .post("/groups")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          name: "Bravo Squad",
          groupKeyWrappedDefault: dummyKeyBase64
        });

      expect(response.status).toBe(201);
      expect(response.body.group).toBeDefined();
      expect(response.body.group.name).toBe("Bravo Squad");
      expect(response.body.group.groupKeyWrappedDefault).toBe(dummyKeyBase64);

      createdGroupIds.push(response.body.group.id);
    });

    it("rejects invalid input (short name) with 400", async () => {
      const response = await request(app)
        .post("/groups")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "A" });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("VALIDATION_ERROR");
    });

    it("rejects group creation with invalid base64 groupKeyWrappedDefault with 400", async () => {
      const response = await request(app)
        .post("/groups")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          name: "Invalid Base64 Group",
          groupKeyWrappedDefault: "not-valid-base64!"
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("GET /groups", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const response = await request(app).get("/groups");
      expect(response.status).toBe(401);
    });

    it("allows admin to list all groups with member counts and wrapped keys", async () => {
      const response = await request(app)
        .get("/groups")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.groups).toBeInstanceOf(Array);
      expect(response.body.groups.length).toBeGreaterThanOrEqual(2);

      const alpha = response.body.groups.find((g: { id: string }) => g.id === testGroupId);
      expect(alpha).toBeDefined();
      expect(alpha.name).toBe("Alpha Squad");
      expect(alpha.memberCount).toBe(0);
      expect(alpha).toHaveProperty("groupKeyWrappedDefault");
    });

    it("non-member USER gets no groups and no key field", async () => {
      const response = await request(app)
        .get("/groups")
        .set("Authorization", `Bearer ${regularToken1}`);

      expect(response.status).toBe(200);
      expect(response.body.groups).toBeInstanceOf(Array);
      expect(response.body.groups).toEqual([]);
    });
  });

  describe("POST /groups/:id/members", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const response = await request(app)
        .post(`/groups/${testGroupId}/members`)
        .send({
          userId: regularUser1.id,
          wrappedGroupKey: dummyKeyBase64
        });

      expect(response.status).toBe(401);
    });

    it("rejects non-admin users with 403", async () => {
      const response = await request(app)
        .post(`/groups/${testGroupId}/members`)
        .set("Authorization", `Bearer ${regularToken1}`)
        .send({
          userId: regularUser1.id,
          wrappedGroupKey: dummyKeyBase64
        });

      expect(response.status).toBe(403);
    });

    it("rejects adding member with invalid base64 wrappedGroupKey with 400", async () => {
      const response = await request(app)
        .post(`/groups/${testGroupId}/members`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          userId: regularUser1.id,
          wrappedGroupKey: "not-valid-base64!"
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("VALIDATION_ERROR");
    });

    it("allows admin to add approved member with dummy base64 wrappedGroupKey", async () => {
      const response = await request(app)
        .post(`/groups/${testGroupId}/members`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          userId: regularUser1.id,
          wrappedGroupKey: dummyKeyBase64
        });

      expect(response.status).toBe(201);
      expect(response.body.member).toMatchObject({
        groupId: testGroupId,
        userId: regularUser1.id,
        wrappedGroupKey: dummyKeyBase64
      });

      // Verify audit log
      const audit = await prisma.auditLog.findFirst({
        where: {
          action: "GROUP_MEMBER_ADDED",
          actorId: adminUser.id,
          targetId: regularUser1.id
        }
      });
      expect(audit).not.toBeNull();
    });

    it("member USER sees only own group", async () => {
      const response = await request(app)
        .get("/groups")
        .set("Authorization", `Bearer ${regularToken1}`);

      expect(response.status).toBe(200);
      expect(response.body.groups).toBeInstanceOf(Array);
      expect(response.body.groups).toHaveLength(1);
      expect(response.body.groups[0].id).toBe(testGroupId);
      expect(response.body.groups[0].name).toBe("Alpha Squad");
      expect(response.body.groups[0].memberCount).toBe(1);
      expect(response.body.groups[0]).not.toHaveProperty("groupKeyWrappedDefault");
      expect("groupKeyWrappedDefault" in response.body.groups[0]).toBe(false);

      // Verify non-member regularUser2 sees no groups and no key field
      const response2 = await request(app)
        .get("/groups")
        .set("Authorization", `Bearer ${regularToken2}`);

      expect(response2.status).toBe(200);
      expect(response2.body.groups).toEqual([]);
    });

    it("returns 409 when adding an existing member", async () => {
      const response = await request(app)
        .post(`/groups/${testGroupId}/members`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          userId: regularUser1.id,
          wrappedGroupKey: dummyKeyBase64
        });

      expect(response.status).toBe(409);
      expect(response.body.code).toBe("MEMBER_ALREADY_EXISTS");
    });

    it("returns 400 when adding a user whose status is not APPROVED", async () => {
      const response = await request(app)
        .post(`/groups/${testGroupId}/members`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          userId: pendingUser.id,
          wrappedGroupKey: dummyKeyBase64
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("USER_NOT_APPROVED");
    });

    it("returns 404 when group does not exist", async () => {
      const fakeGroupId = "clxxxxxxxxxxxxxxxxxxxxxxxxx";
      const response = await request(app)
        .post(`/groups/${fakeGroupId}/members`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          userId: regularUser2.id,
          wrappedGroupKey: dummyKeyBase64
        });

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("GROUP_NOT_FOUND");
    });
  });

  describe("GET /groups/:id/members/:userId/key", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const response = await request(app)
        .get(`/groups/${testGroupId}/members/${regularUser1.id}/key`);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe("UNAUTHORIZED");
    });

    it("allows target member to retrieve their own wrapped key", async () => {
      const response = await request(app)
        .get(`/groups/${testGroupId}/members/${regularUser1.id}/key`)
        .set("Authorization", `Bearer ${regularToken1}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        groupId: testGroupId,
        userId: regularUser1.id,
        wrappedGroupKey: dummyKeyBase64
      });
    });

    it("allows admin to retrieve member's wrapped key", async () => {
      const response = await request(app)
        .get(`/groups/${testGroupId}/members/${regularUser1.id}/key`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        groupId: testGroupId,
        userId: regularUser1.id,
        wrappedGroupKey: dummyKeyBase64
      });
    });

    it("enforces IDOR protection: rejects a third non-admin, non-member user attempting to fetch another member's key with 403", async () => {
      const response = await request(app)
        .get(`/groups/${testGroupId}/members/${regularUser1.id}/key`)
        .set("Authorization", `Bearer ${regularToken2}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe("FORBIDDEN");
      expect(response.body.error).toBe("You can only retrieve your own wrapped group key");
    });

    it("returns 404 MEMBER_NOT_FOUND when admin requests key for a user who is not a member of the group", async () => {
      const response = await request(app)
        .get(`/groups/${testGroupId}/members/${regularUser2.id}/key`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("MEMBER_NOT_FOUND");
      expect(response.body.error).toBe("Member not found in this group");
    });

    it("returns 404 MEMBER_NOT_FOUND when user requests their own key in a group they are not a member of", async () => {
      const response = await request(app)
        .get(`/groups/${testGroupId}/members/${regularUser2.id}/key`)
        .set("Authorization", `Bearer ${regularToken2}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("MEMBER_NOT_FOUND");
      expect(response.body.error).toBe("Member not found in this group");
    });
  });

  describe("DELETE /groups/:id/members/:userId", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const response = await request(app)
        .delete(`/groups/${testGroupId}/members/${regularUser1.id}`);

      expect(response.status).toBe(401);
    });

    it("rejects non-admin requests with 403", async () => {
      const response = await request(app)
        .delete(`/groups/${testGroupId}/members/${regularUser1.id}`)
        .set("Authorization", `Bearer ${regularToken1}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe("FORBIDDEN");
    });

    it("allows admin to remove a member and records GROUP_MEMBER_REMOVED audit log", async () => {
      const response = await request(app)
        .delete(`/groups/${testGroupId}/members/${regularUser1.id}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.message).toBe("Group member removed successfully");

      // Verify member is removed from DB
      const member = await prisma.groupMember.findUnique({
        where: {
          groupId_userId: {
            groupId: testGroupId,
            userId: regularUser1.id
          }
        }
      });
      expect(member).toBeNull();

      // Verify audit log
      const audit = await prisma.auditLog.findFirst({
        where: {
          action: "GROUP_MEMBER_REMOVED",
          actorId: adminUser.id,
          targetId: regularUser1.id
        }
      });
      expect(audit).not.toBeNull();
    });

    it("returns 404 when removing a member who is no longer in the group", async () => {
      const response = await request(app)
        .delete(`/groups/${testGroupId}/members/${regularUser1.id}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("MEMBER_NOT_FOUND");
    });
  });

  describe("GET /audit-log", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const response = await request(app).get("/audit-log");
      expect(response.status).toBe(401);
    });

    it("rejects non-admin requests with 403", async () => {
      const response = await request(app)
        .get("/audit-log")
        .set("Authorization", `Bearer ${regularToken1}`);

      expect(response.status).toBe(403);
    });

    it("returns paginated audit logs for admin", async () => {
      const response = await request(app)
        .get("/audit-log?limit=5&page=1")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.logs).toBeInstanceOf(Array);
      expect(response.body.pagination).toMatchObject({
        page: 1,
        limit: 5
      });
      expect(response.body.pagination.total).toBeGreaterThanOrEqual(3);
      expect(response.body.logs[0]).toHaveProperty("actor");
      expect(response.body.logs[0].actor).toHaveProperty("name");
    });

    it("filters audit logs by action", async () => {
      const response = await request(app)
        .get("/audit-log?action=GROUP_CREATED")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.logs.length).toBeGreaterThanOrEqual(1);
      for (const log of response.body.logs) {
        expect(log.action).toBe("GROUP_CREATED");
      }
    });

    it("filters audit logs by actorId", async () => {
      const response = await request(app)
        .get(`/audit-log?actorId=${adminUser.id}`)
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      expect(response.body.logs.length).toBeGreaterThanOrEqual(1);
      for (const log of response.body.logs) {
        expect(log.actorId).toBe(adminUser.id);
      }
    });
  });
});
