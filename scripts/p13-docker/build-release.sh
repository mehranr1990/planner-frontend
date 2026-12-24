#!/usr/bin/env bash
# Build a new web image that keeps the previous release's hashed /_next/static files.
# Usage: scripts/p13-docker/build-release.sh <new-tag> <previous-image-or-container> [extra docker build args...]
# <previous> is an image tag, or the NAME of a running container (its image is used).
set -euo pipefail
new="${1:?usage: build-release.sh <new-tag> <previous-image-or-container> [docker build args...]}"
prev="${2:?previous image tag or container name required}"
shift 2
if docker container inspect "$prev" >/dev/null 2>&1; then
  prev="$(docker container inspect --format '{{.Config.Image}}' "$prev")"
  echo "previous image resolved from container: $prev"
fi
docker image inspect "$prev" >/dev/null 2>&1 || { echo "previous image not found locally: $prev" >&2; exit 1; }
cd "$(dirname "$0")/../.."
DOCKER_BUILDKIT=1 docker build --build-arg "PREVIOUS_IMAGE=$prev" -t "$new" "$@" .
