-- Step 1: Create Audit Event Type Enum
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

-- Step 2: Create Append-Only Audit Log Table
-- Range-partitioned by timestamp for high-performance retention and archival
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

-- Step 3: Example initial monthly partitions
-- NOTE: In production, partitions are pre-created ahead of time (e.g., via scheduled cron or pg_partman)
-- Example DDL pattern for each month:
-- CREATE TABLE "gateway_audit_logs_y<YYYY>m<MM>" PARTITION OF "gateway_audit_logs"
--   FOR VALUES FROM ('<YYYY>-<MM>-01 00:00:00+00') TO ('<NEXT_MONTH>-01 00:00:00+00');

CREATE TABLE "gateway_audit_logs_y2026m10" PARTITION OF "gateway_audit_logs"
    FOR VALUES FROM ('2026-10-01 00:00:00+00') TO ('2026-11-01 00:00:00+00');

CREATE TABLE "gateway_audit_logs_y2026m11" PARTITION OF "gateway_audit_logs"
    FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');

-- Step 4: Indexes for efficient querying by operator/compliance dashboards
CREATE INDEX "gateway_audit_logs_actor_idx" ON "gateway_audit_logs" ("actor_id", "timestamp" DESC);
CREATE INDEX "gateway_audit_logs_event_idx" ON "gateway_audit_logs" ("event_type", "timestamp" DESC);
CREATE INDEX "gateway_audit_logs_target_idx" ON "gateway_audit_logs" ("target_id", "timestamp" DESC);

-- Step 5: Append-Only Triggers for DML protection
-- A. Block UPDATE and DELETE on rows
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

-- B. Block TRUNCATE on table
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

-- Step 6: Security Boundary & Role Permissions
-- App-level runtime roles (e.g., raksha_gateway) must only be granted INSERT and SELECT:
--   GRANT INSERT, SELECT ON TABLE gateway_audit_logs TO raksha_gateway;
--   GRANT INSERT, SELECT ON ALL TABLES IN SCHEMA public TO raksha_gateway; -- (or per-partition)
--   REVOKE UPDATE, DELETE, TRUNCATE ON TABLE gateway_audit_logs FROM raksha_gateway;
--
-- IMPORTANT SECURITY NOTE ON IMMUTABILITY BOUNDARIES:
-- Database triggers and REVOKE grants defend against operational application roles and standard DML errors.
-- However, triggers DO NOT prevent PostgreSQL superusers or the table owner from altering, disabling triggers
-- (ALTER TABLE ... DISABLE TRIGGER ALL), or dropping the table. For true legal/regulatory tamper-proofing,
-- detached historical partitions must be archived to external Write-Once-Read-Many (WORM) storage.
