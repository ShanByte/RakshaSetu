import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  DATABASE_URL: z.string().min(1).default("postgresql://postgres@127.0.0.1:5432/raksha_setu"),
  DATABASE_URL_TEST: z.string().optional(),
  JWT_SECRET: z
    .string({ required_error: "JWT_SECRET must be provided and cannot be blank" })
    .min(32, "JWT_SECRET must be at least 32 characters long")
    .default(() => {
      if (process.env.NODE_ENV === "production") {
        throw new Error("JWT_SECRET must be explicitly provided in production");
      }
      return "0123456789012345678901234567890123456789012345678901234567890123";
    }),
  ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:5173")
    .transform((val) => val.split(",").map((s) => s.trim()).filter(Boolean)),
  MAX_PAYLOAD_BYTES: z.coerce.number().int().min(1024).max(10485760).default(65536),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info")
});

export type EnvConfig = z.infer<typeof envSchema>;

export function loadEnv(overrides?: Partial<Record<string, string>>): EnvConfig {
  const merged: Record<string, unknown> = { ...process.env };

  // Treat blank variables in .env (template format) as undefined so defaults apply
  for (const [key, val] of Object.entries(merged)) {
    if (typeof val === "string" && val.trim().length === 0) {
      delete merged[key];
    }
  }

  // Explicit overrides (including intentional blank strings to test validation) take precedence
  if (overrides) {
    for (const [key, val] of Object.entries(overrides)) {
      merged[key] = val;
    }
  }

  return envSchema.parse(merged);
}

export const env = loadEnv();
