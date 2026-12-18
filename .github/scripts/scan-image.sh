#!/usr/bin/env bash
set -euo pipefail

image="${1:?Pass the local image tag to scan}"
# Aqua Security Trivy 0.76.2, pinned to the multi-platform image digest.
scanner='aquasec/trivy@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb'
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/cache"
docker image save --output "$scratch/image.tar" "$image"

scan() {
  docker run --rm --user "$(id -u):$(id -g)" \
    --volume "$scratch/image.tar:/scan/image.tar:ro" \
    --volume "$scratch/cache:/scan/cache" \
    "$scanner" image --cache-dir /scan/cache --input /scan/image.tar \
    --scanners vuln --format table "$@"
}

scan --exit-code 0
scan --skip-db-update --severity CRITICAL --exit-code 1
