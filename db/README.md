# Database Architecture & Hardening Guide

## Overview
This directory contains database schemas, migration proposals, performance benchmarks, and operations tooling for the **RakshaSetu** real-time communication platform.

## Ownership & Workflow Rules
- **Sole Migration Runner**: Shantanu's Prisma setup in `backend/prisma` is the single source of truth for repository migrations and database state.
- **Additive Proposals**: To prevent migration conflicts and drift, WebSocket gateway and messaging schema additions are authored as additive patches in `db/proposals/`.
- **Review & Merge Cycle**:
  1. Additive Prisma schema models and fields are defined in `backend/prisma/schema.prisma` (applied via `20261003000000_gateway_additive`).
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
Reproducible scratch database benchmarking (10,000 users, 1,000 groups, 100,000 group memberships, and 200,000 messages) was executed using [`db/scripts/benchmark-explain.sh`](scripts/benchmark-explain.sh). Full unedited PostgreSQL plan outputs are documented in [`db/benchmarks/query-plans.md`](benchmarks/query-plans.md).

#### Candidate Index 1: `messages(client_msg_id)`
- **SQL**: `CREATE INDEX CONCURRENTLY IF NOT EXISTS "messages_client_msg_id_idx" ON "messages" ("client_msg_id");`
- **Query**: Lookups by `client_msg_id` in delivery receipt acknowledgment (`markMessageDelivered`):
  `SELECT id, delivered_at FROM messages WHERE client_msg_id = $1;`
- **Measurements**:
  - **Before (No Index)**: `Parallel Seq Scan on messages` (2 workers), cost `0.00..5486.67`, rows removed by filter = 66,666/worker, **Execution Time: 6.503 ms**, Buffers: `shared hit=4445`.
  - **After (With Index)**: `Index Scan using messages_client_msg_id_idx`, cost `0.42..8.44`, **Execution Time: 0.038 ms**, Buffers: `shared hit=1 read=3`.
  - **Improvement**: **> 170x speedup**, buffer reads reduced by **99.9%** (4,445 blocks down to 4 blocks).

#### Candidate Index 2: `group_members(user_id)`
- **SQL**: `CREATE INDEX CONCURRENTLY IF NOT EXISTS "group_members_user_id_idx" ON "group_members" ("user_id");`
- **Query**: Membership and presence lookups filtered on recipient/user (`user_id = $1`):
  `SELECT group_id FROM group_members WHERE user_id = $1;`
- **Measurements**:
  - **Before (Composite PK only `(group_id, user_id)`)**: Full `Seq Scan on group_members`, cost `0.00..1986.00`, rows removed by filter = 99,990, **Execution Time: 2.587 ms**, Buffers: `shared hit=736`.
  - **After (With Index)**: `Bitmap Index Scan on group_members_user_id_idx` + `Bitmap Heap Scan`, cost `4.37..41.00`, **Execution Time: 0.043 ms**, Buffers: `shared hit=8 read=2`.
  - **Improvement**: **> 60x speedup**, buffer reads reduced by **98.6%** (736 blocks down to 10 blocks).

#### Hot Path Execution Plans & Index Adequacy Analysis
1. **Membership Verification (`group_members WHERE group_id = $1`)**:
   - Plan: `Index Only Scan using group_members_pkey on group_members` (`Heap Fetches: 0`, Buffers: `shared hit=5`, 100 rows).
   - Execution Time: **0.041 ms**.
   - Assessment: Existing composite primary key `(group_id, user_id)` is **fully adequate**; group-leading lookups execute in sub-millisecond index-only time.
2. **Undelivered Backlog Drain & Sweep (`message_deliveries WHERE recipient_id = $1 AND delivered_at IS NULL ...`)**:
   - Plan: `Index Only Scan using message_deliveries_undelivered_idx` joined with `Index Scan using messages_pkey` (25 undelivered rows returned, inner lookup executed for each match).
   - Execution Time: **0.108 ms** (Buffers: `shared hit=106`).
   - Assessment: Existing partial index `message_deliveries_undelivered_idx` is **fully adequate**; eliminates scans over delivered historical messages and executes index-only filtering before fetching message details.
3. **Message Send & Delivery Fan-out (`executeSendMessageTransaction`)**:
   - Plan (verified inside rolled-back transaction):
     - `messages` ON CONFLICT: Arbiter `messages_sender_id_client_msg_id_key`, Execution Time: **0.588 ms** (Buffers: `shared hit=62 read=1`).
     - `sender_counters` monotonic update: Arbiter `sender_counters_pkey`, assigns higher counter value via `WHERE sender_counters.last_counter < EXCLUDED.last_counter`, Execution Time: **0.051 ms** (Buffers: `shared hit=19`).
     - `message_deliveries` batch insert: Execution Time: **0.169 ms** (Buffers: `shared hit=42`).
   - Total Transaction DML Time: **0.808 ms** (< 1.0 ms).
   - Assessment: Existing unique constraints and primary keys provide fast point lookups; no additional write indexes required.

#### Benchmark Limits & Scope
- **Dataset Scale**: 10,000 users, 1,000 groups, 100,000 group memberships, and 200,000 messages represent medium-load batch staging; production latency will vary based on disk IOPS and buffer pool sizes.
- **Execution Environment**: Measurements captured on local containerized PostgreSQL 16 over loopback (`127.0.0.1`). Full reproducer script is provided at [`db/scripts/benchmark-explain.sh`](scripts/benchmark-explain.sh) with preflight index collision protection.
- **Container Isolation**: When reproducing, always launch PostgreSQL in an ephemeral container using a unique container identifier (e.g., `raksha-bench-$(date +%s)`) on an unused loopback port to prevent name collisions, and remove it immediately after testing.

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
