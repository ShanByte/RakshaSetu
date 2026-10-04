# Append-Only Audit Log Schema Proposal

> **Status**: PROPOSAL FOR REVIEW (Authored for Shantanu)
> **Target Scope**: `db/proposals/`
> **Notice**: As per repository guardrails, this schema addition is **not** applied to `backend/prisma` and remains a staged proposal for review and integration.

---

## 1. Overview & Purpose
The WebSocket Gateway handles high-throughput real-time session connections, message ingestions, and fanout deliveries. To satisfy regulatory compliance, security forensics, and operational observability without compromising end-to-end encryption (E2EE), this proposal introduces an **append-only audit log** specifically tailored for communication gateway events.

---

## 2. Event Catalog
The `GatewayAuditEventType` enum defines distinct security- and routing-relevant events:

| Event Type | Trigger Point | Actor ID | Target ID | Metadata Details |
| :--- | :--- | :--- | :--- | :--- |
| `AUTH_SUCCESS` | Successful JWT verification & user APPROVED check | `userId` | `connId` | `{ role, ip, userAgent }` |
| `AUTH_FAILURE` | Invalid signature, issuer mismatch, or suspended account | `claimUserId` (if parsed) | `connId` | `{ reason, code, ip }` |
| `SESSION_CONNECTED` | WebSocket connection established and registered | `userId` | `connId` | `{ instanceId, localSocketCount }` |
| `SESSION_DISCONNECTED` | Socket terminated cleanly or due to timeout | `userId` | `connId` | `{ code, reason, durationMs }` |
| `SESSION_SUPERSEDED` | Cross-instance or local kick (4001) due to new login | `userId` | `oldConnId` | `{ newConnId, supersededAt }` |
| `MESSAGE_SENT` | Message received from client and persisted in DB | `senderId` | `recipientId` / `groupId` | `{ clientMsgId, seq, msgType, byteLength }` |
| `MESSAGE_DELIVERED` | Delivery receipt marked by recipient | `recipientId` | `messageId` | `{ clientMsgId, deliveredAt, latencyMs }` |
| `RATE_LIMIT_EXCEEDED` | Token bucket exceeded (frame dropped or 4005 close) | `userId` | `connId` | `{ violationCount, windowSeconds }` |
| `SLOW_CONSUMER_DISCONNECT`| Socket bufferedAmount exceeded high-water threshold | `userId` | `connId` | `{ bufferedBytes, threshold }` |
| `PRESENCE_CHANGED` | User online/offline transition broadcast | `userId` | `null` | `{ online: boolean, instanceId }` |
| `ACCOUNT_REVOKED_DISCONNECT` | Live periodic status check found user non-APPROVED | `userId` | `connId` | `{ previousStatus, currentStatus }` |

---

## 3. Schema Specification

### 3.1 Table Definition
```sql
CREATE TYPE "GatewayAuditEventType" AS ENUM (
    'AUTH_SUCCESS',
    'AUTH_FAILURE',
    'SESSION_CONNECTED',
    'SESSION_DISCONNECTED',
    'SESSION_SUPERSEDED',
    'MESSAGE_SENT',
    'MESSAGE_DELIVERED',
    'RATE_LIMIT_EXCEEDED',
    'SLOW_CONSUMER_DISCONNECT',
    'PRESENCE_CHANGED',
    'ACCOUNT_REVOKED_DISCONNECT'
);

CREATE TABLE "gateway_audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "timestamp" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event_type" "GatewayAuditEventType" NOT NULL,
    "actor_id" TEXT,
    "target_id" TEXT,
    "client_ip" INET,
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,

    CONSTRAINT "gateway_audit_logs_pkey" PRIMARY KEY ("timestamp", "id")
) PARTITION BY RANGE ("timestamp");
```

### 3.2 Partition Lifecycle & Monthly Partition Management
- **Range Partitioning**: The root table is partitioned by month on `"timestamp"`.
- **Pre-Creation Strategy**: Partitions must be provisioned ahead of time (e.g. monthly cron job or `pg_partman` extension). For example:
  ```sql
  CREATE TABLE "gateway_audit_logs_y2026m10" PARTITION OF "gateway_audit_logs"
      FOR VALUES FROM ('2026-10-01 00:00:00+00') TO ('2026-11-01 00:00:00+00');

  CREATE TABLE "gateway_audit_logs_y2026m11" PARTITION OF "gateway_audit_logs"
      FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');
  ```
- **Partition Missing Failure Mode**:
  If an event is logged with a timestamp that lacks an existing child partition, PostgreSQL aborts the write with a fatal error:
  `ERROR: no partition of relation "gateway_audit_logs" found for row`
  If audit logging is executed synchronously in application request pipelines, this error fails client operations.
- **Fallback Default Partition**:
  To protect against unhandled partition creation failures or clock skew, a `DEFAULT` partition can be attached as an operational catch-all:
  ```sql
  CREATE TABLE "gateway_audit_logs_default" PARTITION OF "gateway_audit_logs" DEFAULT;
  ```
  *Operational trade-off*: If any rows land in the default partition, PostgreSQL will forbid attaching a new range partition that covers those rows until the default partition is detached, cleared, or re-partitioned. Therefore, automated pre-provisioning remains mandatory, and any row in the default partition must raise an operational alert.
- **Operational Gaps & Requirements**:
  Automated partition maintenance (cron or `pg_partman`) is **not yet provisioned** in `backend/` or `docker-compose.yml`. Shantanu's team must establish an automated provisioning and monitoring mechanism before deploying this table to production.
- **Operational Retention**: Active partitions remain attached in PostgreSQL for hot querying (e.g. 90 days).
- **Cold Storage Detachment**: Historical partitions can be detached concurrently without exclusive table locks:
  ```sql
  ALTER TABLE "gateway_audit_logs" DETACH PARTITION "gateway_audit_logs_y2026m07" CONCURRENTLY;
  ```
  The detached table is dumped and archived to immutable object storage, then dropped from the active database.

---

## 4. Security & Privacy Guarantees

> [!IMPORTANT]
> **Strict Plaintext and Secret Exclusion**:
> 1. **Zero Message Plaintext**: The gateway possesses no decryption keys and cannot view message plaintext. The audit log metadata strictly logs opaque identifiers (`messageId`, `clientMsgId`), byte lengths, and timestamps.
> 2. **Zero Payload Content**: Raw ciphertext bytes (`ciphertext`) and cryptographic ratcheting headers (`ratchet_header`) are **never** duplicated into audit logs.
> 3. **Zero Secrets or Credentials**: JWT tokens, passwords, private keys, and prekey secrets are strictly excluded from all `metadata` fields and sanitized by Pino log filters.
> 4. **IP Privacy**: `client_ip` uses PostgreSQL `INET` type. Where GDPR or local privacy rules mandate IP minimization, the subnet can be truncated (e.g. `/24` for IPv4, `/48` for IPv6) before ingestion.

### 4.1 Metadata Key Allowlist
To prevent developers from unintentionally recording sensitive payload data, all `metadata` JSONB entries must strictly conform to an authorized key allowlist:

| Event Type | Authorized Metadata Keys | Disallowed / Sanitized Keys |
| :--- | :--- | :--- |
| `AUTH_SUCCESS` | `role`, `ip`, `userAgent` | Tokens, credentials, headers |
| `AUTH_FAILURE` | `reason`, `code`, `ip` | Secret bytes, input tokens |
| `SESSION_CONNECTED` | `instanceId`, `localSocketCount` | Authorization payloads |
| `SESSION_DISCONNECTED` | `code`, `reason`, `durationMs` | Unsanitized socket errors |
| `SESSION_SUPERSEDED` | `newConnId`, `supersededAt` | Session tokens |
| `MESSAGE_SENT` | `clientMsgId`, `seq`, `msgType`, `byteLength` | Ciphertext, ratchet headers, plaintext |
| `MESSAGE_DELIVERED` | `clientMsgId`, `deliveredAt`, `latencyMs` | Message contents |
| `RATE_LIMIT_EXCEEDED` | `violationCount`, `windowSeconds` | Frame payload bytes |
| `SLOW_CONSUMER_DISCONNECT` | `bufferedBytes`, `threshold` | Message payloads |
| `PRESENCE_CHANGED` | `online`, `instanceId` | Personal user metadata |
| `ACCOUNT_REVOKED_DISCONNECT` | `previousStatus`, `currentStatus` | Administrative secrets |

### 4.2 Data Retention & Purge Schedule
- **Hot Tier (0–90 days)**: Attached live partitions in PostgreSQL for operational investigations and dashboards.
- **Warm Detach (91–180 days)**: Detached partitions archived as compressed parquet/SQL dumps.
- **Cold WORM Tier (181 days–7 years)**: Exported to Write-Once-Read-Many (WORM) storage for compliance; detached partitions dropped from PostgreSQL.

---

## 5. Integrity Enforcement & Real-World Boundaries

### 5.1 Application Role Grant Restrictions
The gateway runtime role (`raksha_gateway`) must only receive strictly scoped, table-specific permissions:
```sql
-- Explicitly grant only on the audit log root table and specific child partitions:
GRANT INSERT, SELECT ON TABLE "gateway_audit_logs" TO raksha_gateway;
GRANT INSERT, SELECT ON TABLE "gateway_audit_logs_y2026m10" TO raksha_gateway;
GRANT INSERT, SELECT ON TABLE "gateway_audit_logs_y2026m11" TO raksha_gateway;
GRANT INSERT, SELECT ON TABLE "gateway_audit_logs_default" TO raksha_gateway;

-- Strictly deny mutation operations:
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "gateway_audit_logs" FROM raksha_gateway;
```

> [!CAUTION]
> **Least-Privilege Role Boundary Enforcement**:
> **Never** execute `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ... TO raksha_gateway` or `GRANT ... ON ALL TABLES IN SCHEMA public`. Doing so would violate the least-privilege role boundaries established in `db/roles.sql` and expose unrelated administrative tables (`verification_requests`, `refresh_tokens`, `audit_log`, `users`) to the gateway role. All grants must be explicitly targeted to audit tables only.

Attempts by `raksha_gateway` to execute `UPDATE`, `DELETE`, or `TRUNCATE` are blocked by PostgreSQL authorization:
`ERROR: permission denied for table gateway_audit_logs`.

### 5.2 Triggers Blocking DML & Truncation
As defense-in-depth against accidental DML from higher-privileged application accounts, trigger functions reject updates, deletions, and truncation:
```sql
-- Block UPDATE and DELETE on rows
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit log records are strictly immutable and append-only. UPDATE and DELETE operations are forbidden.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_prevent_audit_update_delete"
    BEFORE UPDATE OR DELETE ON "gateway_audit_logs"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_audit_log_mutation();

-- Block TRUNCATE on table
CREATE OR REPLACE FUNCTION prevent_audit_log_truncate()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit log table cannot be truncated.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_prevent_audit_truncate"
    BEFORE TRUNCATE ON "gateway_audit_logs"
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_audit_log_truncate();
```

### 5.3 Immutability Boundaries & Realistic Threat Model
> [!WARNING]
> **PostgreSQL Triggers Do Not Prevent Superuser or Owner Bypass**:
> - PostgreSQL database superusers, cloud administrator accounts (e.g. AWS RDS `postgres`), and the schema owner possess intrinsic authority to disable triggers (`ALTER TABLE ... DISABLE TRIGGER ALL;`), drop triggers, drop tables, or directly rewrite underlying storage files.
> - Therefore, PostgreSQL triggers alone **do not** make an audit log cryptographically tamper-proof against compromised database administrator credentials or internal threats.
> - **Operational Boundary**: Triggers act strictly as an operational safeguard against application bugs and routine operator error.
> - **Compliance / Legal Immutability**: For non-repudiation and regulatory compliance (e.g. SOC2, HIPAA, evidentiary audit trails), detached partitions must be exported to external **Write-Once-Read-Many (WORM)** storage (such as AWS S3 Object Lock in Compliance mode or Google Cloud Storage Bucket Lock with retention policies) or appended to an external verifiable transparency log.
