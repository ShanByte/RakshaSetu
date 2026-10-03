#!/usr/bin/env bash
set -euo pipefail

# RakshaSetu Database Restore Tool
# Strict safety checks: Localhost only, and TARGET MUST BE A SCRATCH OR TEST DATABASE!

HOST="${PGHOST:-127.0.0.1}"
PORT="${PGPORT:-5432}"
USER="${PGUSER:-postgres}"
DB="${1:-}"
DUMP_FILE="${2:-}"

if [[ -z "$DB" || -z "$DUMP_FILE" ]]; then
  echo "Usage: $0 <target_database_name> <input_dump_path>"
  echo "Example: PGPORT=5433 $0 raksha_setu_restore_scratch /tmp/raksha_backup.dump"
  exit 1
fi

if [[ ! -f "$DUMP_FILE" ]]; then
  echo "ERROR: Input dump file does not exist: '$DUMP_FILE'" >&2
  exit 1
fi

# Guardrail 1: Host must be local
if [[ "$HOST" != "127.0.0.1" && "$HOST" != "localhost" ]]; then
  echo "SAFETY ERROR: Restore script only permits local targets (127.0.0.1 or localhost). Refusing host: '$HOST'" >&2
  exit 1
fi

# Guardrail 2: Database name MUST contain 'scratch' or 'test'
LOWER_DB=$(echo "$DB" | tr '[:upper:]' '[:lower:]')
if [[ "$LOWER_DB" != *"scratch"* && "$LOWER_DB" != *"test"* ]]; then
  echo "SAFETY ERROR: Target database name '$DB' must contain 'scratch' or 'test' to prevent accidental destruction of production or development data." >&2
  exit 1
fi

echo "Verifying target database '$DB' on $HOST:$PORT..."

CONTAINER_ID="${DOCKER_CONTAINER:-}"
if [[ -z "$CONTAINER_ID" ]] && ! command -v pg_restore >/dev/null 2>&1; then
  CONTAINER_ID=$(docker ps --filter "publish=$PORT" --format '{{.Names}}' | head -n 1)
fi

if command -v psql >/dev/null 2>&1; then
  psql -h "$HOST" -p "$PORT" -U "$USER" -tc "SELECT 1 FROM pg_database WHERE datname = '$DB'" | grep -q 1 || \
    psql -h "$HOST" -p "$PORT" -U "$USER" -c "CREATE DATABASE \"$DB\";"
elif [[ -n "$CONTAINER_ID" ]]; then
  docker exec -i "$CONTAINER_ID" psql -U "$USER" -tc "SELECT 1 FROM pg_database WHERE datname = '$DB'" | grep -q 1 || \
    docker exec -i "$CONTAINER_ID" psql -U "$USER" -c "CREATE DATABASE \"$DB\";"
fi

echo "Restoring from '$DUMP_FILE' into '$DB' on $HOST:$PORT..."
RESTORE_STATUS=0
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore -h "$HOST" -p "$PORT" -U "$USER" -d "$DB" --clean --if-exists --no-owner --no-privileges "$DUMP_FILE" || RESTORE_STATUS=$?
elif [[ -n "$CONTAINER_ID" ]]; then
  docker exec -i "$CONTAINER_ID" pg_restore -U "$USER" -d "$DB" --clean --if-exists --no-owner --no-privileges < "$DUMP_FILE" || RESTORE_STATUS=$?
else
  echo "ERROR: Neither host pg_restore nor active Docker container found on port $PORT." >&2
  exit 1
fi

if [[ $RESTORE_STATUS -ne 0 ]]; then
  echo "ERROR: Restore into '$DB' failed with exit status $RESTORE_STATUS." >&2
  exit "$RESTORE_STATUS"
fi

echo "Restore into '$DB' completed successfully."
