#!/usr/bin/env bash
# Create disposable credentials for a clean CI checkout.
set -euo pipefail
for file in infra/.env backend/.env web/.env.local; do
  if [[ -e "$file" ]]; then
    echo "Refusing to overwrite $file" >&2
    exit 1
  fi
done
umask 077
while IFS='=' read -r key value; do
  [[ "$key" =~ ^[A-Z_]+$ ]] || continue
  printf '%s=%s\n' "$key" "${value:-$(openssl rand -hex 32)}"
done < infra/.env.example > infra/.env
bff_token=$(openssl rand -hex 32)
{
  printf 'BFF_SERVICE_TOKEN=%s\n' "$bff_token"
  printf '%s\n' LLM_PROVIDER=mock MOCK_LLM_RESPONSE_CHARS=48 MOCK_LLM_CHUNK_DELAY_MS=100
} > backend/.env
printf 'BFF_SERVICE_TOKEN=%s\nAUTH_SECRET=%s\nSESSION_ENCRYPTION_KEY=%s\n' \
  "$bff_token" "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > web/.env.local
