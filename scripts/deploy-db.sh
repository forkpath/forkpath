#!/usr/bin/env bash
# Run via sudo as the app owner so the 0600 database never changes hands.
set -euo pipefail
umask 077
[[ $# == 1 && "$1" =~ ^[a-f0-9]{40}-[1-9][0-9]*-[1-9][0-9]*$ ]] || exit 64
dir=/srv/forkpath/releases/$1
cd "$dir"
[[ "$(pwd -P)" == "$dir" && $(id -un) == forkpath ]] || exit 1
db() {
  .runtime/bin/node --env-file=/srv/forkpath/shared/.env --import tsx scripts/db.ts "$1"
}
if [[ -f /srv/forkpath/shared/data/site.sqlite ]]; then db backup; fi
db init
