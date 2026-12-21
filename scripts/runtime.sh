#!/usr/bin/env bash
# Run "export" from a trusted checkout as the runtime administrator.
# "bind" and "check" run as the unprivileged release owner.
set -euo pipefail

fail() {
  echo "Forkpath runtime: $*" >&2
  exit 1
}

validate_runtime() {
  local dir="$1" version manager
  [[ -x "$dir/bin/node" && -x "$dir/bin/pnpm" ]] || fail 'missing node or pnpm executable'
  version=$("$dir/bin/node" --version)
  [[ "$version" =~ ^v24\.([0-9]+)\.[0-9]+$ ]] && (( BASH_REMATCH[1] >= 14 )) || fail "expected Node 24.14+, got $version"
  manager=$("$dir/bin/node" -p "require('./package.json').packageManager")
  [[ "$manager" =~ ^pnpm@[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'invalid packageManager'
  # Check the installed distribution directly. A pnpm shim can auto-select a different version.
  [[ "$manager" == "pnpm@$("$dir/bin/node" -p 'require(process.argv[1]).version' "$dir/lib/node_modules/pnpm/package.json")" ]] ||
    fail "expected $manager in the selected prefix"
  [[ "$manager" == "pnpm@$(PATH="$dir/bin:$PATH" "$dir/bin/pnpm" --version)" ]] || fail 'unexpected pnpm executable'
}

case "${1:-}" in
  export)
    # Only copy the selected binaries and pnpm distribution, never the administrator's home or npm credentials.
    umask 022
    parent=${2:?Usage: bash scripts/runtime.sh export /srv/forkpath/runtimes}
    prefix=$(node -p 'require("node:path").dirname(require("node:path").dirname(process.execPath))')
    validate_runtime "$prefix"
    [[ -f "$prefix/lib/node_modules/pnpm/bin/pnpm.cjs" ]] || fail 'install pnpm in the selected Node prefix'
    name="node-$(node --version)-$(node -p "require('./package.json').packageManager")"
    mkdir -p "$parent"
    parent=$(cd "$parent" && pwd -P)
    dest="$parent/$name"
    [[ ! -e "$dest" && ! -L "$dest" ]] || fail "refusing to replace $dest"
    stage=$(mktemp -d "$parent/.runtime.XXXXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    mkdir -p "$stage/bin" "$stage/lib/node_modules"
    install -m 0755 "$prefix/bin/node" "$stage/bin/node"
    cp -R "$prefix/lib/node_modules/pnpm" "$stage/lib/node_modules/pnpm"
    ln -s ../lib/node_modules/pnpm/bin/pnpm.cjs "$stage/bin/pnpm"
    chmod 0755 "$stage"
    validate_runtime "$stage"
    # Publish a complete directory, leave an existing default and all bound releases untouched.
    node -e 'require("node:fs").renameSync(process.argv[1],process.argv[2])' "$stage" "$dest"
    trap - EXIT
    if [[ ! -e "$parent/default" && ! -L "$parent/default" ]]; then ln -s "$name" "$parent/default"; fi
    echo "$dest"
    ;;
  bind|check)
    [[ "$(basename "$(dirname "$(pwd -P)")")" == releases ]] || fail 'run from a release directory'
    parent=$(cd ../../runtimes && pwd -P)
    if [[ "$1" == bind ]]; then
      [[ ! -e .runtime && ! -L .runtime ]] || fail 'release already has a runtime'
      target="$parent/default"
    else
      [[ -L .runtime ]] || fail 'release has no pinned runtime'
      target=.runtime
    fi
    runtime=$(cd "$target" && pwd -P)
    [[ "$(dirname "$runtime")" == "$parent" ]] || fail 'runtime is outside the managed directory'
    validate_runtime "$runtime"
    if [[ "$1" == bind ]]; then ln -s "$runtime" .runtime; fi
    ;;
  *) fail 'expected export, bind or check' ;;
esac
