#!/usr/bin/env bash
# Check the actual release, not just a healthy process listening on the same port.
set -euo pipefail
origin=${1:?Expected an origin}
release=${2:?Expected the release directory name}
[[ "$release" =~ ^[a-f0-9]{40}-[0-9]+-[0-9]+$ ]] || { echo 'Invalid release identifier' >&2; exit 1; }
expected=$(printf '%s' "$release" | sha256sum | cut -d' ' -f1)
headers=$(curl --retry 6 --retry-delay 1 --retry-connrefused --max-time 12 -fsS -D - -o /dev/null "$origin/healthz")
# curl may also print earlier attempts or a proxy response. Inspect only the final block.
if ! printf '%s\n' "$headers" | tr -d '\r' | awk -v expected="$expected" '
  /^HTTP\// { status = $2; count = 0; version = "" }
  tolower($1) == "x-forkpath-release:" { count++; version = $2 }
  END { exit !(status == 200 && count == 1 && version == expected) }
'; then
  echo 'Health check did not return the expected Forkpath release' >&2
  exit 1
fi
