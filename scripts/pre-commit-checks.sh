#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

if ! command -v node >/dev/null 2>&1; then
  # engines.node in agentd/package.json is the single source for the Node version.
  node_pin="$(sed -n 's/.*"node": *"\([0-9.]*\)".*/\1/p' agentd/package.json | head -1)"
  echo "❌ pre-commit: 'node' is required. Install Node.js ${node_pin:-from agentd/package.json engines.node}." >&2
  exit 127
fi

exec "$ROOT/scripts/check-agentd-lint-snapshot.sh" --index
