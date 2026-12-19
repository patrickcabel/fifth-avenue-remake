#!/usr/bin/env bash
# Restore a downloaded database snapshot into the local Postgres.
# Stops the app first, verifies the file, takes a safety copy, then restores.
#
#   ./restore.sh backups/fifth-avenue-db-2026-12-10.json
set -euo pipefail

cd "$(dirname "$0")"

FILE="${1:-}"
if [ -z "$FILE" ]; then
  echo "Usage: ./restore.sh backups/<snapshot>.json" >&2
  exit 2
fi

BASE="$(basename "$FILE")"
if [ ! -f "backups/$BASE" ]; then
  echo "Not found: backups/$BASE (put the snapshot in ./backups first)" >&2
  exit 2
fi

echo "[restore] stopping app"
docker compose stop app

echo "[restore] starting database"
docker compose up -d postgres

echo "[restore] verifying snapshot"
docker compose run --rm --no-deps -T app \
  node work/postgres-backup.cjs verify "/backups/$BASE"

echo "[restore] restoring (a safety copy of current data is written first)"
docker compose run --rm --no-deps -T -e BACKUP_DIR=/backups/app app \
  node work/postgres-backup.cjs restore "/backups/$BASE" --confirm-restore

echo "[restore] starting app"
docker compose up -d app

sleep 3
docker compose exec -T app node -e \
  "fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()).then(j=>{console.log(JSON.stringify(j));process.exit(j.ok&&j.database.ready?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})"
