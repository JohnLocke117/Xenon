#!/usr/bin/env bash
set -euo pipefail

component="$1"
image="ghcr.io/${REPOSITORY,,}-$component:sha-$COMMIT_SHA"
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
  if [[ "${inspection,,}" != *"not found"* && "${inspection,,}" != *"manifest unknown"* ]]; then
    echo "Unable to check candidate tag: $inspection" >&2
    exit 1
  fi
  docker tag "xenon-$component:candidate" "$image"
  docker push "$image"
fi
docker image inspect "$image" --format '{{index .RepoDigests 0}}' > "candidate-$component.txt"
