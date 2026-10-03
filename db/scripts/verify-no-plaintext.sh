#!/usr/bin/env bash
set -euo pipefail

# RakshaSetu No-Plaintext Verification Script
# Evaluates:
#   1. Absence of forbidden plaintext columns in messages and deliveries tables.
#   2. Ciphertext length, entropy score, and non-printable byte ratio without printing ciphertext.
#   3. Gateway log files for unredacted payload fields without printing sensitive values.
#
# Safety Guardrails: Localhost only, and target database MUST be a test or scratch database.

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
  echo "SAFETY ERROR: Verification script only permits local targets (127.0.0.1 or localhost). Refusing host: '$HOST'" >&2
  exit 1
fi

# Guardrail 2: Target DB must contain 'scratch' or 'test'
LOWER_DB=$(echo "$DB" | tr '[:upper:]' '[:lower:]')
if [[ "$LOWER_DB" != *"scratch"* && "$LOWER_DB" != *"test"* ]]; then
  echo "SAFETY ERROR: Target database '$DB' must contain 'test' or 'scratch' to prevent inspecting production databases." >&2
  exit 1
fi

CONTAINER_ID="${DOCKER_CONTAINER:-}"
if [[ -z "$CONTAINER_ID" ]] && ! command -v psql >/dev/null 2>&1; then
  CONTAINER_ID=$(docker ps --filter "publish=$PORT" --format '{{.Names}}' | head -n 1)
fi

run_sql() {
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

echo "=== RakshaSetu No-Plaintext Verification ==="
echo "Target DB: $DB on $HOST:$PORT"

# Check 1: Absence of forbidden plaintext columns and required table verification
echo ""
echo "[1/3] Inspecting database schema for required tables and forbidden plaintext columns..."
EXISTING_TABLES_COUNT=$(run_sql "
  SELECT count(DISTINCT table_name)
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name IN ('messages', 'message_deliveries');
")

if [[ "$EXISTING_TABLES_COUNT" -lt 2 ]]; then
  echo "INCONCLUSIVE: Required tables ('messages', 'message_deliveries') not found in public schema ($EXISTING_TABLES_COUNT/2 present)." >&2
  exit 1
fi

FORBIDDEN_COLS_COUNT=$(run_sql "
  SELECT count(*)
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name IN ('messages', 'message_deliveries')
    AND column_name IN ('plaintext', 'decrypted_body', 'message_text', 'body', 'content', 'unencrypted_content');
")

if [[ "$FORBIDDEN_COLS_COUNT" -gt 0 ]]; then
  echo "VIOLATION: Found $FORBIDDEN_COLS_COUNT forbidden plaintext column(s) in schema!" >&2
  exit 1
else
  echo "PASS: Required tables verified and zero forbidden plaintext columns found in messages or message_deliveries tables."
fi

# Check 2: Ciphertext metrics (length, entropy, non-printable byte ratio)
echo ""
echo "[2/3] Analyzing stored ciphertext statistical properties..."
MSG_COUNT=$(run_sql "SELECT count(*) FROM messages WHERE ciphertext IS NOT NULL;")

if [[ "$MSG_COUNT" -eq 0 ]]; then
  echo "INCONCLUSIVE: No message ciphertext rows found in database '$DB' to evaluate entropy or byte distribution."
else
  METRICS=$(run_sql "
    WITH stats AS (
      SELECT
        count(*) as cnt,
        ROUND(COALESCE(avg(octet_length(ciphertext)), 0), 1) as avg_len,
        COALESCE(min(octet_length(ciphertext)), 0) as min_len,
        COALESCE(max(octet_length(ciphertext)), 0) as max_len
      FROM messages
      WHERE ciphertext IS NOT NULL
    ),
    bytes AS (
      SELECT get_byte(m.ciphertext, s) as b
      FROM (SELECT ciphertext FROM messages WHERE octet_length(ciphertext) > 0 LIMIT 500) m,
      LATERAL generate_series(0, LEAST(octet_length(m.ciphertext) - 1, 1024)) s
    ),
    byte_summary AS (
      SELECT
        count(*) as total_sampled_bytes,
        count(*) FILTER (WHERE b < 32 OR b > 126) as non_printable_bytes,
        ROUND(100.0 * count(*) FILTER (WHERE b < 32 OR b > 126) / NULLIF(count(*), 0), 2) as non_printable_pct
      FROM bytes
    ),
    freqs AS (
      SELECT b, count(*)::float / NULLIF((SELECT count(*) FROM bytes), 0) as p
      FROM bytes
      GROUP BY b
    ),
    entropy_calc AS (
      SELECT ROUND(COALESCE(-SUM(p * log(2, p::numeric)), 0)::numeric, 3) as entropy_score
      FROM freqs
    )
    SELECT
      stats.cnt || '|' || stats.avg_len || '|' || stats.min_len || '|' || stats.max_len || '|' ||
      COALESCE(byte_summary.total_sampled_bytes, 0) || '|' ||
      COALESCE(byte_summary.non_printable_pct, 0) || '|' ||
      COALESCE(entropy_calc.entropy_score, 0)
    FROM stats, byte_summary, entropy_calc;
  ")

  IFS='|' read -r CNT AVG_LEN MIN_LEN MAX_LEN SAMPLED_BYTES NON_PRINT_PCT ENTROPY <<< "$METRICS"
  echo "Ciphertext rows:         $CNT"
  echo "Byte length:             min=${MIN_LEN}B, avg=${AVG_LEN}B, max=${MAX_LEN}B (sampled ${SAMPLED_BYTES}B)"
  echo "Non-printable ratio:     ${NON_PRINT_PCT}% (expected binary ratio: >= 50%)"
  echo "Sample entropy score:    ${ENTROPY} bits/byte (expected random ciphertext: >= 7.0)"

  if [[ "$SAMPLED_BYTES" -eq 0 || "$MAX_LEN" -eq 0 ]]; then
    echo "INCONCLUSIVE: Zero bytes available in ciphertext samples to compute entropy."
  else
    EVAL_RESULT=$(awk -v e="$ENTROPY" -v np="$NON_PRINT_PCT" 'BEGIN {
      if (e >= 7.0 && np >= 50.0) {
        print "PASS"
      } else {
        print "WARN"
      }
    }')

    if [[ "$EVAL_RESULT" == "PASS" ]]; then
      echo "PASS: Ciphertext exhibits expected high entropy (${ENTROPY} bits/byte) and binary non-printable characteristics (${NON_PRINT_PCT}%)."
    else
      echo "WARN: Ciphertext metrics fall below expected random binary thresholds (entropy: ${ENTROPY}/8.0, non-printable: ${NON_PRINT_PCT}%). Possible unencrypted or low-entropy payload detected."
    fi
  fi
fi

# Check 3: Inspect gateway logs for raw payload emission
echo ""
echo "[3/3] Inspecting gateway logs for unredacted payload leaks..."
LOG_LEAKS=0
LOG_FILES_COUNT=0
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Search logs under ws-gateway (skipping .env* and node_modules)
# Uses POSIX-compliant character classes [[:space:]] rather than non-portable \s
while IFS= read -r -d '' logfile; do
  base=$(basename "$logfile")
  if [[ "$base" == .env* ]]; then continue; fi

  LOG_FILES_COUNT=$((LOG_FILES_COUNT + 1))
  rel_path=$(python3 -c "import os, sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))" "$logfile" "$REPO_ROOT" 2>/dev/null || basename "$logfile")

  # Detect unredacted raw base64 payload strings after "ciphertext" or "ratchetHeader" keys
  file_leaks=$(grep -E '("ciphertext":[[:space:]]*"[A-Za-z0-9+/=]{100,}"|"ratchetHeader":[[:space:]]*"[A-Za-z0-9+/=]{50,}")' "$logfile" | wc -l | tr -d ' ' || true)
  if [[ "$file_leaks" -gt 0 ]]; then
    LOG_LEAKS=$((LOG_LEAKS + file_leaks))
    echo "  - VIOLATION: Detected $file_leaks unredacted payload entries in $rel_path [MATCH REDACTED]!" >&2
  fi
done < <(find "$REPO_ROOT/ws-gateway" -name "*.log" -not -path "*/node_modules/*" -print0 2>/dev/null)

if [[ "$LOG_FILES_COUNT" -eq 0 ]]; then
  echo "INCONCLUSIVE: No gateway .log files found under $REPO_ROOT/ws-gateway to inspect. Log check not performed."
elif [[ "$LOG_LEAKS" -gt 0 ]]; then
  echo "VIOLATION: Found $LOG_LEAKS total unredacted payload log entries across $LOG_FILES_COUNT log file(s) [MATCH REDACTED]!" >&2
  exit 1
else
  echo "PASS: Inspected $LOG_FILES_COUNT gateway log file(s); zero unredacted payload fields detected."
fi

echo ""
echo "----------------------------------------------------------------------------------"
echo "DISCLAIMER: These statistical and structural heuristics do not cryptographically"
echo "prove encryption or the total absence of plaintext; they verify absence of schema"
echo "plaintext columns, binary byte characteristics, and absence of raw payload leaks."
echo "----------------------------------------------------------------------------------"
