#!/usr/bin/env bash
set -euo pipefail

# RakshaSetu Stage 5 Database Benchmark & Query Plan Reproducer
# Safety Guardrails: Localhost (127.0.0.1) only, and target database MUST be a test or scratch database.

HOST="${PGHOST:-127.0.0.1}"
PORT="${PGPORT:-5432}"
USER="${PGUSER:-postgres}"
DB="${1:-}"

if [[ -z "$DB" ]]; then
  echo "Usage: $0 <test_or_scratch_database>"
  echo "Example: PGPORT=5433 $0 raksha_setu_scratch"
  exit 1
fi

# Guardrail 1: Localhost only
if [[ "$HOST" != "127.0.0.1" && "$HOST" != "localhost" && "$HOST" != "::1" ]]; then
  echo "SAFETY ERROR: Benchmark script only permits local targets (127.0.0.1 or localhost). Refusing host: '$HOST'" >&2
  exit 1
fi

# Guardrail 2: Target DB must contain 'scratch' or 'test'
LOWER_DB=$(echo "$DB" | tr '[:upper:]' '[:lower:]')
if [[ "$LOWER_DB" != *"scratch"* && "$LOWER_DB" != *"test"* ]]; then
  echo "SAFETY ERROR: Target database '$DB' must contain 'test' or 'scratch' to prevent running benchmarks on production databases." >&2
  exit 1
fi

CONTAINER_ID="${DOCKER_CONTAINER:-}"
if [[ -z "$CONTAINER_ID" ]] && ! command -v psql >/dev/null 2>&1; then
  CONTAINER_ID=$(docker ps --filter "publish=$PORT" --format '{{.Names}}' | head -n 1)
fi

run_sql() {
  local sql="$1"
  if command -v psql >/dev/null 2>&1; then
    psql -h "$HOST" -p "$PORT" -U "$USER" -d "$DB" -c "$sql"
  elif [[ -n "$CONTAINER_ID" ]]; then
    docker exec -i "$CONTAINER_ID" psql -U "$USER" -d "$DB" -c "$sql"
  else
    echo "ERROR: Neither host psql nor active Docker container found on port $PORT." >&2
    exit 1
  fi
}

run_sql_raw() {
  local sql="$1"
  if command -v psql >/dev/null 2>&1; then
    psql -h "$HOST" -p "$PORT" -U "$USER" -d "$DB" -t -A -c "$sql"
  elif [[ -n "$CONTAINER_ID" ]]; then
    docker exec -i "$CONTAINER_ID" psql -U "$USER" -d "$DB" -t -A -c "$sql"
  else
    echo "ERROR: Neither host psql nor active Docker container found on port $PORT." >&2
    exit 1
  fi
}

echo "=== RakshaSetu Stage 5 Query Plan Benchmarks ==="
echo "Target DB: $DB on $HOST:$PORT"
echo ""

# Preflight Check: Candidate indexes must not already exist (fail-closed)
if ! RAW_INDEX_QUERY=$(run_sql_raw "
  SELECT indexname
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND indexname IN ('messages_client_msg_id_idx', 'group_members_user_id_idx');
"); then
  echo "PREFLIGHT ERROR: Failed to execute candidate index check on database '$DB'." >&2
  echo "Database connection or catalog query failed. Benchmark aborted before seeding." >&2
  exit 1
fi

EXISTING_CANDIDATE_INDEXES=$(echo "$RAW_INDEX_QUERY" | tr '\n' ' ' | sed 's/[[:space:]]*$//')

if [[ -n "$EXISTING_CANDIDATE_INDEXES" ]]; then
  TARGET_CONTAINER="${DOCKER_CONTAINER:-${CONTAINER_ID:-<container_name>}}"
  echo "PREFLIGHT ERROR: Candidate index(es) already exist in database '$DB': ${EXISTING_CANDIDATE_INDEXES}" >&2
  echo "Running baseline benchmarks against pre-existing indexes will produce misleading 'before index' measurements." >&2
  echo "To reproduce baseline measurements accurately, run against a fresh scratch database or container:" >&2
  echo "" >&2
  echo "  Option 1 (Using Docker / no host psql required):" >&2
  echo "    NEW_DB=\"raksha_scratch_\$(date +%s)\"" >&2
  echo "    docker exec -i \"$TARGET_CONTAINER\" createdb -U $USER \"\$NEW_DB\"" >&2
  echo "    cat backend/prisma/migrations/*/*.sql | docker exec -i \"$TARGET_CONTAINER\" psql -U $USER -d \"\$NEW_DB\"" >&2
  echo "    DOCKER_CONTAINER=\"$TARGET_CONTAINER\" PGPORT=$PORT $0 \"\$NEW_DB\"" >&2
  echo "" >&2
  echo "  Option 2 (Using host PostgreSQL clients):" >&2
  echo "    NEW_DB=\"raksha_scratch_\$(date +%s)\"" >&2
  echo "    createdb -h $HOST -p $PORT -U $USER \"\$NEW_DB\"" >&2
  echo "    cat backend/prisma/migrations/*/*.sql | psql -h $HOST -p $PORT -U $USER -d \"\$NEW_DB\"" >&2
  echo "    PGPORT=$PORT $0 \"\$NEW_DB\"" >&2
  echo "" >&2
  echo "  Option 3: Launch a fresh ephemeral container as documented in db/benchmarks/query-plans.md." >&2
  echo "" >&2
  echo "Existing indexes and databases are preserved; benchmarks will not silently drop existing indexes or databases." >&2
  exit 1
fi

echo "--- 1. Seeding Representative Benchmark Dataset ---"
run_sql "
-- 10,000 Users
INSERT INTO users (id, service_ppo_id, name, phone, role, status)
SELECT
  'usr-' || i,
  'PPO-' || i,
  'Officer ' || i,
  '+91' || lpad(i::text, 10, '0'),
  'USER'::\"UserRole\",
  'APPROVED'::\"UserStatus\"
FROM generate_series(1, 10000) i
ON CONFLICT (id) DO NOTHING;

-- 1,000 Groups
INSERT INTO groups (id, name, created_by)
SELECT
  'grp-' || i,
  'Group ' || i,
  'usr-' || ((i % 1000) + 1)
FROM generate_series(1, 1000) i
ON CONFLICT (id) DO NOTHING;

-- 100,000 Group Memberships
INSERT INTO group_members (group_id, user_id, wrapped_group_key)
SELECT
  'grp-' || g,
  'usr-' || (((g * 100 + m) % 10000) + 1),
  decode('11223344', 'hex')
FROM generate_series(1, 1000) g, generate_series(1, 100) m
ON CONFLICT DO NOTHING;

-- 200,000 Messages
INSERT INTO messages (id, client_msg_id, sender_id, recipient_id, group_id, msg_type, sender_counter, ciphertext, ratchet_header, sent_at)
SELECT
  'msg-' || i,
  gen_random_uuid(),
  'usr-' || ((i % 10000) + 1),
  'usr-' || (((i + 1) % 10000) + 1),
  NULL,
  0,
  (i / 10000) + 1,
  sha256(('data-' || i)::bytea),
  sha256(('hdr-' || i)::bytea),
  NOW() - (i || ' seconds')::interval
FROM generate_series(1, 200000) i
ON CONFLICT (id) DO NOTHING;

-- 50,000 Deliveries (with undelivered backlog including usr-42)
INSERT INTO message_deliveries (message_id, recipient_id, delivered_at)
SELECT
  'msg-' || i,
  CASE WHEN i BETWEEN 49001 AND 49025 THEN 'usr-42' ELSE 'usr-' || (((i + 1) % 10000) + 1) END,
  CASE WHEN i <= 49000 THEN NOW() ELSE NULL END
FROM generate_series(1, 50000) i
ON CONFLICT DO NOTHING;

-- 10,000 Sender Counters
INSERT INTO sender_counters (sender_id, last_counter)
SELECT 'usr-' || i, (i % 50) + 1 FROM generate_series(1, 10000) i
ON CONFLICT (sender_id) DO NOTHING;
"

# VACUUM ANALYZE to ensure accurate planner statistics
run_sql "VACUUM ANALYZE;"

# Fetch a sample client_msg_id
SAMPLE_CLIENT_MSG_ID=$(run_sql_raw "SELECT client_msg_id FROM messages LIMIT 1;")

echo ""
echo "--- 2. Candidate Index 1: messages(client_msg_id) ---"
echo "[A] Before Index (Parallel Seq Scan):"
run_sql "EXPLAIN (ANALYZE, BUFFERS) SELECT id, delivered_at FROM messages WHERE client_msg_id = '${SAMPLE_CLIENT_MSG_ID}'::uuid;"

run_sql "CREATE INDEX IF NOT EXISTS \"messages_client_msg_id_idx\" ON \"messages\" (\"client_msg_id\");"

echo ""
echo "[B] After Index (Index Scan):"
run_sql "EXPLAIN (ANALYZE, BUFFERS) SELECT id, delivered_at FROM messages WHERE client_msg_id = '${SAMPLE_CLIENT_MSG_ID}'::uuid;"

echo ""
echo "--- 3. Candidate Index 2: group_members(user_id) ---"
echo "[A] Before Index (Seq Scan over composite PK):"
run_sql "EXPLAIN (ANALYZE, BUFFERS) SELECT group_id FROM group_members WHERE user_id = 'usr-42';"

run_sql "CREATE INDEX IF NOT EXISTS \"group_members_user_id_idx\" ON \"group_members\" (\"user_id\");"

echo ""
echo "[B] After Index (Bitmap Index Scan):"
run_sql "EXPLAIN (ANALYZE, BUFFERS) SELECT group_id FROM group_members WHERE user_id = 'usr-42';"

echo ""
echo "--- 4. Hot Path 1: Membership Verification ---"
run_sql "EXPLAIN (ANALYZE, BUFFERS) SELECT group_id, user_id FROM group_members WHERE group_id = 'grp-42';"

echo ""
echo "--- 5. Hot Path 2: Undelivered Backlog Drain & Sweep ---"
run_sql "
EXPLAIN (ANALYZE, BUFFERS)
SELECT m.id, m.client_msg_id, m.sender_id, m.group_id, m.recipient_id, m.msg_type, m.sender_counter, m.ciphertext, m.ratchet_header, m.sent_at, m.seq
FROM message_deliveries md
JOIN messages m ON md.message_id = m.id
WHERE md.recipient_id = 'usr-42' AND md.delivered_at IS NULL
ORDER BY m.seq ASC
LIMIT 50;
"

echo ""
echo "--- 6. Hot Path 3: Send & Delivery Fan-out (Rolled Back Transaction) ---"
run_sql "
BEGIN;
EXPLAIN (ANALYZE, BUFFERS)
INSERT INTO messages (id, client_msg_id, sender_id, group_id, recipient_id, msg_type, sender_counter, ciphertext, ratchet_header)
VALUES ('msg-bench-tx', gen_random_uuid(), 'usr-1', NULL, 'usr-2', 0, 9999, decode('1122', 'hex'), decode('3344', 'hex'))
ON CONFLICT (sender_id, client_msg_id) DO NOTHING;

EXPLAIN (ANALYZE, BUFFERS)
INSERT INTO sender_counters (sender_id, last_counter)
VALUES ('usr-1', 9999)
ON CONFLICT (sender_id) DO UPDATE
SET last_counter = EXCLUDED.last_counter
WHERE sender_counters.last_counter < EXCLUDED.last_counter
RETURNING last_counter;

EXPLAIN (ANALYZE, BUFFERS)
INSERT INTO message_deliveries (message_id, recipient_id)
VALUES ('msg-bench-tx', 'usr-2');
ROLLBACK;
"

echo ""
echo "=== Benchmark Complete ==="
