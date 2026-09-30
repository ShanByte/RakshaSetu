import { randomInt } from "node:crypto";
import bcrypt from "bcryptjs";

const BCRYPT_COST_FACTOR = 12;

export function createOtp(): string {
  return randomInt(100_000, 1_000_000).toString();
}

export async function hashOtp(otp: string): Promise<string> {
  return bcrypt.hash(otp, BCRYPT_COST_FACTOR);
}
