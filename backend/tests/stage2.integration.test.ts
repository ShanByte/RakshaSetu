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
let adminId: string;
let adminToken: string;
let registeredUserId: string;
const createdUserIds: string[] = [];

function testPhone(sequence: number): string {
  return `+91${runDigits}${sequence.toString().padStart(4, "0")}`;
}

function testServicePpoId(sequence: number): string {
  return `TEST-${runId.toUpperCase()}-${sequence}`;
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for Stage 2 integration tests");
  }

  process.env.NODE_ENV = "test";
  process.env.CORS_ORIGINS = "http://localhost:5173";
  process.env.JWT_SECRET = jwtSecret;
  process.env.JWT_REFRESH_SECRET = refreshSecret;

  ({ prisma } = await import("../src/config/prisma.js"));
  const { createApp } = await import("../src/app.js");
  app = createApp();

  const admin = await prisma.user.create({
    data: {
      servicePpoId: testServicePpoId(1),
      name: "Stage Two Admin",
      phone: testPhone(1),
      status: "APPROVED",
      role: "ADMIN"
    }
  });
  adminId = admin.id;
  createdUserIds.push(admin.id);
  adminToken = jwt.sign({ userId: admin.id, role: "ADMIN" }, jwtSecret, {
    algorithm: "HS256",
    audience: "raksha-setu-api",
    issuer: "raksha-setu",
    expiresIn: "15m"
  });
});

afterAll(async () => {
  if (!prisma) {
    return;
  }

  await prisma.auditLog.deleteMany({ where: { targetId: { in: createdUserIds } } });
  await prisma.verificationRequest.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

describe.sequential("Stage 2 registration and verification endpoints", () => {
  it("POST /register creates a pending user and verification request", async () => {
    const response = await request(app)
      .post("/register")
      .send({
        servicePpoId: testServicePpoId(2).toLowerCase(),
        name: "  Pending User  ",
        phone: `${testPhone(2).slice(0, 3)} ${testPhone(2).slice(3)}`
      });

    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({
      servicePpoId: testServicePpoId(2),
      name: "Pending User",
      phone: testPhone(2),
      status: "PENDING"
    });

    registeredUserId = response.body.user.id;
    createdUserIds.push(registeredUserId);
    await expect(prisma.verificationRequest.findFirstOrThrow({ where: { userId: registeredUserId } })).resolves.toMatchObject({
      userId: registeredUserId,
      decision: null
    });
  });

  it("POST /register rejects malformed and duplicate input", async () => {
    const invalid = await request(app).post("/register").send({ servicePpoId: "x", name: "A", phone: "not-a-phone" });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: "Invalid request data", code: "VALIDATION_ERROR" });

    const duplicate = await request(app).post("/register").send({
      servicePpoId: testServicePpoId(3),
      name: "Duplicate Phone",
      phone: testPhone(2)
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("DUPLICATE_USER");
  });

  it("GET /admin/verification-queue allows admins and rejects regular users", async () => {
    const regularUser = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(4),
        name: "Regular User",
        phone: testPhone(4),
        status: "PENDING",
        role: "USER"
      }
    });
    createdUserIds.push(regularUser.id);
    const regularToken = jwt.sign({ userId: regularUser.id, role: "USER" }, jwtSecret, {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "15m"
    });

    const denied = await request(app)
      .get("/admin/verification-queue")
      .set("Authorization", `Bearer ${regularToken}`);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("FORBIDDEN");

    const allowed = await request(app)
      .get("/admin/verification-queue")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body.users).toEqual(expect.arrayContaining([expect.objectContaining({ id: registeredUserId })]));
  });

  it("POST /admin/approve/:id approves a user, hashes the OTP, and writes an audit event", async () => {
    const response = await request(app)
      .post(`/admin/approve/${registeredUserId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ decision: "APPROVE" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ message: "User approved" });
    expect(response.body).not.toHaveProperty("devOtp");
    expect("devOtp" in response.body).toBe(false);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: registeredUserId } });
    const verificationRequest = await prisma.verificationRequest.findFirstOrThrow({ where: { userId: registeredUserId } });
    const auditLog = await prisma.auditLog.findFirstOrThrow({ where: { targetId: registeredUserId } });
    expect(user.status).toBe("APPROVED");
    expect(verificationRequest).toMatchObject({ decision: "APPROVE", reviewedBy: adminId });
    expect(verificationRequest.otpHash).toMatch(/^\$2[aby]\$/);
    expect(verificationRequest.otpExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(auditLog).toMatchObject({ actorId: adminId, action: "USER_APPROVED" });
  });

  it("POST /admin/approve/:id rejects invalid decisions and supports rejection", async () => {
    const invalid = await request(app)
      .post(`/admin/approve/${registeredUserId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ decision: "INVALID" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("VALIDATION_ERROR");

    const registration = await request(app).post("/register").send({
      servicePpoId: testServicePpoId(5),
      name: "Rejected User",
      phone: testPhone(5)
    });
    const rejectedUserId = registration.body.user.id as string;
    createdUserIds.push(rejectedUserId);

    const rejected = await request(app)
      .post(`/admin/approve/${rejectedUserId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ decision: "REJECT" });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toEqual({ message: "User rejected" });
    await expect(prisma.user.findUniqueOrThrow({ where: { id: rejectedUserId } })).resolves.toMatchObject({ status: "REJECTED" });
  });
});
