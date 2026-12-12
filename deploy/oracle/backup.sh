#!/usr/bin/env bash
# Nightly database backup for the Oracle/Docker deployment.
#
# Produces two independent copies in ./backups:
#   1. backups/postgres/*.json - the app's own verified snapshot, restorable with
#      work/postgres-backup.cjs (used by the dashboard download too).
#   2. backups/pg/*.dump       - pg_dump custom format, full fidelity.
#
# Install with cron (as the user that owns this directory):
#   15 4 * * * cd /opt/fifth-avenue/deploy/oracle && ./backup.sh >> /var/log/fifth-avenue-backup.log 2>&1
set -euo pipefail

cd "$(dirname "$0")"

JSON_KEEP_DAYS="${JSON_KEEP_DAYS:-14}"
DUMP_KEEP_DAYS="${DUMP_KEEP_DAYS:-30}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

mkdir -p backups/postgres backups/pg

echo "[backup] $(date -u +%FT%TZ) JSON snapshot"
docker compose exec -T app node work/postgres-backup.cjs export --out /backups/postgres

echo "[backup] $(date -u +%FT%TZ) pg_dump $STAMP"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > "backups/pg/fifth-avenue-$STAMP.dump"

find backups/postgres -type f -name '*.json' -mtime +"$JSON_KEEP_DAYS" -delete
find backups/pg -type f -name '*.dump' -mtime +"$DUMP_KEEP_DAYS" -delete

# Optional off-site copy. Set up an rclone remote once, then uncomment:
#   rclone config  # remote name: oci, type: s3, provider: Other (Oracle)
# Oracle Object Storage Always Free gives 20 GB.
# if command -v rclone >/dev/null 2>&1; then
#   rclone copy backups "oci:${OCI_BUCKET:-fifth-avenue-backups}/$(hostname -s)" --max-age 25h
# fi

echo "[backup] $(date -u +%FT%TZ) done"
