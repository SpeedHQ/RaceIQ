#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
data=/tmp/raceiq-promo-test-data
if command -v cygpath >/dev/null; then
  # Recordings are stored in the database as /tmp/..., which Windows resolves from the root of the repo's drive.
  data="$(cygpath -m "$repo" | cut -c1-2)/tmp/raceiq-promo-test-data"
fi
home="$repo/tmp/promo/work/home"
bun="$(command -v bun)"
cache="${XDG_CACHE_HOME:-$HOME/.cache}"

if [ ! -d "$data" ]; then
  unpacked="$(mktemp -d)"
  zstd -dc "$here/../demo-data/demo-data.tar.zst" | tar -xf - -C "$unpacked"
  mkdir -p "$(dirname "$data")"
  mv "$unpacked/raceiq-promo-test-data" "$data"
  mkdir -p "$(dirname "$home")"
  [ -d "$home" ] || mv "$unpacked/home" "$home"
fi

trap 'kill $(jobs -p) 2>/dev/null' EXIT
node "$here/replies.mjs" &
(cd "$repo" && XDG_CACHE_HOME="$cache" HOME="$home" SERVER_PORT=3917 UDP_PORT=15917 DATA_DIR="$data" exec "$bun" --env-file=.env.development run apps/backend/src/index.ts) &
(cd "$repo/apps/client" && SERVER_PORT=3917 PROXY_TARGET=http://127.0.0.1:3917 exec "$bun" run dev -- --host 127.0.0.1 --port 5917) &
wait
