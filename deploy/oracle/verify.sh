#!/usr/bin/env bash
# Post-deploy smoke check. Run on the VM after `docker compose up -d`.
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "Missing .env (copy .env.example and fill it in)." >&2
  exit 2
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

echo "== containers"
docker compose ps

echo "== app health (inside the Docker network)"
docker compose exec -T app node -e \
  "fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()).then(j=>{console.log(JSON.stringify(j));process.exit(j.ok&&j.database.ready?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})"

echo "== database backend"
docker compose exec -T app node -e \
  "fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()).then(j=>{const b=j.database.backend;console.log('backend='+b);process.exit(b==='postgres'?0:1)})"

echo "== public health over HTTPS"
curl -fsS -o /dev/null -w "GET ${PUBLIC_ORIGIN}/api/health -> %{http_code}\n" "${PUBLIC_ORIGIN}/api/health"

echo "== staff sign-in page"
curl -fsS -o /dev/null -w "GET ${PUBLIC_ORIGIN}/login.html -> %{http_code}\n" "${PUBLIC_ORIGIN}/login.html"

echo "== marketing pages hand off to the static site"
curl -sS -o /dev/null -w "GET ${PUBLIC_ORIGIN}/menu.html -> %{http_code} -> %{redirect_url}\n" "${PUBLIC_ORIGIN}/menu.html"

echo "== newest backups"
ls -1t backups/postgres 2>/dev/null | head -n 3 || echo "none yet (run ./backup.sh)"
ls -1t backups/pg 2>/dev/null | head -n 3 || true

echo "OK"
