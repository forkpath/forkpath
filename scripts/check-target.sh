#!/usr/bin/env bash
# Read-only. Run before uploading any public objects, even on the first deployment.
set -euo pipefail
fail() {
  printf 'Forkpath target: %s\n' "$*" >&2
  exit 1
}
property() {
  systemctl show forkpath.service --property="$1" --value
}
[[ "$(property LoadState)" == loaded ]] || fail 'unit not loaded'
[[ "$(property NeedDaemonReload)" == no ]] || fail 'unit has unapplied changes'
dropins=$(property DropInPaths) || fail 'cannot inspect unit settings'
[[ "$dropins" != *10-loopback-preview.conf* ]] || fail 'private preview is active'
[[ "$(property User)" == forkpath && "$(property Group)" == forkpath ]] || fail 'unexpected service identity'
# The deployed unit loads .env through Node. Additional systemd files or
# conflicting process overrides would change the effective preview listener.
files=$(property EnvironmentFiles) || fail 'cannot inspect environment sources'
[[ -z "$files" ]] || fail 'unexpected systemd environment file'
settings=$(property Environment) || fail 'cannot inspect the service environment'
# Never log other service variables or evaluate systemctl output as shell.
# Match whole variable names, so e.g. MAIL_HOST does not affect this check.
read -r -a tokens <<< "$settings"
for setting in "${tokens[@]}"; do
  case "$setting" in
    HOST=127.0.0.1|PORT=3000) ;;
    HOST=*|PORT=*|'"HOST='*|'"PORT='*) fail 'unexpected listener override' ;;
  esac
done
sudo -n -l systemctl restart forkpath.service >/dev/null 2>&1 || fail 'missing permission to restart forkpath.service'
if [[ ! -L /srv/forkpath/releases/current ]]; then
  sudo -n -l systemctl stop forkpath.service >/dev/null 2>&1 || fail 'first release requires permission to stop forkpath.service'
fi
