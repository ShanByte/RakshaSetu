-- Step 1: Add new columns to messages.
-- client_msg_id is added with temporary DEFAULT gen_random_uuid() to backfill existing rows
ALTER TABLE "messages" ADD COLUMN "client_msg_id" UUID DEFAULT gen_random_uuid(),
ADD COLUMN "device_id" TEXT,
ADD COLUMN "msg_type" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN "sender_counter" BIGINT,
ADD COLUMN "seq" BIGSERIAL NOT NULL;

-- Step 2: Backfill any existing rows (in case null) and enforce NOT NULL, then DROP DEFAULT
UPDATE "messages" SET "client_msg_id" = gen_random_uuid() WHERE "client_msg_id" IS NULL;
ALTER TABLE "messages" ALTER COLUMN "client_msg_id" SET NOT NULL;
ALTER TABLE "messages" ALTER COLUMN "client_msg_id" DROP DEFAULT;

-- Step 3: Create delivery, counter, and prekey tables
CREATE TABLE "message_deliveries" (
    "message_id" TEXT NOT NULL,
    "recipient_id" TEXT NOT NULL,
    "delivered_at" TIMESTAMP(3),

    CONSTRAINT "message_deliveries_pkey" PRIMARY KEY ("message_id","recipient_id")
);

CREATE TABLE "sender_counters" (
    "sender_id" TEXT NOT NULL,
    "last_counter" BIGINT NOT NULL,

    CONSTRAINT "sender_counters_pkey" PRIMARY KEY ("sender_id")
);

CREATE TABLE "signed_prekeys" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "key_id" INTEGER NOT NULL,
    "public_key" BYTEA NOT NULL,
    "signature" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signed_prekeys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "one_time_prekeys" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "key_id" INTEGER NOT NULL,
    "public_key" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "one_time_prekeys_pkey" PRIMARY KEY ("id")
);

-- Step 4: Create indexes and unique constraints
CREATE UNIQUE INDEX "signed_prekeys_user_id_key_id_key" ON "signed_prekeys"("user_id", "key_id");
CREATE UNIQUE INDEX "one_time_prekeys_user_id_key_id_key" ON "one_time_prekeys"("user_id", "key_id");
CREATE UNIQUE INDEX "messages_seq_key" ON "messages"("seq");
CREATE INDEX "messages_seq_idx" ON "messages"("seq");
CREATE UNIQUE INDEX "messages_sender_id_client_msg_id_key" ON "messages"("sender_id", "client_msg_id");

-- Step 5: Foreign keys
ALTER TABLE "message_deliveries" ADD CONSTRAINT "message_deliveries_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_deliveries" ADD CONSTRAINT "message_deliveries_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sender_counters" ADD CONSTRAINT "sender_counters_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "signed_prekeys" ADD CONSTRAINT "signed_prekeys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "one_time_prekeys" ADD CONSTRAINT "one_time_prekeys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Step 6: Hand-edited constraints and partial indexes
-- Add target CHECK as NOT VALID, then VALIDATE
ALTER TABLE "messages" ADD CONSTRAINT "messages_target_check"
    CHECK (("group_id" IS NOT NULL AND "recipient_id" IS NULL) OR ("group_id" IS NULL AND "recipient_id" IS NOT NULL))
    NOT VALID;
ALTER TABLE "messages" VALIDATE CONSTRAINT "messages_target_check";

-- Partial index for fast undelivered 1:1 lookup
CREATE INDEX "messages_undelivered_idx" ON "messages" ("recipient_id", "seq")
    WHERE "delivered_at" IS NULL AND "recipient_id" IS NOT NULL;

-- Partial index for fast undelivered fanout lookup
CREATE INDEX "message_deliveries_undelivered_idx" ON "message_deliveries" ("recipient_id", "message_id")
    WHERE "delivered_at" IS NULL;
