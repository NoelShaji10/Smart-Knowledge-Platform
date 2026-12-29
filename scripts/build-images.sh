#!/usr/bin/env bash
set -euo pipefail
for app in api-server collab-server workers web; do
  target=service
  if [[ "$app" == web ]]; then target=web; fi
  docker build --target "$target" --build-arg "APP=$app" \
    --build-arg "NEXT_PUBLIC_COLLAB_URL=${NEXT_PUBLIC_COLLAB_URL:-https://alpha.invalid}" \
    -t "skp-local/$app:a11" .
  docker image inspect "skp-local/$app:a11" --format '{{.Id}} {{.Config.User}} {{.Size}}'
done
