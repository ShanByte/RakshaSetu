import { randomBytes, randomInt, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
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

function testPhone(sequence: number): string {
  return `+91${runDigits}${sequence.toString().padStart(4, "0")}`;
}

function testServicePpoId(sequence: number): string {
  return `TEST-${runId.toUpperCase()}-${sequence}`;
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for Stage 3 integration tests");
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

  await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.auditLog.deleteMany({ where: { targetId: { in: createdUserIds } } });
  await prisma.verificationRequest.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

describe.sequential("Stage 3 Login, Refresh Token, and Logout endpoints", () => {
  const plainOtp = "654321";
  let approvedUserId: string;
  let approvedUserPhone: string;
  let refreshTokenCookie: string;

  it("POST /login validates credentials, sets httpOnly cookie, and issues access token", async () => {
    approvedUserPhone = testPhone(1);
    const user = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(1),
        name: "Stage Three Approved User",
        phone: approvedUserPhone,
        status: "APPROVED",
        role: "USER"
      }
    });
    approvedUserId = user.id;
    createdUserIds.push(user.id);

    const hashedOtp = await bcrypt.hash(plainOtp, 10);
    await prisma.verificationRequest.create({
      data: {
        userId: user.id,
        decision: "APPROVE",
        otpHash: hashedOtp,
        otpExpiresAt: new Date(Date.now() + 5 * 60 * 1000)
      }
    });

    const response = await request(app)
      .post("/login")
      .send({
        phone: approvedUserPhone,
        otp: plainOtp
      });

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty("accessToken");
    expect(typeof response.body.accessToken).toBe("string");
    expect(response.body.user).toMatchObject({
      id: approvedUserId,
      name: "Stage Three Approved User",
      phone: approvedUserPhone,
      role: "USER"
    });
    // Crucial: refresh token must NOT be in JSON body
    expect(response.body).not.toHaveProperty("refreshToken");

    // Verify Set-Cookie header contains httpOnly refreshToken cookie
    const cookies = response.headers["set-cookie"];
    expect(cookies).toBeDefined();
    const cookieHeader = Array.isArray(cookies) ? cookies.join("; ") : cookies;
    expect(cookieHeader).toContain("refreshToken=");
    expect(cookieHeader.toLowerCase()).toContain("httponly");
    expect(cookieHeader.toLowerCase()).toContain("samesite=strict");

    // Extract cookie for subsequent tests
    const match = /refreshToken=([^;]+)/.exec(cookieHeader);
    expect(match).not.toBeNull();
    refreshTokenCookie = `refreshToken=${match![1]}`;

    // Verify OTP was cleared to prevent replay
    const verificationRequest = await prisma.verificationRequest.findFirstOrThrow({
      where: { userId: approvedUserId }
    });
    expect(verificationRequest.otpHash).toBeNull();
    expect(verificationRequest.otpExpiresAt).toBeNull();

    // Verify refresh token was stored in DB
    const storedTokens = await prisma.refreshToken.findMany({
      where: { userId: approvedUserId }
    });
    expect(storedTokens.length).toBe(1);
    expect(storedTokens[0]!.revokedAt).toBeNull();
  });

  it("POST /login rejects replay, wrong OTP, expired OTP, and unapproved users", async () => {
    // 1. Replay attack with same OTP must fail
    const replay = await request(app)
      .post("/login")
      .send({ phone: approvedUserPhone, otp: plainOtp });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("INVALID_CREDENTIALS");

    // 2. Wrong OTP for an approved user
    const wrongOtpUser = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(2),
        name: "Wrong OTP User",
        phone: testPhone(2),
        status: "APPROVED",
        role: "USER"
      }
    });
    createdUserIds.push(wrongOtpUser.id);
    await prisma.verificationRequest.create({
      data: {
        userId: wrongOtpUser.id,
        decision: "APPROVE",
        otpHash: await bcrypt.hash("111222", 10),
        otpExpiresAt: new Date(Date.now() + 5 * 60 * 1000)
      }
    });

    const wrongOtp = await request(app)
      .post("/login")
      .send({ phone: testPhone(2), otp: "999999" });
    expect(wrongOtp.status).toBe(401);
    expect(wrongOtp.body.code).toBe("INVALID_CREDENTIALS");

    // 3. Expired OTP
    const expiredUser = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(3),
        name: "Expired OTP User",
        phone: testPhone(3),
        status: "APPROVED",
        role: "USER"
      }
    });
    createdUserIds.push(expiredUser.id);
    await prisma.verificationRequest.create({
      data: {
        userId: expiredUser.id,
        decision: "APPROVE",
        otpHash: await bcrypt.hash("123456", 10),
        otpExpiresAt: new Date(Date.now() - 1000) // expired
      }
    });

    const expired = await request(app)
      .post("/login")
      .send({ phone: testPhone(3), otp: "123456" });
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe("OTP_EXPIRED");

    // 4. Pending or non-approved user
    const pendingUser = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(4),
        name: "Pending Status User",
        phone: testPhone(4),
        status: "PENDING",
        role: "USER"
      }
    });
    createdUserIds.push(pendingUser.id);

    const pending = await request(app)
      .post("/login")
      .send({ phone: testPhone(4), otp: "123456" });
    expect(pending.status).toBe(401);
    expect(pending.body.code).toBe("INVALID_CREDENTIALS");

    // 5. Malformed input
    const malformed = await request(app)
      .post("/login")
      .send({ phone: "not-a-phone", otp: "12" });
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe("VALIDATION_ERROR");
  });

  it("POST /refresh-token successfully exchanges a valid refresh token cookie for a new access token", async () => {
    const response = await request(app)
      .post("/refresh-token")
      .set("Cookie", [refreshTokenCookie]);

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty("accessToken");
    expect(typeof response.body.accessToken).toBe("string");
  });

  it("POST /refresh-token rejects missing, invalid, or forged refresh tokens", async () => {
    // Missing cookie
    const noCookie = await request(app).post("/refresh-token");
    expect(noCookie.status).toBe(401);
    expect(noCookie.body.code).toBe("UNAUTHORIZED");

    // Forged signature
    const forgedToken = "refreshToken=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.bogus_signature";
    const invalidSig = await request(app)
      .post("/refresh-token")
      .set("Cookie", [forgedToken]);
    expect(invalidSig.status).toBe(401);
    expect(invalidSig.body.code).toBe("INVALID_REFRESH_TOKEN");
  });

  it("POST /logout revokes the refresh token and clears the cookie", async () => {
    const logoutRes = await request(app)
      .post("/logout")
      .set("Cookie", [refreshTokenCookie]);

    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ message: "Logged out successfully" });

    // Verify cookie was cleared
    const cookies = logoutRes.headers["set-cookie"];
    const cookieHeader = Array.isArray(cookies) ? cookies.join("; ") : (cookies ?? "");
    expect(cookieHeader.toLowerCase()).toContain("refreshtoken=;");
    expect(cookieHeader.toLowerCase()).toMatch(/max-age=0|expires=thu, 01 jan 1970/);

    // Verify token marked revoked in database
    const storedToken = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: approvedUserId }
    });
    expect(storedToken.revokedAt).not.toBeNull();

    // Verify subsequent /refresh-token call is rejected as REVOKED
    const rejectedRefresh = await request(app)
      .post("/refresh-token")
      .set("Cookie", [refreshTokenCookie]);

    expect(rejectedRefresh.status).toBe(401);
    expect(rejectedRefresh.body.code).toBe("REVOKED_REFRESH_TOKEN");
  });

  it("POST /request-otp reissues an OTP by UPDATING the existing approved verification request", async () => {
    // Check initial count of verification requests
    const initialCount = await prisma.verificationRequest.count({
      where: { userId: approvedUserId }
    });
    expect(initialCount).toBe(1);

    const beforeRequest = await prisma.verificationRequest.findFirstOrThrow({
      where: { userId: approvedUserId }
    });
    expect(beforeRequest.otpHash).toBeNull();

    // Call /request-otp
    const res = await request(app)
      .post("/request-otp")
      .send({ phone: approvedUserPhone });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: "If this phone number is registered and approved, an OTP has been sent."
    });

    // Verify row count did NOT increase (STRICT UPDATE, no INSERT)
    const afterCount = await prisma.verificationRequest.count({
      where: { userId: approvedUserId }
    });
    expect(afterCount).toBe(initialCount);

    // Verify the existing row was updated with new hash and expiry
    const afterRequest = await prisma.verificationRequest.findFirstOrThrow({
      where: { userId: approvedUserId }
    });
    expect(afterRequest.id).toBe(beforeRequest.id);
    expect(afterRequest.otpHash).toMatch(/^\$2[aby]\$/);
    expect(afterRequest.otpExpiresAt?.getTime()).toBeGreaterThan(Date.now());

    // Non-existent or unapproved phone returns identical generic message
    const nonExistent = await request(app)
      .post("/request-otp")
      .send({ phone: "+911111111111" });
    expect(nonExistent.status).toBe(200);
    expect(nonExistent.body).toEqual({
      message: "If this phone number is registered and approved, an OTP has been sent."
    });

    // Malformed phone returns 400
    const malformed = await request(app)
      .post("/request-otp")
      .send({ phone: "invalid" });
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe("VALIDATION_ERROR");
  });

  it("SECURITY: asserts devOtp is strictly absent from both /request-otp and /admin/approve/:id response bodies when NODE_ENV is not development", async () => {
    // 1. Assert devOtp is absent from /request-otp response
    const otpRes = await request(app)
      .post("/request-otp")
      .send({ phone: approvedUserPhone });

    expect(otpRes.status).toBe(200);
    expect(otpRes.body).not.toHaveProperty("devOtp");
    expect("devOtp" in otpRes.body).toBe(false);

    // 2. Assert devOtp is absent from /admin/approve/:id response
    const admin = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(88),
        name: "Security Admin Tester",
        phone: testPhone(88),
        status: "APPROVED",
        role: "ADMIN"
      }
    });
    createdUserIds.push(admin.id);

    const adminToken = jwt.sign({ userId: admin.id, role: "ADMIN" }, jwtSecret, {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "15m"
    });

    const pendingUser = await prisma.user.create({
      data: {
        servicePpoId: testServicePpoId(89),
        name: "Security Target User",
        phone: testPhone(89),
        status: "PENDING",
        role: "USER"
      }
    });
    createdUserIds.push(pendingUser.id);

    await prisma.verificationRequest.create({
      data: {
        userId: pendingUser.id
      }
    });

    const approveRes = await request(app)
      .post(`/admin/approve/${pendingUser.id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ decision: "APPROVE" });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body).not.toHaveProperty("devOtp");
    expect("devOtp" in approveRes.body).toBe(false);
  });
});

