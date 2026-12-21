#!/usr/bin/env bash
# Install a root-owned copy as the SSH key's forced command. Never execute a
# command or accept an archive supplied by the SSH client.
set -euo pipefail
umask 027
export PATH=/usr/bin:/bin LC_ALL=C GIT_TERMINAL_PROMPT=0
export HOME=/var/lib/forkpath-deploy/build
root=/srv/forkpath/releases
repo=https://github.com/forkpath/forkpath.git
request=${SSH_ORIGINAL_COMMAND:-}
if [[ "$request" == check ]]; then
  cd "$root/current"
  bash scripts/check-target.sh
  [[ -w "$root" && -r /srv/forkpath/shared/.env && -w "$HOME" ]]
  sudo -n -l -u forkpath /usr/local/libexec/forkpath-db "$(basename "$(pwd -P)")" >/dev/null
  echo 'Production target verified.'
  exit 0
fi
if [[ ! "$request" =~ ^(prepare|begin|confirm|abort|rollback)\ ([a-f0-9]{40}-[1-9][0-9]*-[1-9][0-9]*)$ ]]; then
  echo 'Invalid deployment request' >&2
  exit 64
fi
op=${BASH_REMATCH[1]}
id=${BASH_REMATCH[2]}
sha=${id%%-*}
dest=$root/$id
require_main() {
  if [[ "$1" != "$sha" ]]; then
    echo 'Refusing deployment because main no longer matches this commit.' >&2
    exit 1
  fi
}
if [[ "$op" == prepare ]]; then
  work=$(mktemp -d)
  trap 'rm -rf -- "$work"' EXIT
  git init --quiet --bare "$work"
  timeout 120 git -C "$work" fetch --quiet --no-tags --depth=1 "$repo" refs/heads/main
  require_main "$(git -C "$work" rev-parse --verify 'FETCH_HEAD^{commit}')"
  mkdir "$dest"
  cd "$dest"
  git -C "$work" archive "$sha" | tar -xf -
  # SDK diagnostics may contain signed URLs. Keep the build log off public
  # Actions logs and outside both the public files and the served directory.
  log="$HOME/$id.log"
  (umask 077; : > "$log")
  if ! bash scripts/deploy.sh --prepare https://forkpath.com > "$log" 2>&1; then
    echo "Preparation failed. Inspect the private server log for $id." >&2
    exit 1
  fi
  touch .prepared
  echo "Prepared $id from main."
  exit 0
fi
[[ -d "$dest" && ! -L "$dest" && -f "$dest/.prepared" ]]
cd "$dest"
if [[ "$op" == begin ]]; then
  # A newer commit might have landed during the build. Recovery must still
  # work if GitHub is unavailable or the branch has advanced.
  head=$(timeout 30 git ls-remote --exit-code "$repo" refs/heads/main)
  require_main "${head%%[[:space:]]*}"
fi
exec bash scripts/activate.sh "$op"
