#!/usr/bin/env bash
# Invoked only by the production job. Never transfer a release to a preview-only service.
set -euo pipefail
umask 077
id="$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
[[ "$id" =~ ^[a-f0-9]{40}-[0-9]+-[0-9]+$ && "$SITE_URL" =~ ^https://[a-z0-9.-]+$ ]] || exit 1
[[ "$DEPLOY_PORT" =~ ^[0-9]+$ && "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]*$ && "$DEPLOY_HOST" =~ ^[a-zA-Z0-9.:-]+$ ]] || exit 1
[[ -n "$SSH_KEY" && -n "$HOST_KEYS" ]] || exit 1
temp=$(mktemp -d "$RUNNER_TEMP/forkpath-ssh.XXXXXXXX")
key="$temp/key"
hosts="$temp/hosts"
remote() {
  ssh -nT -i "$key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o ConnectTimeout=20 -o ServerAliveInterval=15 -o UserKnownHostsFile="$hosts" \
    -p "$DEPLOY_PORT" "$DEPLOY_USER@$DEPLOY_HOST" "$@"
}
public_probe() {
  bash scripts/check-health.sh "$SITE_URL" "$1" || return 1
  local status
  status=$(curl --max-time 20 -fsS -o "$temp/sitemap" -w '%{http_code}' "$SITE_URL/sitemap.xml") || return 1
  [[ "$status" == 200 ]] && grep -q '<urlset ' "$temp/sitemap" && grep -q '</urlset>' "$temp/sitemap"
}
pending=no
finish() {
  local result=$? report old
  trap - EXIT HUP INT TERM
  if [[ "$pending" != no ]]; then
    result=1
    echo "Reconciling unconfirmed release $id ($pending)." >&2
    if report=$(remote "$pending $id"); then
      printf '%s\n' "$report" >&2
      if [[ "$report" =~ Restored\ and\ verified\ local\ release\ ([0-9a-f]{40}-[0-9]+-[0-9]+) ]]; then
        old=${BASH_REMATCH[1]}
        if public_probe "$old"; then
          echo 'Previous release verified publicly.' >&2
        else
          echo 'Previous release restored locally; public checks are still failing.' >&2
        fi
      fi
    else
      echo "Rollback did not complete. Inspect current and .pending-activation for $id." >&2
    fi
  fi
  rm -f -- "$key" "$hosts" "$temp/sitemap"
  rmdir "$temp"
  exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
printf '%s\n' "$SSH_KEY" > "$key"
printf '%s\n' "$HOST_KEYS" > "$hosts"
unset SSH_KEY HOST_KEYS
remote check
remote "prepare $id"
# SSH can return 255 even after the server switched versions. Record intent first.
pending=abort
remote "begin $id"
pending=rollback
public_probe "$id" || exit 1
remote "confirm $id"
pending=no
echo "Public health, release fingerprint and sitemap confirmed for $id."
