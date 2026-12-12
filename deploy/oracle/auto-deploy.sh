#!/usr/bin/env bash
set -Eeuo pipefail

readonly REPO_DIR="/opt/fifth-avenue"
readonly PRODUCTION_BRANCH="demo/first-build-2026-10-30"
readonly TUNNEL_CONFIG_REL="deploy/oracle/cloudflared-config.yml"
readonly STATE_DIR="/var/lib/fifth-avenue-deploy"
readonly LAST_SUCCESS_FILE="$STATE_DIR/last-successful-commit"
readonly DEPLOY_COMMAND="/usr/local/sbin/fifth-avenue-auto-deploy"

exec 9>/run/lock/fifth-avenue-auto-deploy.lock
if ! flock -n 9; then
  echo "Another Fifth Avenue deployment is already running; skipping this poll."
  exit 0
fi

install -d -o root -g root -m 0755 "$STATE_DIR"
cd "$REPO_DIR"

git_safe() {
  git -c "safe.directory=$REPO_DIR" "$@"
}

current_sha="$(git_safe rev-parse HEAD)"
git_safe fetch --quiet origin "$PRODUCTION_BRANCH"
target_sha="$(git_safe rev-parse FETCH_HEAD)"
last_success="$(cat "$LAST_SUCCESS_FILE" 2>/dev/null || true)"

if [[ "$target_sha" == "$current_sha" && "$target_sha" == "$last_success" ]]; then
  exit 0
fi

if [[ "$target_sha" != "$current_sha" ]]; then
  if ! git_safe merge-base --is-ancestor "$current_sha" "$target_sha"; then
    echo "Refusing non-fast-forward deployment: local=$current_sha remote=$target_sha" >&2
    exit 1
  fi

  # The live Tunnel UUID is host configuration. Preserve it across Git updates;
  # the committed file is only a template and must not replace the live value.
  tunnel_config="$REPO_DIR/$TUNNEL_CONFIG_REL"
  config_uid="$(stat -c '%u' "$tunnel_config")"
  config_gid="$(stat -c '%g' "$tunnel_config")"
  config_mode="$(stat -c '%a' "$tunnel_config")"
  config_backup="$(mktemp /run/fifth-avenue-tunnel-config.XXXXXX)"
  cp "$tunnel_config" "$config_backup"
  restore_tunnel_config() {
    install -o "$config_uid" -g "$config_gid" -m "$config_mode" "$config_backup" "$tunnel_config"
    rm -f "$config_backup"
  }
  trap restore_tunnel_config EXIT

  git_safe checkout HEAD -- "$TUNNEL_CONFIG_REL"
  git_safe merge --ff-only --no-edit "$target_sha"
  restore_tunnel_config
  trap - EXIT
  target_sha="$(git_safe rev-parse HEAD)"
fi

cd "$REPO_DIR/deploy/oracle"
docker compose --profile tunnel up -d --build

# The Compose health check verifies both the app and Postgres readiness.
for attempt in {1..48}; do
  app_container="$(docker compose ps -q app)"
  if [[ -n "$app_container" ]]; then
    app_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}unknown{{end}}' "$app_container" 2>/dev/null || true)"
    if [[ "$app_health" == "healthy" ]]; then
      marker_tmp="$(mktemp "$STATE_DIR/last-successful-commit.XXXXXX")"
      printf '%s\n' "$target_sha" > "$marker_tmp"
      install -o root -g root -m 0644 "$marker_tmp" "$LAST_SUCCESS_FILE"
      rm -f "$marker_tmp"

      # Keep the installed root-owned poller in sync with its reviewed source.
      install -o root -g root -m 0755 "$REPO_DIR/deploy/oracle/auto-deploy.sh" "$DEPLOY_COMMAND"
      echo "Deployed $target_sha; app health is healthy."
      exit 0
    fi
  fi
  sleep 5
done

echo "Deployment of $target_sha did not become healthy within four minutes." >&2
docker compose ps >&2
docker compose logs --tail=80 app >&2
exit 1
