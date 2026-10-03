-- RakshaSetu Gateway Least-Privilege Role Specification
-- Target Role: raksha_gateway (Runtime WebSocket Gateway role)
-- Security Posture:
--   - ZERO DELETE privileges across the entire database
--   - ZERO DDL privileges (cannot CREATE, ALTER, DROP, or TRUNCATE)
--   - ZERO access to unrelated administrative tables (verification_requests, refresh_tokens, audit_log)
--   - Column-level UPDATE privileges strictly on operational columns (messages.delivered_at, message_deliveries.delivered_at, sender_counters.last_counter)
--   - Read-only SELECT on directory tables (users, groups, group_members, signed_prekeys, one_time_prekeys)

-- Step 1: Ensure role exists (without embedded passwords)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'raksha_gateway') THEN
    CREATE ROLE raksha_gateway WITH LOGIN;
  END IF;
END
$$;

-- Step 2: Revoke default and existing permissions on public schema
REVOKE ALL ON SCHEMA public FROM raksha_gateway;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM raksha_gateway;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM raksha_gateway;

-- Step 3: Grant schema usage
GRANT USAGE ON SCHEMA public TO raksha_gateway;

-- Step 4: Read-only directory and authentication tables
GRANT SELECT (id, status, role) ON TABLE users TO raksha_gateway;
GRANT SELECT (id) ON TABLE groups TO raksha_gateway;
GRANT SELECT (group_id, user_id) ON TABLE group_members TO raksha_gateway;
GRANT SELECT (id, user_id, key_id, public_key, signature) ON TABLE signed_prekeys TO raksha_gateway;
GRANT SELECT (id, user_id, key_id, public_key) ON TABLE one_time_prekeys TO raksha_gateway;

-- Step 5: Operational messaging tables
-- A. messages: full SELECT, column-level INSERT, UPDATE strictly delivered_at, ZERO DELETE
GRANT SELECT ON TABLE messages TO raksha_gateway;
GRANT INSERT (id, client_msg_id, sender_id, group_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header) ON TABLE messages TO raksha_gateway;
GRANT UPDATE (delivered_at) ON TABLE messages TO raksha_gateway;
REVOKE DELETE ON TABLE messages FROM raksha_gateway;

-- B. message_deliveries: full SELECT, column-level INSERT, UPDATE strictly delivered_at, ZERO DELETE
GRANT SELECT ON TABLE message_deliveries TO raksha_gateway;
GRANT INSERT (message_id, recipient_id) ON TABLE message_deliveries TO raksha_gateway;
GRANT UPDATE (delivered_at) ON TABLE message_deliveries TO raksha_gateway;
REVOKE DELETE ON TABLE message_deliveries FROM raksha_gateway;

-- C. sender_counters: full SELECT, INSERT, UPDATE strictly last_counter, ZERO DELETE
GRANT SELECT ON TABLE sender_counters TO raksha_gateway;
GRANT INSERT (sender_id, last_counter) ON TABLE sender_counters TO raksha_gateway;
GRANT UPDATE (last_counter) ON TABLE sender_counters TO raksha_gateway;
REVOKE DELETE ON TABLE sender_counters FROM raksha_gateway;

-- Step 6: Sequences
GRANT USAGE, SELECT ON SEQUENCE messages_seq_seq TO raksha_gateway;

-- Step 7: Strictly deny unrelated administrative tables
REVOKE ALL ON TABLE verification_requests, refresh_tokens, audit_log FROM raksha_gateway;

-- Step 8: Prevent schema mutations (DDL)
REVOKE CREATE ON SCHEMA public FROM raksha_gateway;
