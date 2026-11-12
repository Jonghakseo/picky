#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

if ! command -v node >/dev/null 2>&1; then
  # shellcheck source=scripts/lib/node-pin.sh
  . "$ROOT/scripts/lib/node-pin.sh"
  node_pin="$(picky_pinned_node_version agentd/package.json)"
  echo "❌ pre-commit: 'node' is required. Install Node.js ${node_pin:-from agentd/package.json engines.node}." >&2
  exit 127
fi

exec "$ROOT/scripts/check-agentd-lint-snapshot.sh" --index
