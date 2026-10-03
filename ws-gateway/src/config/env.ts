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
    .min(32, "JWT_SECRET must be at least 32 characters long"),
  ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:5173")
    .transform((val) => val.split(",").map((s) => s.trim()).filter(Boolean)),
  MAX_PAYLOAD_BYTES: z.coerce.number().int().min(1024).max(10485760).default(65536),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  PING_INTERVAL_MS: z.coerce.number().int().min(100).default(30000),
  RATE_LIMIT_BURST: z.coerce.number().int().min(1).default(20),
  RATE_LIMIT_PER_SEC: z.coerce.number().int().min(1).default(10),
  PRE_AUTH_MAX_SOCKETS_PER_IP: z.coerce.number().int().min(1).default(5),
  SEND_BUFFER_HIGH_WATER: z.coerce.number().int().min(1).default(131072),
  SWEEP_INTERVAL_MS: z.coerce.number().int().min(100).default(5000),
  REDELIVERY_MS: z.coerce.number().int().min(100).default(10000),
  STATUS_CHECK_INTERVAL_MS: z.coerce.number().int().min(100).default(10000),
  INSTANCE_ID: z.string().min(1).default(() => `inst_${Math.random().toString(36).substring(2, 10)}`),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  TRUST_PROXY: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => val === true || val === "true" || val === "1")
    .default(false)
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

export let env: EnvConfig;
try {
  env = loadEnv();
} catch {
  // Lazily initialized when loadEnv is explicitly called with config
}
