#!/usr/bin/env bash
set -euo pipefail

# RakshaSetu Database Backup Tool
# Strict safety checks: Localhost (127.0.0.1) only

HOST="${PGHOST:-127.0.0.1}"
PORT="${PGPORT:-5432}"
USER="${PGUSER:-postgres}"
DB="${1:-}"
OUTPUT_FILE="${2:-}"

if [[ -z "$DB" || -z "$OUTPUT_FILE" ]]; then
  echo "Usage: $0 <database_name> <output_dump_path>"
  echo "Example: PGPORT=5433 $0 raksha_setu_scratch /tmp/raksha_backup.dump"
  exit 1
fi

# Guardrail: Host must be local
if [[ "$HOST" != "127.0.0.1" && "$HOST" != "localhost" ]]; then
  echo "SAFETY ERROR: Backup script only permits local targets (127.0.0.1 or localhost). Refusing host: '$HOST'" >&2
  exit 1
fi

echo "Starting backup of '$DB' from $HOST:$PORT to '$OUTPUT_FILE'..."

if command -v pg_dump >/dev/null 2>&1; then
  pg_dump -h "$HOST" -p "$PORT" -U "$USER" -Fc --no-owner --no-privileges "$DB" -f "$OUTPUT_FILE"
elif [[ -n "${DOCKER_CONTAINER:-}" ]]; then
  docker exec -i "$DOCKER_CONTAINER" pg_dump -U "$USER" -Fc --no-owner --no-privileges "$DB" > "$OUTPUT_FILE"
else
  CONTAINER_ID=$(docker ps --filter "publish=$PORT" --format '{{.Names}}' | head -n 1)
  if [[ -n "$CONTAINER_ID" ]]; then
    docker exec -i "$CONTAINER_ID" pg_dump -U "$USER" -Fc --no-owner --no-privileges "$DB" > "$OUTPUT_FILE"
  else
    echo "ERROR: Neither host pg_dump nor active Docker container found on port $PORT." >&2
    exit 1
  fi
fi

FILE_SIZE=$(du -h "$OUTPUT_FILE" | cut -f1)
echo "Backup completed successfully: $OUTPUT_FILE ($FILE_SIZE)"
