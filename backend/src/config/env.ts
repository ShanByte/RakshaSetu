import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  CORS_ORIGINS: z
    .string()
    .min(1, "CORS_ORIGINS must list at least one explicit origin")
    .transform((value) => value.split(",").map((origin) => origin.trim()).filter(Boolean))
    .refine((origins) => origins.length > 0 && !origins.includes("*"), {
      message: "CORS_ORIGINS must contain explicit origins and cannot include *"
    }),
  JWT_SECRET: z
    .string()
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "JWT_SECRET must be base64")
    .refine((value) => Buffer.from(value, "base64").length >= 32, {
      message: "JWT_SECRET must contain at least 32 random bytes"
    }),
  JWT_REFRESH_SECRET: z
    .string()
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "JWT_REFRESH_SECRET must be base64")
    .refine((value) => Buffer.from(value, "base64").length >= 32, {
      message: "JWT_REFRESH_SECRET must contain at least 32 random bytes"
    })
});

export const env = environmentSchema.parse({
  NODE_ENV: process.env.NODE_ENV,
  PORT: process.env.PORT,
  CORS_ORIGINS: process.env.CORS_ORIGINS,
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET
});
