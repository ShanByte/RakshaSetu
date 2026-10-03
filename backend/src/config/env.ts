import { randomBytes } from "node:crypto";
import { z } from "zod";

function secretSchema(name: string) {
  return z.preprocess(
    (value) => (typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined),
    z
      .string()
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, `${name} must be base64`)
      .refine((value) => Buffer.from(value, "base64").length >= 32, {
        message: `${name} must contain at least 32 random bytes`
      })
      .default(() => {
        if ((process.env.NODE_ENV ?? "production") === "production") {
          throw new Error(`${name} must be set in production environment`);
        }
        return randomBytes(32).toString("base64");
      })
  );
}

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  CORS_ORIGINS: z
    .string()
    .min(1, "CORS_ORIGINS must list at least one explicit origin")
    .transform((value) => value.split(",").map((origin) => origin.trim()).filter(Boolean))
    .refine((origins) => origins.length > 0 && !origins.includes("*"), {
      message: "CORS_ORIGINS must contain explicit origins and cannot include *"
    }),
  JWT_SECRET: secretSchema("JWT_SECRET"),
  JWT_REFRESH_SECRET: secretSchema("JWT_REFRESH_SECRET"),
  OTP_MODE: z.enum(["console", "sms"]).default("console"),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_OTP_MAX: z.coerce.number().int().positive().default(() => (process.env.NODE_ENV === "test" ? 100 : 3)),
  RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().positive().default(() => (process.env.NODE_ENV === "test" ? 100 : 5)),
  RATE_LIMIT_REGISTER_MAX: z.coerce.number().int().positive().default(5)
});

export const env = environmentSchema.parse({
  NODE_ENV: process.env.NODE_ENV || undefined,
  PORT: process.env.PORT || undefined,
  CORS_ORIGINS: process.env.CORS_ORIGINS,
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
  OTP_MODE: process.env.OTP_MODE || undefined,
  RATE_LIMIT_WINDOW_MS: process.env.RATE_LIMIT_WINDOW_MS || undefined,
  RATE_LIMIT_OTP_MAX: process.env.RATE_LIMIT_OTP_MAX || undefined,
  RATE_LIMIT_LOGIN_MAX: process.env.RATE_LIMIT_LOGIN_MAX || undefined,
  RATE_LIMIT_REGISTER_MAX: process.env.RATE_LIMIT_REGISTER_MAX || undefined
});
