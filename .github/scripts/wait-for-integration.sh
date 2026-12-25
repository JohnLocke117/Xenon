#!/usr/bin/env bash
set -euo pipefail

wait_for_status() {
  local service="$1" url="$2" expected="$3" status=000
  shift 3
  for ((attempt = 1; attempt <= 40; attempt++)); do
    if status=$(curl --silent --max-time 3 --output /dev/null --write-out '%{http_code}' "$@" "$url") &&
      [[ "$status" == "$expected" ]]; then
      printf '%s ready (HTTP %s)\n' "$service" "$status"
      return 0
    fi
    if ((attempt < 40)); then sleep 3; fi
  done
  printf '%s did not become ready: expected HTTP %s, last status %s\n' "$service" "$expected" "$status" >&2
  return 1
}

wait_for_status Keycloak http://localhost:8081/realms/xenon/.well-known/openid-configuration 200
wait_for_status Web http://localhost:3000/api/session 401
# A request without a bearer token is rejected by Nginx itself. This token
# passes the gateway's format check and must reach FastAPI to get a 401.
wait_for_status 'API through gateway' http://localhost:8080/api/v1/health 401 \
  --header 'Authorization: Bearer abc.def.ghi'
