#!/usr/bin/env bash
# Checks the background Host's LaunchAgent inside a built Picky.app:
#   scripts/check-host-launch-agent.sh <Picky.app> [--require-program]
#
# Always: the plist is at Contents/Library/LaunchAgents and has the keys and
# values of docs/host-background-mode.md, section U3.
# With --require-program (a packaged app): its BundleProgram is in the bundle,
# executable, signed, and would start the bundled Host entry point.
# Xcode builds alone carry the plist but not the program, which
# scripts/package-signed-app.sh adds.
set -euo pipefail

APP="${1:?usage: $0 <Picky.app> [--require-program]}"
REQUIRE_PROGRAM="${2:-}"
LABEL="com.jonghakseo.picky.host"
PLIST="${APP}/Contents/Library/LaunchAgents/${LABEL}.plist"
failures=0

fail() {
  echo "❌ $*" >&2
  failures=$((failures + 1))
}

value() {
  /usr/bin/plutil -extract "$1" raw -o - "${PLIST}" 2>/dev/null || echo "<missing>"
}

expect() {
  local key="$1" expected="$2" actual
  actual="$(value "${key}")"
  if [[ "${actual}" != "${expected}" ]]; then
    fail "${key} is ${actual}, expected ${expected}"
  fi
}

if [[ ! -f "${PLIST}" ]]; then
  echo "❌ LaunchAgent plist missing at ${PLIST}" >&2
  exit 1
fi
/usr/bin/plutil -lint "${PLIST}" >/dev/null || fail "plist does not parse"

expect Label "${LABEL}"
expect BundleProgram "Contents/Helpers/picky-host"
expect RunAtLoad true
expect KeepAlive.SuccessfulExit false
expect AbandonProcessGroup true
expect ProcessType Interactive
expect EnvironmentVariables.PICKY_HOST_LIFETIME background
expect StandardOutPath /dev/null
expect StandardErrorPath /dev/null

if [[ "${REQUIRE_PROGRAM}" == "--require-program" ]]; then
  PROGRAM="${APP}/$(value BundleProgram)"
  if [[ ! -x "${PROGRAM}" ]]; then
    fail "BundleProgram ${PROGRAM} is missing or not executable"
  else
    /usr/bin/codesign --verify --strict "${PROGRAM}" || fail "BundleProgram is not validly signed"
    # The program must run on every macOS the app supports.
    app_min="$(/usr/bin/plutil -extract LSMinimumSystemVersion raw -o - "${APP}/Contents/Info.plist" 2>/dev/null || true)"
    program_min="$(/usr/bin/xcrun vtool -show-build "${PROGRAM}" 2>/dev/null | /usr/bin/awk '$1 == "minos" { print $2; exit }' || true)"
    if [[ -n "${app_min}" ]]; then
      lowest="$(printf '%s\n%s\n' "${app_min}" "${program_min:-999}" | /usr/bin/sort -V | /usr/bin/head -n 1)"
      [[ "${program_min}" == "${lowest}" || "${program_min}" == "${app_min}" ]] \
        || fail "BundleProgram needs macOS ${program_min:-unknown}, the app supports ${app_min}"
    fi
    # An empty support folder: the build Mac's own runtime copy must not decide what the bundle would run.
    empty_support="$(mktemp -d)"
    dry_run="$(PICKY_APP_SUPPORT_DIR="${empty_support}" PICKY_HOST_LAUNCHER_DRY_RUN=1 "${PROGRAM}" 2>&1 || true)"
    rm -rf "${empty_support}"
    resources="$(cd "${APP}/Contents/Resources" && pwd -P)"
    grep -qx "entry=${resources}/agentd/dist/host/index.js" <<<"${dry_run}" \
      || fail "BundleProgram would not start the bundled Host: ${dry_run}"
    grep -qx "PICKY_HOST_LIFETIME=background" <<<"${dry_run}" \
      || fail "BundleProgram does not set background lifetime: ${dry_run}"
  fi
fi

if (( failures > 0 )); then
  exit 1
fi
echo "✅ Host LaunchAgent ${LABEL} checks passed for ${APP}"
