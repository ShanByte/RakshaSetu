# Database Architecture & Hardening Guide

## Overview
This directory contains database schemas, migration proposals, performance benchmarks, and operations tooling for the **RakshaSetu** real-time communication platform.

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
  - Verification confirms `prisma migrate diff` ignores hand-crafted `CHECK` constraints (`messages_target_check`) and partial indexes (`messages_undelivered_idx`, `message_deliveries_undelivered_idx`), reporting zero drift (`-- This is an empty migration.`).

## Directory Structure
- `proposals/`: Additive schema patches and validated SQL migrations for review.
- `schema.md`: Full catalog of tables, column names, `@map` usage, data types, client vs server defaults, and UTC time handling.
- `erd.mmd`: Complete Mermaid entity relationship diagram.
- `scripts/`: Localhost-only backup (`backup.sh`) and restore (`restore.sh`) operational utilities.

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

---

## Stage 5 Database Hardening & Security

### 1. Query Plan Analysis & Index Validation
Representative scratch database benchmarking (10,000 users, 1,000 groups, 100,000 group memberships, and 200,000 messages) evaluated the two candidate indexes:

#### Candidate Index 1: `messages(client_msg_id)`
- **SQL**: `CREATE INDEX CONCURRENTLY IF NOT EXISTS "messages_client_msg_id_idx" ON "messages" ("client_msg_id");`
- **Query**: Lookups by `client_msg_id` in delivery receipt acknowledgment (`markMessageDelivered`):
  `SELECT id, delivered_at FROM messages WHERE client_msg_id = $1;`
- **Measurements**:
  - **Before (No Index)**: `Parallel Seq Scan on messages` (2 workers), cost `0.00..4846.67`, rows removed by filter = 200,000, **Execution Time: 6.276 ms**, Buffers: `shared hit=3805`.
  - **After (With Index)**: `Index Scan using messages_client_msg_id_idx`, cost `0.42..8.44`, **Execution Time: 0.048 ms**, Buffers: `shared hit=1 read=3`.
  - **Improvement**: **130x speedup**, buffer reads reduced by **99.9%** (3,805 blocks down to 4 blocks).

#### Candidate Index 2: `group_members(user_id)`
- **SQL**: `CREATE INDEX CONCURRENTLY IF NOT EXISTS "group_members_user_id_idx" ON "group_members" ("user_id");`
- **Query**: Membership and presence lookups filtered on recipient/user (`user_id = $1`):
  `SELECT group_id FROM group_members WHERE user_id = $1;`
- **Measurements**:
  - **Before (Composite PK only `(group_id, user_id)`)**: Full `Seq Scan on group_members`, cost `0.00..2067.00`, rows removed by filter = 99,990, **Execution Time: 2.655 ms**, Buffers: `shared hit=817`.
  - **After (With Index)**: `Bitmap Index Scan on group_members_user_id_idx` + `Bitmap Heap Scan`, cost `4.37..41.18`, **Execution Time: 0.072 ms**, Buffers: `shared hit=10 read=2`.
  - **Improvement**: **36x speedup**, buffer reads reduced by **98.5%** (817 blocks down to 12 blocks).

---

### 2. Strict Least-Privilege Gateway Role (`raksha_gateway`)
The application gateway connects using a dedicated least-privilege role:
- **ZERO DELETE Privileges**: The role has zero `DELETE` privileges across the entire database.
- **Restricted Column-Level UPDATE**: `UPDATE` is permitted strictly on operational state columns:
  - `messages(delivered_at)`
  - `message_deliveries(delivered_at)`
  - `sender_counters(last_counter)`
  - All other columns (`ciphertext`, `ratchet_header`, `client_msg_id`, `sender_id`, `seq`) are strictly protected against UPDATE.
- **Operational INSERT**: Permitted on `messages`, `message_deliveries`, `sender_counters`.
- **Read-Only SELECT**: Permitted on `users`, `groups`, `group_members`, `signed_prekeys`, `one_time_prekeys`.
- **Zero Access to Unrelated Tables**: No permissions granted on `verification_requests`, `refresh_tokens`, or `audit_log`.
- **Zero DDL Permissions**: Schema mutations (`CREATE`, `ALTER`, `DROP`, `TRUNCATE`) are completely denied.
- **Test Fixture Separation**: In test suites, test setup/cleanup queries (`DELETE FROM`, `INSERT INTO users/groups`) are executed exclusively by the database owner role (`fixturePool`), while the gateway server instance operates under `raksha_gateway` (`gatewayPool`).

---

### 3. Append-Only Audit Log Proposal
- Documented in `db/proposals/audit-log-proposal.md` and `db/proposals/20261004000000_audit_log_additive/migration.sql`.
- Records operational gateway events (`AUTH_SUCCESS`, `MESSAGE_SENT`, `MESSAGE_DELIVERED`, `RATE_LIMIT_EXCEEDED`, etc.) using monthly range partitioning.
- Includes `prevent_audit_log_mutation()` (blocking UPDATE/DELETE) and `prevent_audit_log_truncate()` (blocking TRUNCATE).
- Clearly documents monthly partition management and notes that PostgreSQL triggers do not prevent superuser/owner bypass (true legal non-repudiation requires exporting detached partitions to WORM object storage).
- Strictly excludes message plaintext, raw ciphertext, and credentials.

---

### 4. Hardened Backup & Restore Scripts
Located in `db/scripts/`:
- `db/scripts/backup.sh`: Generates custom-format PostgreSQL dumps (`pg_dump -Fc`). Strictly refuses non-local targets (`127.0.0.1` or `localhost` only).
- `db/scripts/restore.sh`: Restores archives into isolated scratch databases.
  - Enforces dual safety guardrails: refuses non-local hosts and **strictly refuses any target database whose name does not contain `scratch` or `test`**.
  - Strict error handling: removes `|| true`, captures pg_restore exit code, exits with nonzero code on any restore error, and never prints success on failure.

---

### 5. Repository-Wide No-Plaintext Verification
- Automated scan script in `ws-gateway/scripts/check-no-plaintext.ts` (runnable via `npm run check:plaintext`).
- Scans entire repository (`ws-gateway`, `backend`, `dashboard`, `docs`, `db`, and root files) for unencrypted message content or credential leaks.
- Strictly ignores and never opens `.env*` files, dependency trees (`node_modules`), or build outputs (`dist`, `.next`).
- Redacts matched pattern values (`[MATCH REDACTED]`) so secrets are never exposed in logs.
- Documented in detail in `docs/ws-gateway/metadata.md`.
