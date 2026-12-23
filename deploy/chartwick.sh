#!/usr/bin/env bash
set -euo pipefail

# Always stay strictly inside this script's own directory.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

usage() {
  cat <<'EOF'
Usage: ./chartwick.sh <command>

Commands:
  start        Prepare local directories, build image if needed, and start services
  stop         Stop and remove containers (keeps ./data and Caddy state)
  restart      Restart all services
  status       Show container status
  logs [args]  Follow container logs (e.g. ./chartwick.sh logs app)
  update       Rebuild chartwick:local from ./chartwick and restart app only
  reset-auth   Reset password/sessions/known-device secrets/two-step sign-in and print a new setup code
  2fa-off      Turn the two-step sign-in off (password and sessions stay)
EOF
}

require_env() {
  if [ ! -f "$SCRIPT_DIR/.env" ]; then
    echo "ERROR: $SCRIPT_DIR/.env not found. Copy .env.example to .env and fill it in first." >&2
    exit 1
  fi
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: docker not found in PATH." >&2
    exit 1
  fi
}

ensure_dirs() {
  mkdir -p "$SCRIPT_DIR/data" "$SCRIPT_DIR/caddy-data" "$SCRIPT_DIR/caddy-config"
  chmod 0700 "$SCRIPT_DIR/data"
}

cmd="${1:-}"
if [ -z "$cmd" ]; then
  usage
  exit 1
fi
shift

case "$cmd" in
  start)
    require_docker
    require_env
    ensure_dirs
    docker compose up -d --build
    ;;
  stop)
    require_docker
    docker compose down
    ;;
  restart)
    require_docker
    require_env
    docker compose restart
    ;;
  status)
    require_docker
    docker compose ps
    ;;
  logs)
    require_docker
    docker compose logs -f --tail=100 "$@"
    ;;
  update)
    require_docker
    require_env
    if [ ! -f "$SCRIPT_DIR/chartwick" ]; then
      echo "ERROR: $SCRIPT_DIR/chartwick binary not found." >&2
      exit 1
    fi
    docker compose build app
    docker compose up -d --no-deps --force-recreate app
    ;;
  reset-auth)
    require_docker
    require_env
    ensure_dirs
    docker compose run --rm --no-deps --entrypoint /chartwick app -data /data -reset-auth
    docker compose restart app
    echo "Setup code file on host: $SCRIPT_DIR/data/setup-code"
    ;;
  2fa-off)
    require_docker
    require_env
    ensure_dirs
    docker compose run --rm --no-deps --entrypoint /chartwick app -data /data -second-factor-off
    docker compose restart app
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    echo "Unknown command: $cmd" >&2
    usage >&2
    exit 1
    ;;
esac
