#!/usr/bin/env bash
set -Eeuo pipefail
umask 027
root=/srv/forkpath
release=$(pwd -P)
bash scripts/check-target.sh
[[ "$(dirname "$release")" == "$root/releases" && "${release##*/}" =~ ^[a-f0-9]{40}-[0-9]+-[0-9]+$ ]] || exit 1
[[ -r "$root/shared/.env" && -w "$root/releases" ]] || exit 1
if [[ ! -w "$root/shared/data" ]]; then
  sudo -n -l -u forkpath /usr/local/libexec/forkpath-db "${release##*/}" >/dev/null
fi
[[ ! -e "$root/releases/.pending-activation" && ! -d "$root/releases/.activation-lock" ]] || {
  echo 'Pending activation must be resolved first' >&2
  exit 1
}
bash scripts/runtime.sh bind
export PATH="$release/.runtime/bin:$PATH"
node --env-file="$root/shared/.env" scripts/preflight.mjs
if [[ $# != 0 ]]; then
  [[ $# == 2 && "$1" == --prepare ]] || exit 1
  node --env-file="$root/shared/.env" -e 'if (process.env.SITE_URL !== process.argv[1]) throw Error("Public verification origin mismatch")' "$2"
fi
ln -s "$root/shared/.env" .env
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
bash scripts/check-target.sh
pnpm cdn:sync
pnpm check:cdn
if [[ -w "$root/shared/data" ]]; then
  if [[ -f "$root/shared/data/site.sqlite" ]]; then pnpm db backup; fi
  pnpm db init
else
  sudo -n -H -u forkpath /usr/local/libexec/forkpath-db "${release##*/}"
fi
if [[ $# == 0 ]]; then bash scripts/activate.sh; fi
