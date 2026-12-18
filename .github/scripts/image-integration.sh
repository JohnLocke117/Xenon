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
curl -fsS --retry 40 --retry-all-errors --retry-delay 3 http://localhost:8081/realms/xenon/.well-known/openid-configuration >/dev/null
curl -fsS --retry 20 --retry-all-errors --retry-delay 2 http://localhost:3000/login >/dev/null
python tests/auth_integration.py
