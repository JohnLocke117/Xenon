#!/usr/bin/env bash
set -euo pipefail

component="$1"
repository="ghcr.io/$(printf '%s' "$REPOSITORY" | tr '[:upper:]' '[:lower:]')-$component"
image="$repository:sha-$COMMIT_SHA"
echo "$GH_TOKEN" | docker login ghcr.io -u "$ACTOR" --password-stdin

inspection=$(docker buildx imagetools inspect "$image" 2>&1) && exists=true || exists=false
if [[ "$exists" == true ]]; then
  docker pull "$image"
  built=$(docker image inspect "xenon-$component:candidate" --format '{{.Id}}')
  existing=$(docker image inspect "$image" --format '{{.Id}}')
  if [[ "$built" != "$existing" ]]; then
    echo "Candidate tag already refers to a different image: $image" >&2
    exit 1
  fi
else
  if ! printf '%s\n' "$inspection" | grep -Eqi 'not found|manifest unknown'; then
    echo "Unable to check candidate tag: $inspection" >&2
    exit 1
  fi
  docker tag "xenon-$component:candidate" "$image"
  docker push "$image"
fi
# Record the registry's top-level manifest digest, which Release verifies.
digest=$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$image")
if [[ ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "Invalid registry digest for $image" >&2
  exit 1
fi
printf '%s@%s\n' "$repository" "$digest" > "candidate-$component.txt"
