#!/usr/bin/env bash
set -euo pipefail

component="$1"
case "$component" in
  backend) target=api; other=ui ;;
  web) target=ui; other=api ;;
  *) echo "Unknown image component" >&2; exit 1 ;;
esac

export COMPOSE_PROFILES=app
project=xenon_verify
bash .github/scripts/setup-test-env.sh
cleanup() {
  docker compose --env-file infra/.env -p "$project" down --volumes
  rm -f infra/.env backend/.env web/.env.local
}
trap cleanup EXIT

docker tag "xenon-$component:candidate" "$project-$target:latest"
docker compose --env-file infra/.env -p "$project" build "$other"
docker compose --env-file infra/.env -p "$project" up -d --no-build
bash .github/scripts/wait-for-integration.sh
python tests/auth_integration.py
