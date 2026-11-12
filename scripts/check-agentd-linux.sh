#!/usr/bin/env bash
# Runs agentd's typecheck and tests on Linux inside a throwaway Docker container
# (docs/multi-platform-plan.md, step 0). It answers one question: does agentd
# still work where Picky.app does not exist?
#
#   scripts/check-agentd-linux.sh                 # typecheck + the full test:ci suite
#   scripts/check-agentd-linux.sh src/platform    # typecheck + `vitest run <args>`
#
# The container receives a copy of this checkout's source files (tracked and
# untracked, minus ignored paths and the separate picky-day/picky-backend roots)
# and installs its own Linux node_modules. Nothing is written into this
# checkout except the log under build/linux-check/. Requires Docker (OrbStack or
# Docker Desktop) and network access for the image and the npm registry.
#
# Environment:
#   PICKY_LINUX_NODE_IMAGE  Override the image (default: node:<engines.node>-bookworm)
#   PICKY_LINUX_CPUS        CPU limit for the container (default: 4)
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "❌ docker is required (OrbStack or Docker Desktop)." >&2
  exit 127
fi
if ! docker info >/dev/null 2>&1; then
  echo "❌ the Docker daemon is not running." >&2
  exit 69
fi

# shellcheck source=scripts/lib/node-pin.sh
. "$ROOT/scripts/lib/node-pin.sh"
node_version="$(picky_pinned_node_version agentd/package.json)"
pnpm_version="$(sed -n 's/.*"packageManager": *"pnpm@\([0-9.]*\)".*/\1/p' package.json | head -1)"
if [ -z "$node_version" ] || [ -z "$pnpm_version" ]; then
  echo "❌ could not read engines.node from agentd/package.json or packageManager from package.json." >&2
  exit 65
fi
image="${PICKY_LINUX_NODE_IMAGE:-node:${node_version}-bookworm}"
cpus="${PICKY_LINUX_CPUS:-4}"

log_dir="$ROOT/build/linux-check"
mkdir -p "$log_dir"
log="$log_dir/agentd-linux-$(date +%Y%m%d-%H%M%S).log"

file_list="$(mktemp "${TMPDIR:-/tmp}/picky-linux-files.XXXXXX")"
trap 'rm -f "$file_list"' EXIT
git ls-files -co --exclude-standard -z \
  | while IFS= read -r -d '' file; do
      case "$file" in picky-day/*|picky-backend/*) continue ;; esac
      [ -f "$file" ] && printf '%s\0' "$file"
    done > "$file_list"

if [ "$#" -gt 0 ]; then
  test_command="pnpm --dir agentd exec vitest run $(printf '%q ' "$@")"
else
  test_command="pnpm --dir agentd run test:ci"
fi

echo "▶ agentd on Linux: $image, $cpus CPUs"
echo "  log: ${log#"$ROOT"/}"

set +e
# COPYFILE_DISABLE and --no-mac-metadata keep macOS tar from adding ._ files
# and extended attributes that GNU tar would warn about.
COPYFILE_DISABLE=1 tar --no-mac-metadata --null -T "$file_list" -cf - \
  | docker run --rm -i --cpus "$cpus" --user node --workdir /home/node \
      -e CI=1 -e PICKY_LINUX_TEST_COMMAND="$test_command" -e PICKY_PNPM_VERSION="$pnpm_version" \
      "$image" bash -c '
        set -euo pipefail
        mkdir -p work && tar --warning=no-unknown-keyword -xf - -C work
        cd work
        echo "node $(node --version) on $(uname -sm)"
        npm install --global --prefix "$HOME/.local" "pnpm@$PICKY_PNPM_VERSION" >/dev/null
        export PATH="$HOME/.local/bin:$PATH"
        pnpm install --frozen-lockfile --reporter=append-only 2>&1 | tail -5
        echo "▶ typecheck"
        pnpm --dir agentd run typecheck
        echo "▶ tests: $PICKY_LINUX_TEST_COMMAND"
        eval "$PICKY_LINUX_TEST_COMMAND"
      ' 2>&1 | tee "$log"
status=${PIPESTATUS[1]}
set -e

if [ "$status" -eq 0 ]; then
  echo "✅ agentd typecheck and tests passed on Linux."
else
  echo "❌ agentd failed on Linux (exit $status). See ${log#"$ROOT"/}." >&2
fi
exit "$status"
