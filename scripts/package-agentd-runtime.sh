#!/usr/bin/env bash
set -euo pipefail

# Build a standalone picky-agentd runtime directory for bundling inside Picky.app.
#
# The packaged runtime intentionally depends on a user-provided `node` executable
# but does not require pnpm, tsx, TypeScript, or the agentd source tree at app
# launch time. pnpm is only required on the packager/developer machine.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENTD_DIR="${ROOT_DIR}/agentd"
BUILD_ROOT="${PICKY_PACKAGE_BUILD_DIR:-${ROOT_DIR}/build/package}"
RUNTIME_DIR="${PICKY_AGENTD_RUNTIME_DIR:-${BUILD_ROOT}/agentd-runtime}"
PNPM_BIN="${PICKY_PNPM_BIN:-pnpm}"
NODE_BIN="${PICKY_NODE_BIN:-node}"
PROVIDER_SOURCE="${PICKY_ASYNC_PROVIDER_SOURCE_DIR:-${AGENTD_DIR}/vendor/async-task-providers}"
PROVIDER_LOCK="${ROOT_DIR}/agentd/async-task-providers.lock.json"
PROVIDER_DEPS="${ROOT_DIR}/agentd/async-task-provider-deps"

if [[ ! -f "${AGENTD_DIR}/package.json" ]]; then
  echo "❌ agentd/package.json not found. Run this script from the Picky repository." >&2
  exit 1
fi

if ! command -v "${PNPM_BIN}" >/dev/null 2>&1; then
  echo "❌ ${PNPM_BIN} not found. Install pnpm to package picky-agentd." >&2
  exit 1
fi

mkdir -p "$(dirname "${RUNTIME_DIR}")"
rm -rf "${RUNTIME_DIR}"

if [[ "${PICKY_AGENTD_SKIP_INSTALL:-0}" != "1" ]]; then
  echo "📦 Installing agentd workspace dependencies..."
  "${PNPM_BIN}" --dir "${ROOT_DIR}" install --frozen-lockfile
fi

echo "🛠️  Building picky-agentd TypeScript..."
"${PNPM_BIN}" --dir "${AGENTD_DIR}" run build

echo "📦 Creating production agentd runtime at ${RUNTIME_DIR}..."
(
  cd "${ROOT_DIR}"
  "${PNPM_BIN}" --filter picky-agentd deploy --prod --legacy "${RUNTIME_DIR}"
)

# Copy only locally qualified, content-pinned packed providers. Install their
# transitive dependencies in a separate capsule to keep agentd's Zod 3 intact.
# Never install packages or extensions into the user's global Pi agent directory.
PICKY_ASYNC_PROVIDER_PREINSTALL_ONLY=1 "${NODE_BIN}" "${ROOT_DIR}/scripts/install-async-task-providers.mjs" \
  "${RUNTIME_DIR}" "${PROVIDER_SOURCE}" "${PROVIDER_LOCK}" "${PROVIDER_DEPS}"
"${PNPM_BIN}" --dir "${RUNTIME_DIR}/async-task-providers" install --ignore-workspace --prod --frozen-lockfile --ignore-scripts
PICKY_ASYNC_PROVIDER_VERIFY_ONLY=1 "${NODE_BIN}" "${ROOT_DIR}/scripts/install-async-task-providers.mjs" \
  "${RUNTIME_DIR}" "${PROVIDER_SOURCE}" "${PROVIDER_LOCK}" "${PROVIDER_DEPS}"
rm -rf "${RUNTIME_DIR}/vendor/async-task-providers" "${RUNTIME_DIR}/async-task-provider-deps"

# Keep the bundle focused on files needed by `node dist/index.js` and the bundled `picky` CLI.
rm -rf \
  "${RUNTIME_DIR}/src" \
  "${RUNTIME_DIR}/web" \
  "${RUNTIME_DIR}/tsconfig.json" \
  "${RUNTIME_DIR}/node_modules/.bin" \
  "${RUNTIME_DIR}/node_modules/.pnpm/node_modules"

if [[ -d "${RUNTIME_DIR}/dist" ]]; then
  find "${RUNTIME_DIR}/dist" -name "*.test.js" -type f -delete
  find "${RUNTIME_DIR}/dist" -name "__tests__" -type d -prune -exec rm -rf {} +
fi

# Picky is proprietary (LICENSE). `pnpm deploy` copies every package folder, so
# drop development-only sources that the runtime never loads, then minify the
# compiled agentd code. PICKY_SKIP_AGENTD_MINIFY=1 keeps readable dist for
# debugging a packaged build.
rm -rf \
  "${RUNTIME_DIR}/build" \
  "${RUNTIME_DIR}/lint" \
  "${RUNTIME_DIR}/scratch" \
  "${RUNTIME_DIR}/scripts" \
  "${RUNTIME_DIR}/vendor"
if [[ "${PICKY_SKIP_AGENTD_MINIFY:-0}" != "1" ]]; then
  "${NODE_BIN}" "${ROOT_DIR}/scripts/minify-agentd-dist.mjs" "${RUNTIME_DIR}"
fi

mkdir -p "${RUNTIME_DIR}/docs"
cp "${ROOT_DIR}/docs/user-manual.md" "${RUNTIME_DIR}/docs/user-manual.md"

# The package metadata is used by Node to preserve ESM mode (`type: module`).
# Remove development-only metadata so the bundled package is easier to inspect.
node - "${RUNTIME_DIR}/package.json" <<'NODE'
const fs = require('node:fs');
const path = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));
delete pkg.devDependencies;
delete pkg.scripts;
pkg.main = pkg.main || 'dist/index.js';
fs.writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
NODE

if [[ ! -f "${RUNTIME_DIR}/dist/index.js" ]]; then
  echo "❌ Packaged agentd runtime is missing dist/index.js: ${RUNTIME_DIR}" >&2
  exit 1
fi

if [[ ! -f "${RUNTIME_DIR}/dist/cli.js" ]]; then
  echo "❌ Packaged agentd runtime is missing dist/cli.js: ${RUNTIME_DIR}" >&2
  exit 1
fi

if [[ ! -d "${RUNTIME_DIR}/node_modules" ]]; then
  echo "❌ Packaged agentd runtime is missing node_modules: ${RUNTIME_DIR}" >&2
  exit 1
fi

# Remote access (docs/remote-pwa-implementation.md 6): the app launches
# dist/gateway/main.js only when the user turns remote access on, and the
# gateway serves the PWA from dist/web. A runtime without them would fail only
# at that moment, far from the build that dropped them.
for remote_file in dist/gateway/main.js dist/web/index.html dist/web/sw.js dist/web/manifest.webmanifest; do
  if [[ ! -f "${RUNTIME_DIR}/${remote_file}" ]]; then
    echo "❌ Packaged agentd runtime is missing ${remote_file}: ${RUNTIME_DIR}" >&2
    exit 1
  fi
done

# The Host (docs/multi-platform-plan.md section 6, step 2b) is the process the app launches
# (`node dist/host/index.js`); it starts the daemons. A runtime without it would only fail when the
# app first starts, far from the build that dropped it.
if [[ ! -f "${RUNTIME_DIR}/dist/host/index.js" ]]; then
  echo "❌ Packaged agentd runtime is missing dist/host/index.js: ${RUNTIME_DIR}" >&2
  exit 1
fi

# The Host's repository queries (docs/multi-platform-plan.md section 7, step 3a-3) run in a worker thread that starts the compiled
# `repository-worker.js` next to the Host's own module. Without it the first review query would fail, far from this build.
if [[ ! -f "${RUNTIME_DIR}/dist/host/repository/repository-worker.js" ]]; then
  echo "❌ Packaged agentd runtime is missing dist/host/repository/repository-worker.js: ${RUNTIME_DIR}" >&2
  exit 1
fi

# Main-agent Tasks (docs/picky-task-routing-plan.md): each worker is the bundled Pi CLI started with
# the compiled worker bridge, MCP, memory, Google, Vault, and inbox extensions. Missing any would only surface when the first Task starts.
for task_file in dist/runtime/task/worker-bridge.js dist/runtime/task/worker-mcp.js dist/runtime/task/worker-memory.js dist/runtime/task/worker-google.js dist/runtime/task/worker-vault.js dist/runtime/task/worker-inbox.js node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js; do
  if [[ ! -f "${RUNTIME_DIR}/${task_file}" ]]; then
    echo "❌ Packaged agentd runtime is missing ${task_file}: ${RUNTIME_DIR}" >&2
    exit 1
  fi
done

node --check "${RUNTIME_DIR}/dist/index.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/cli.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/gateway/main.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/host/index.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/runtime/task/worker-bridge.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/runtime/task/worker-mcp.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/runtime/task/worker-memory.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/runtime/task/worker-google.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/runtime/task/worker-vault.js" >/dev/null
node --check "${RUNTIME_DIR}/dist/runtime/task/worker-inbox.js" >/dev/null

cat <<EOF
✅ picky-agentd runtime is ready.

Runtime: ${RUNTIME_DIR}
Entry: ${RUNTIME_DIR}/dist/index.js
CLI: ${RUNTIME_DIR}/dist/cli.js
Launch: node "${RUNTIME_DIR}/dist/index.js"
EOF
