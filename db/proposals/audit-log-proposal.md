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
- **Operational Retention**: Active partitions remain attached in PostgreSQL for hot querying (e.g. 90 days).
- **Cold Storage Detachment**: Historical partitions can be detached without table locks:
  ```sql
  ALTER TABLE "gateway_audit_logs" DETACH PARTITION "gateway_audit_logs_y2026m07";
  ```
  The detached table is dumped and archived to object storage, then safely dropped from the live database.

---

## 4. Security & Privacy Guarantees

> [!IMPORTANT]
> **Strict Plaintext and Secret Exclusion**:
> 1. **Zero Message Plaintext**: The gateway possesses no decryption keys and cannot view message plaintext. The audit log metadata strictly logs opaque identifiers (`messageId`, `clientMsgId`), byte lengths, and timestamps.
> 2. **Zero Payload Content**: Raw ciphertext bytes (`ciphertext`) and cryptographic ratcheting headers (`ratchet_header`) are **never** duplicated into audit logs.
> 3. **Zero Secrets or Credentials**: JWT tokens, passwords, private keys, and prekey secrets are strictly excluded from all `metadata` fields and sanitized by Pino log filters.
> 4. **IP Privacy**: `client_ip` uses PostgreSQL `INET` type and can be masked if strict anonymization mode is enabled.

---

## 5. Integrity Enforcement & Real-World Boundaries

### 5.1 Application Role Grant Restrictions
The gateway runtime role (`raksha_gateway`) is granted strictly append-only permissions:
```sql
GRANT INSERT, SELECT ON TABLE "gateway_audit_logs" TO raksha_gateway;
-- Repeat for child partitions or via schema default privileges:
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT INSERT, SELECT ON TABLES TO raksha_gateway;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "gateway_audit_logs" FROM raksha_gateway;
```
Attempts by `raksha_gateway` to execute `UPDATE`, `DELETE`, or `TRUNCATE` are blocked by PostgreSQL authorization:
`ERROR: permission denied for table gateway_audit_logs`.

### 5.2 Triggers Blocking DML & Truncation
As defense-in-depth against accidental DML from higher-privileged accounts, trigger functions reject updates, deletions, and truncation:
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
> - PostgreSQL superusers and the schema owner possess intrinsic authority to disable triggers (`ALTER TABLE ... DISABLE TRIGGER ALL;`), drop triggers, drop tables, or directly rewrite data files.
> - Therefore, PostgreSQL triggers alone **do not** make an audit log cryptographically tamper-proof against compromised database administrator credentials.
> - **Compliance / Legal Immutability**: For non-repudiation and regulatory compliance (e.g. SOC2, HIPAA), detached partitions must be exported to external **Write-Once-Read-Many (WORM)** storage (such as AWS S3 Object Lock in Compliance mode or Google Cloud Storage Bucket Lock) or appended to a verifiable external transparency log.
