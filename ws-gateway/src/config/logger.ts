import pino from "pino";
import { env } from "./env.js";

export const logger = pino({
  level: env?.LOG_LEVEL || process.env.LOG_LEVEL || "info",
  redact: {
    paths: [
      "token",
      "*.token",
      "payload.token",
      "*.ciphertext",
      "payload.ciphertext",
      "*.ratchetHeader",
      "payload.ratchetHeader",
      "password",
      "*.password",
      "secret",
      "*.secret",
      "authorization",
      "headers.authorization"
    ],
    censor: "[REDACTED]"
  }
});
