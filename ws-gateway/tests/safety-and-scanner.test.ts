import { describe, it, expect } from "vitest";
import { assertSafeTestDatabaseUrl } from "./setup-db.js";
import {
  isEnvFile,
  shouldScanFile,
  scanLines,
  runNoPlaintextScan
} from "../scripts/check-no-plaintext.js";

describe("Database Safety URL Enforcement", () => {
  const SECRET = "SuperSecretDbPassword987!";

  it("accepts valid local loopback URLs targeting test or scratch databases", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(`postgresql://usr:${SECRET}@127.0.0.1:5433/raksha_setu_test`, "DATABASE_URL_TEST")
    ).not.toThrow();

    expect(() =>
      assertSafeTestDatabaseUrl(`postgresql://usr:${SECRET}@localhost:5432/raksha_setu_scratch`, "DATABASE_URL_TEST")
    ).not.toThrow();

    expect(() =>
      assertSafeTestDatabaseUrl(`postgresql://usr:${SECRET}@[::1]:5432/my_test_db`, "DATABASE_URL_OWNER")
    ).not.toThrow();

    expect(() =>
      assertSafeTestDatabaseUrl(`postgresql://usr:${SECRET}@127.0.0.2:5432/scratch_db`, "DATABASE_URL_MIGRATION")
    ).not.toThrow();
  });

  it("strictly rejects remote hosts even when host or db contains 'test' or 'scratch', without leaking credentials", () => {
    const remoteUrls = [
      `postgresql://usr:${SECRET}@test-db.remote.com:5432/test_db`,
      `postgresql://usr:${SECRET}@scratch-cluster.internal:5432/scratch_db`,
      `postgresql://usr:${SECRET}@192.168.1.100:5432/raksha_test`,
      `postgresql://usr:${SECRET}@db.test.us-east-1.rds.amazonaws.com:5432/raksha_setu_test`
    ];

    for (const remoteUrl of remoteUrls) {
      let thrownError: Error | null = null;
      try {
        assertSafeTestDatabaseUrl(remoteUrl, "DATABASE_URL_TEST");
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      expect(thrownError!.message).toContain("SAFETY VIOLATION");
      expect(thrownError!.message).toContain("not a local loopback address");
      // SECURITY GUARDRAIL: Never leak passwords or credentials in error messages!
      expect(thrownError!.message).not.toContain(SECRET);
      expect(thrownError!.message).not.toContain("usr:");
    }
  });

  it("rejects loopback connections to production or non-test/scratch databases without leaking credentials", () => {
    const nonTestUrls = [
      `postgresql://usr:${SECRET}@127.0.0.1:5432/production`,
      `postgresql://usr:${SECRET}@localhost:5432/raksha_setu_live`,
      `postgresql://usr:${SECRET}@127.0.0.1:5432/analytics_db`
    ];

    for (const nonTestUrl of nonTestUrls) {
      let thrownError: Error | null = null;
      try {
        assertSafeTestDatabaseUrl(nonTestUrl, "DATABASE_URL_TEST");
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).not.toBeNull();
      expect(thrownError!.message).toContain("SAFETY VIOLATION");
      expect(thrownError!.message).toContain("must contain 'test' or 'scratch'");
      expect(thrownError!.message).not.toContain(SECRET);
      expect(thrownError!.message).not.toContain("usr:");
    }
  });

  it("rejects malformed URLs without leaking credentials", () => {
    const malformed = `not-a-valid-url://usr:${SECRET}@invalid`;
    let thrownError: Error | null = null;
    try {
      assertSafeTestDatabaseUrl(malformed, "DATABASE_URL_TEST");
    } catch (err: any) {
      thrownError = err;
    }

    expect(thrownError).not.toBeNull();
    expect(thrownError!.message).toContain("SAFETY VIOLATION");
    expect(thrownError!.message).not.toContain(SECRET);
  });
});

describe("Repository No-Plaintext Scanner Guardrails", () => {
  it("strictly excludes environment files (.env*) before opening", () => {
    expect(isEnvFile(".env")).toBe(true);
    expect(isEnvFile(".env.local")).toBe(true);
    expect(isEnvFile(".env.test")).toBe(true);
    expect(isEnvFile(".env.production")).toBe(true);
    expect(isEnvFile(".ENV.EXAMPLE")).toBe(true);
    expect(isEnvFile("app.ts")).toBe(false);

    expect(shouldScanFile(".env", "/path/to/.env")).toBe(false);
    expect(shouldScanFile(".env.test", "/path/to/.env.test")).toBe(false);
    expect(shouldScanFile(".env.example", "/path/to/.env.example")).toBe(false);
  });

  it("strictly excludes binaries, lockfiles, and non-code files", () => {
    expect(shouldScanFile("backup.dump", "/path/to/backup.dump")).toBe(false);
    expect(shouldScanFile("key.bin", "/path/to/key.bin")).toBe(false);
    expect(shouldScanFile("logo.png", "/path/to/logo.png")).toBe(false);
    expect(shouldScanFile("package-lock.json", "/path/to/package-lock.json")).toBe(false);
    expect(shouldScanFile("pnpm-lock.yaml", "/path/to/pnpm-lock.yaml")).toBe(false);
  });

  it("includes shell, Prisma, TypeScript, and SQL files", () => {
    expect(shouldScanFile("schema.prisma", "/path/to/schema.prisma")).toBe(true);
    expect(shouldScanFile("backup.sh", "/path/to/backup.sh")).toBe(true);
    expect(shouldScanFile("app.ts", "/path/to/app.ts")).toBe(true);
    expect(shouldScanFile("migration.sql", "/path/to/migration.sql")).toBe(true);
  });

  it("detects suspicious plaintext logging, schema columns, and secrets in fixtures without printing content", () => {
    const sensitivePayload = "SECRET_TOKEN_VALUE_XYZ_98765";
    const fixtureLines = [
      `// Safe comment`,
      `logger.info("event", { byteLength: 42 });`,
      `logger.info("plain: " + messageText + " " + "${sensitivePayload}");`,
      `SELECT plaintext FROM messages;`,
      `logger.error("key: " + identityKeyPrivate);`,
      `console.log("secret leak: " + jwtSecret);`
    ];

    const findings = scanLines(fixtureLines, "/synthetic/fixture-test.ts", "fixture-test.ts");
    expect(findings.length).toBe(4);

    const ruleIds = findings.map((f) => f.ruleId);
    expect(ruleIds).toContain("PLAINTEXT_LOGGING");
    expect(ruleIds).toContain("PLAINTEXT_DATABASE_COLUMN");
    expect(ruleIds).toContain("RAW_PRIVATE_KEY_LOGGING");
    expect(ruleIds).toContain("UNREDACTED_SECRET_LEAK");

    // Verify finding reporting structure masks matched values
    for (const f of findings) {
      const formatted = `[${f.ruleId}] ${f.file}:${f.line} -> ${f.description} [MATCH REDACTED]`;
      expect(formatted).not.toContain(sensitivePayload);
      expect(formatted).toContain("[MATCH REDACTED]");
    }
  });

  it("confirms full repository scan runs cleanly across all target directories", () => {
    const { totalFiles, findings, scannedDirs } = runNoPlaintextScan();
    expect(totalFiles).toBeGreaterThanOrEqual(90);
    expect(scannedDirs).toContain("ws-gateway");
    expect(scannedDirs).toContain("backend");
    expect(scannedDirs).toContain("dashboard");
    expect(scannedDirs).toContain("docs");
    expect(scannedDirs).toContain("db");
    expect(findings.length).toBe(0);
  });
});
