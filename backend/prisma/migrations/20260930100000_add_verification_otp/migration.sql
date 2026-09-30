-- Store only a bcrypt hash and expiry for the one-time verification code.
ALTER TABLE "verification_requests"
    ADD COLUMN "otp_hash" TEXT,
    ADD COLUMN "otp_expires_at" TIMESTAMP(3);
