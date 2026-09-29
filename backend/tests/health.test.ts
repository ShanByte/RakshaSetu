import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";

let app: ReturnType<typeof import("../src/app.js")["createApp"]>;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.CORS_ORIGINS = "http://localhost:5173";
  const { createApp } = await import("../src/app.js");
  app = createApp();
});

describe("GET /health", () => {
  it("returns an ok status", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("returns a standardized error for an unknown route", async () => {
    const response = await request(app).get("/not-a-route");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Route not found", code: "NOT_FOUND" });
  });
});
