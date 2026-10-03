# Database Architecture & Migration Management

## Overview
This directory contains database schemas, entity relationship models, migration proposals, and database operation tools for the **RakshaSetu** communication gateway.

## Ownership & Workflow Rules
- **Sole Migration Runner**: Shantanu's Prisma setup in `backend/prisma` is the single source of truth for repository migrations and database state.
- **Additive Proposals**: To prevent migration conflicts and drift, WebSocket gateway and messaging schema additions are authored as additive patches in `db/proposals/`.
- **Review & Merge Cycle**:
  1. Additive Prisma schema models and fields are defined in `db/proposals/gateway-additive.prisma.patch`.
  2. SQL migrations with hand-crafted PostgreSQL constraints (`CHECK`, partial indexes) are drafted in `db/proposals/<timestamp>_<name>/migration.sql`.
  3. Every proposal is pre-verified against an isolated scratch database container for zero drift (`prisma migrate diff` reports empty migration).
  4. Shantanu reviews and applies the patch to `backend/prisma/` via standard Prisma commands.
  5. Only one schema migration is applied per integration cycle.

## Prisma Tooling Safety: `migrate` vs `db push`
- **Allowed Command**: Only `prisma migrate` (`prisma migrate dev`, `prisma migrate deploy`) is allowed.
- **Strictly Prohibited on Shared/Dev DBs**: NEVER run `prisma db push` or `prisma migrate reset`.
  - `prisma db push` bypasses migration history and may attempt to drop database-native constraints or indexes not expressible in `schema.prisma`.
  - `prisma migrate reset` deletes all existing tables and dev seed data.
- **Constraint & Partial Index Preservation**:
  - Verification on scratch DB confirms `prisma migrate diff` ignores hand-crafted `CHECK` constraints (`messages_target_check`) and partial indexes (`messages_undelivered_idx`, `message_deliveries_undelivered_idx`), reporting zero drift (`-- This is an empty migration.`).

## Directory Structure
- `proposals/`: Additive schema patches and validated SQL migrations for review.
- `schema.md`: Full catalog of tables, column names, `@map` usage, data types, client vs server defaults, and UTC time handling.
- `erd.mmd`: Complete Mermaid entity relationship diagram.

## Rollback & Idempotency Strategy
- **Additive Safety**: All new columns on existing tables (`messages`) are either nullable (`sender_counter`, `device_id`) or backfilled and constrained (`client_msg_id`).
- **Idempotency**: All new tables, constraints, and indexes can be dropped or rolled back without modifying or corrupting legacy backend tables (`users`, `groups`, `verification_requests`, `refresh_tokens`, `audit_log`).
- **Rollback SQL**:
  ```sql
  DROP INDEX IF EXISTS "message_deliveries_undelivered_idx";
  DROP INDEX IF EXISTS "messages_undelivered_idx";
  ALTER TABLE "messages" DROP CONSTRAINT IF EXISTS "messages_target_check";
  DROP TABLE IF EXISTS "one_time_prekeys";
  DROP TABLE IF EXISTS "signed_prekeys";
  DROP TABLE IF EXISTS "sender_counters";
  DROP TABLE IF EXISTS "message_deliveries";
  ALTER TABLE "messages"
    DROP COLUMN IF EXISTS "seq",
    DROP COLUMN IF EXISTS "sender_counter",
    DROP COLUMN IF EXISTS "msg_type",
    DROP COLUMN IF EXISTS "device_id",
    DROP COLUMN IF EXISTS "client_msg_id";
  ```
