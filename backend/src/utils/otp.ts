import { randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { env } from "../config/env.js";

const BCRYPT_COST_FACTOR = 12;

export function createOtp(): string {
  return randomInt(100_000, 1_000_000).toString();
}

export async function hashOtp(otp: string): Promise<string> {
  return bcrypt.hash(otp, BCRYPT_COST_FACTOR);
}

export async function sendOtp(phone: string, code: string): Promise<void> {
  if (env.NODE_ENV !== "production") {
    console.info(
      `[DEV MODE — replace with real MSG91 SMS send before production] OTP for phone ${phone}: ${code}`
    );
  }
}
