import { randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearBundleStore } from "../src/controllers/prekey.controller.js";

const jwtSecret = randomBytes(32).toString("base64");
const refreshSecret = randomBytes(32).toString("base64");

let app: ReturnType<typeof import("../src/app.js")["createApp"]>;

const aliceUserId = "cuid_alice_tactical_1111";
const bobUserId = "cuid_bob_field_2222";

let aliceToken: string;
let bobToken: string;

function makeToken(userId: string): string {
  return jwt.sign(
    { userId, role: "USER" },
    jwtSecret,
    {
      algorithm: "HS256",
      audience: "raksha-setu-api",
      issuer: "raksha-setu",
      expiresIn: "15m"
    }
  );
}

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.PORT = "3000";
  process.env.CORS_ORIGINS = "http://localhost:5173";
  process.env.JWT_SECRET = jwtSecret;
  process.env.JWT_REFRESH_SECRET = refreshSecret;

  const { createApp } = await import("../src/app.js");
  app = createApp();

  aliceToken = makeToken(aliceUserId);
  bobToken = makeToken(bobUserId);
});

beforeEach(() => {
  clearBundleStore();
});

describe("Signal Pre-Key Bundle Endpoints (Stage 2)", () => {
  const sampleBundle = {
    registrationId: 15145,
    deviceId: 1,
    identityKey: "BQ+v7vR3Z4R4e9yJ1mK8L0vB7xN9qW2eE4rT6yU8iO0=",
    signedPreKey: {
      keyId: 1,
      publicKey: "BQ+w8wS4a5S5f0zK2nL9M1wC8yO0rX3fF5sU7zV9jP1=",
      signature: "kE+x9xT5b6T6g1aL3oM0N2xD9zP1sY4gG6tV8aW0kQ2lR3mS5tU7vW9xY1zA3bC5dE7fG9hI1jK3lM5nO7pQ9rS1tU3vW5xY7zA9bC1dE3fG5hI7jK9lM1nO3pQ=="
    },
    kyberPreKey: {
      keyId: 1,
      publicKey: "a3liZXJfcG9zdF9xdWFudHVtX3B1YmxpY19rZXlfYnl0ZXM=",
      signature: "a3liZXJfc2lnbmF0dXJlX2J5dGVzX2hlcmU="
    },
    oneTimePreKeys: [
      { keyId: 1, publicKey: "BQ+c1dE2fG3hI4jK5lM6nO7pQ8rS9tU0vW1xY2zA3bC=" },
      { keyId: 2, publicKey: "BQ+dE4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6e=" },
      { keyId: 3, publicKey: "BQ+f4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6eF=" }
    ]
  };

  it("POST /api/v1/prekeys requires authentication", async () => {
    const res = await request(app)
      .post("/api/v1/prekeys")
      .send(sampleBundle);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
  });

  it("POST /api/v1/prekeys validates input schema", async () => {
    const res = await request(app)
      .post("/api/v1/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ registrationId: "invalid" });

    expect(res.status).toBe(400);
  });

  it("POST /api/v1/prekeys publishes bundle successfully", async () => {
    const res = await request(app)
      .post("/api/v1/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(sampleBundle);

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("success");
    expect(res.body.userId).toBe(aliceUserId);
    expect(res.body.publishedKeysCount).toBe(3);
    expect(res.body.expiresAt).toBeDefined();
  });

  it("GET /api/v1/prekeys/count/me returns available prekey count", async () => {
    await request(app)
      .post("/api/v1/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(sampleBundle);

    const res = await request(app)
      .get("/api/v1/prekeys/count/me")
      .set("Authorization", `Bearer ${aliceToken}`);

    expect(res.status).toBe(200);
    expect(res.body.userId).toBe(aliceUserId);
    expect(res.body.availablePreKeysCount).toBe(3);
  });

  it("GET /api/v1/prekeys/:userId retrieves bundle and pops 1 OTPK atomically", async () => {
    // Alice publishes 3 OTPKs
    await request(app)
      .post("/api/v1/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(sampleBundle);

    // Bob fetches Alice's bundle
    const fetch1 = await request(app)
      .get(`/api/v1/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);

    expect(fetch1.status).toBe(200);
    expect(fetch1.body.userId).toBe(aliceUserId);
    expect(fetch1.body.registrationId).toBe(15145);
    expect(fetch1.body.identityKey).toBe(sampleBundle.identityKey);
    expect(fetch1.body.signedPreKey).toEqual(sampleBundle.signedPreKey);
    expect(fetch1.body.kyberPreKey).toEqual(sampleBundle.kyberPreKey);
    expect(fetch1.body.oneTimePreKey).toEqual({
      keyId: 1,
      publicKey: "BQ+c1dE2fG3hI4jK5lM6nO7pQ8rS9tU0vW1xY2zA3bC="
    });
    // Ensure no private key material is returned anywhere in response
    expect(JSON.stringify(fetch1.body)).not.toContain("privateKey");
    expect(JSON.stringify(fetch1.body)).not.toContain("secretKey");

    // Bob fetches Alice's bundle again -> gets OTPK #2
    const fetch2 = await request(app)
      .get(`/api/v1/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);

    expect(fetch2.status).toBe(200);
    expect(fetch2.body.oneTimePreKey).toEqual({
      keyId: 2,
      publicKey: "BQ+dE4gH5iJ6kL7mN8oP9qR0sT1uV2wX3yZ4aB5cD6e="
    });

    // Alice's remaining count is now 1
    const countRes = await request(app)
      .get("/api/v1/prekeys/count/me")
      .set("Authorization", `Bearer ${aliceToken}`);
    expect(countRes.body.availablePreKeysCount).toBe(1);
  });

  it("returns oneTimePreKey: null when OTPK pool is exhausted (Signal 3-DH fallback)", async () => {
    // Alice publishes bundle with only 1 OTPK
    await request(app)
      .post("/api/v1/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        ...sampleBundle,
        oneTimePreKeys: [{ keyId: 10, publicKey: "OTPK10==" }]
      });

    // Fetch 1: consumes OTPK #10
    const res1 = await request(app)
      .get(`/api/v1/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);
    expect(res1.body.oneTimePreKey).toEqual({ keyId: 10, publicKey: "OTPK10==" });

    // Fetch 2: pool exhausted -> oneTimePreKey is null
    const res2 = await request(app)
      .get(`/api/v1/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);
    expect(res2.body.oneTimePreKey).toBeNull();
    expect(res2.body.identityKey).toBe(sampleBundle.identityKey);
    expect(res2.body.signedPreKey).toBeDefined();
    expect(res2.body.kyberPreKey).toBeDefined();
  });

  it("POST /api/v1/prekeys/replenish replenishes one-time prekeys", async () => {
    // Alice publishes initial bundle
    await request(app)
      .post("/api/v1/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        ...sampleBundle,
        oneTimePreKeys: [{ keyId: 1, publicKey: "KEY1==" }]
      });

    // Bob consumes the only key
    await request(app)
      .get(`/api/v1/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);

    // Alice replenishes 2 new keys
    const replenishRes = await request(app)
      .post("/api/v1/prekeys/replenish")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        oneTimePreKeys: [
          { keyId: 2, publicKey: "KEY2==" },
          { keyId: 3, publicKey: "KEY3==" }
        ]
      });

    expect(replenishRes.status).toBe(200);
    expect(replenishRes.body.status).toBe("success");
    expect(replenishRes.body.replenishedCount).toBe(2);
    expect(replenishRes.body.totalAvailablePreKeys).toBe(2);

    // Bob fetches again -> receives KEY2
    const fetchAfterReplenish = await request(app)
      .get(`/api/v1/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);
    expect(fetchAfterReplenish.body.oneTimePreKey).toEqual({ keyId: 2, publicKey: "KEY2==" });
  });

  it("GET /api/v1/prekeys/:userId returns 404 for unknown user", async () => {
    const res = await request(app)
      .get("/api/v1/prekeys/unknown_user_cuid_9999")
      .set("Authorization", `Bearer ${aliceToken}`);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("PREKEY_BUNDLE_NOT_FOUND");
  });

  it("Supports alternative route prefix /prekeys", async () => {
    const postRes = await request(app)
      .post("/prekeys")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send(sampleBundle);
    expect(postRes.status).toBe(201);

    const getRes = await request(app)
      .get(`/prekeys/${aliceUserId}`)
      .set("Authorization", `Bearer ${bobToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.userId).toBe(aliceUserId);
  });
});
