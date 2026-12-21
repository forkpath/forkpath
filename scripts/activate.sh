#!/usr/bin/env bash
# The server and CI use the same activation protocol. The marker survives an
# interrupted SSH connection until the matching candidate is confirmed or reverted.
set -euo pipefail
umask 077
fail() { printf 'Forkpath activation: %s\n' "$*" >&2; exit 1; }
mode=${1:-local}
release=$(pwd -P)
releases=$(dirname "$release")
id=${release##*/}
valid_id() { [[ "$1" =~ ^[a-f0-9]{40}-[0-9]+-[0-9]+$ ]]; }
[[ "${releases##*/}" == releases && -d dist ]] && valid_id "$id" || fail 'invalid release directory'
current="$releases/current"
pending="$releases/.pending-activation"
lock="$releases/.activation-lock"
waited=0
while ! mkdir "$lock" 2>/dev/null; do
  [[ "$mode" == abort && -d "$lock" && "$waited" -lt 60 ]] || fail 'activation lock unavailable'
  sleep 1
  waited=$((waited+1))
done
trap 'rmdir "$lock"' EXIT
if [[ "$mode" == abort ]]; then
  # A recovery connection can arrive before the original SSH command.
  # Make a delayed begin for this release ineligible under the same lock.
  mkdir -p .activation-cancelled
  if [[ ! -e "$pending" && ! -L "$pending" ]]; then
    echo 'No pending activation to restore.'
    exit 0
  fi
  mode=rollback
fi
case "$mode" in
  local|begin)
    [[ "$mode" != begin || ! -d .activation-cancelled ]] || fail 'cancelled activation'
    [[ ! -e "$pending" && ! -L "$pending" ]] || fail 'resolve pending activation first'
    bash scripts/check-target.sh
    ;;
  confirm|rollback)
    [[ -f "$pending" && ! -L "$pending" ]] || fail 'no pending activation'
    read -r candidate previous < "$pending"
    [[ "$candidate" == "$id" ]] || fail 'a different activation is pending'
    ;;
  *) fail 'expected local, begin, confirm, rollback or abort' ;;
esac

active_path() {
  [[ -L "$current" ]] && (cd "$current" && pwd -P)
}
validate_previous() {
  if [[ "$previous" == - ]]; then return 0; fi
  valid_id "$previous" && [[ "$previous" != "$id" && -d "$releases/$previous/dist" && ! -L "$releases/$previous" ]] || fail 'invalid previous release'
  (cd "$releases/$previous" && bash "$release/scripts/runtime.sh" check) || fail 'invalid previous runtime'
}
swap() {
  node --input-type=module - "$releases" "$1" <<'NODE'
import {symlinkSync,renameSync} from 'node:fs'
const [, ,releases,release]=process.argv
const link=releases+'/.activate-'+process.pid
symlinkSync(release,link)
renameSync(link,releases+'/current')
NODE
}
probe() {
  bash scripts/check-health.sh http://127.0.0.1:3000 "$1" || return 1
  curl --max-time 15 -fsS http://127.0.0.1:3000/ | grep -F '<html' > /dev/null || return 1
  curl --max-time 15 -fsS http://127.0.0.1:3000/console | grep -F 'noindex' > /dev/null || return 1
}
require_current() {
  [[ "$(active_path)" == "$release" ]] || fail 'current changed; refusing to modify a different release'
}
recover() {
  require_current
  if [[ "$previous" == - ]]; then
    sudo -n systemctl stop forkpath.service || fail 'Recovery failed while stopping first release'
    require_current
    unlink "$current"
    echo 'Failed first release stopped. No prior release.'
  else
    swap "$releases/$previous" || fail 'Recovery failed while restoring link'
    sudo -n systemctl restart forkpath.service && probe "$previous" || fail 'Recovery failed during previous release restart or health check'
    echo "Restored and verified local release $previous"
  fi
  unlink "$pending"
}
if [[ "$mode" == rollback ]]; then
  validate_previous
  if [[ "$previous" != - ]]; then export PATH="$releases/$previous/.runtime/bin:$PATH"; fi
  recover
  exit 0
fi
bash scripts/runtime.sh check
export PATH="$release/.runtime/bin:$PATH"
if [[ "$mode" == confirm ]]; then
  require_current
  probe "$id" || fail 'local recheck failed'
  unlink "$pending"
  exit 0
fi
previous=-
if [[ -L "$current" || -e "$current" ]]; then
  path=$(active_path) || fail 'invalid current link'
  [[ "$(dirname "$path")" == "$releases" ]] || fail 'current points outside releases'
  previous=${path##*/}
fi
validate_previous
printf '%s %s\n' "$id" "$previous" > "$pending"
if ! swap "$release"; then
  fail 'switch failed; inspect current and pending activation'
fi
if ! sudo -n systemctl restart forkpath.service || ! probe "$id"; then
  recover
  exit 1
fi
if [[ "$mode" == local ]]; then unlink "$pending"; fi
