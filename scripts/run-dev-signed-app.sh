#!/usr/bin/env bash
set -euo pipefail

# Build and relaunch a development-signed Picky.app from a stable path.
#
# Why this exists:
# macOS TCC permissions (Microphone / Accessibility / Screen Recording) are tied
# to the app identity. Launching the ad-hoc DerivedData Debug app after each
# rebuild can make macOS treat it like a new app and ask for permissions again.
# This script keeps the signing identity, launch path, and development-only
# bundle identifier stable. The separate identifier prevents macOS notification
# clicks from resolving to a release or stale DerivedData copy of Picky.
#
# Optional overrides:
#   PICKY_CODE_SIGN_IDENTITY="Apple Development: Name (TEAMID)" ./scripts/run-dev-signed-app.sh
#   PICKY_DEVELOPMENT_TEAM="TEAMID" ./scripts/run-dev-signed-app.sh
#   PICKY_BUNDLE_ID="com.example.picky.dev" ./scripts/run-dev-signed-app.sh
#   PICKY_SKIP_LAUNCH=1 ./scripts/run-dev-signed-app.sh
#   PICKY_ALLOW_ADHOC=1 ./scripts/run-dev-signed-app.sh  # not recommended for TCC stability
#   PICKY_BACKGROUND_HOST=0 ./scripts/run-dev-signed-app.sh  # Host ends with the app
#
# Like a release build, the launched app keeps its Host (and every running
# Pickle) alive across quit and relaunch: PICKY_BACKGROUND_HOST defaults to 1
# and is passed to the app. A development build ignores the backgroundHost
# setting, so without the variable it stays in appChild mode and a relaunch
# stops all Pickles. A development build makes no runtime copy for the
# version handover, so relaunching a different build (every rebuild gets a new
# build id) still stops the old Host and its Pickles.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Fail before quitting the running app if the toolchain is unusable.
# shellcheck source=scripts/lib/pinned-toolchain.sh
. "${ROOT_DIR}/scripts/lib/pinned-toolchain.sh"
picky_require_pinned_toolchain "run-dev-signed-app"

APP_NAME="${PICKY_APP_NAME:-Picky}"
BUNDLE_ID="${PICKY_BUNDLE_ID:-com.jonghakseo.picky.dev}"
BUILD_ROOT="${PICKY_PACKAGE_BUILD_DIR:-${ROOT_DIR}/build/dev-signed}"
EXPORT_DIR="${PICKY_EXPORT_DIR:-${BUILD_ROOT}/export}"
PACKAGED_APP="${EXPORT_DIR}/${APP_NAME}.app"
CONFIGURATION="${PICKY_CONFIGURATION:-Debug}"
CREATE_ZIP="${PICKY_CREATE_ZIP:-0}"
CLEAN="${PICKY_CLEAN:-0}"
SKIP_QUIT="${PICKY_SKIP_QUIT:-0}"
SKIP_LAUNCH="${PICKY_SKIP_LAUNCH:-0}"
BACKGROUND_HOST="${PICKY_BACKGROUND_HOST:-1}"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'EOF'
Usage: ./scripts/run-dev-signed-app.sh

Build and relaunch Picky from build/dev-signed/export/Picky.app using a stable
Apple code-signing identity and development-only bundle identifier so macOS
TCC permissions remain stable without colliding with release Picky apps.

Useful overrides:
  PICKY_CODE_SIGN_IDENTITY="Apple Development: Name (TEAMID)"
  PICKY_DEVELOPMENT_TEAM="TEAMID"
  PICKY_BUNDLE_ID="com.example.picky.dev"
  PICKY_SKIP_LAUNCH=1
  PICKY_SKIP_QUIT=1
  PICKY_CLEAN=1
  PICKY_BACKGROUND_HOST=0   (default 1: the Host outlives the app;
                             a new build still replaces it)
EOF
  exit 0
fi

choose_identity_record() {
  if [[ -n "${PICKY_CODE_SIGN_IDENTITY:-}" ]]; then
    printf '%s|%s\n' "${PICKY_CODE_SIGN_IDENTITY}" "${PICKY_CODE_SIGN_IDENTITY}"
    return 0
  fi

  local developer_id=""
  local developer_name=""
  local mac_developer_id=""
  local mac_developer_name=""
  local line=""
  while IFS= read -r line; do
    if [[ "${line}" =~ ^[[:space:]]*[0-9]+\)[[:space:]]+([A-F0-9]{40})[[:space:]]+\"(Apple[[:space:]]Development:[^\"]+)\" ]]; then
      printf '%s|%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
      return 0
    fi
    if [[ -z "${developer_id}" && "${line}" =~ ^[[:space:]]*[0-9]+\)[[:space:]]+([A-F0-9]{40})[[:space:]]+\"(Developer[[:space:]]ID[[:space:]]Application:[^\"]+)\" ]]; then
      developer_id="${BASH_REMATCH[1]}"
      developer_name="${BASH_REMATCH[2]}"
    fi
    if [[ -z "${mac_developer_id}" && "${line}" =~ ^[[:space:]]*[0-9]+\)[[:space:]]+([A-F0-9]{40})[[:space:]]+\"(Mac[[:space:]]Developer:[^\"]+)\" ]]; then
      mac_developer_id="${BASH_REMATCH[1]}"
      mac_developer_name="${BASH_REMATCH[2]}"
    fi
  done < <(/usr/bin/security find-identity -v -p codesigning 2>/dev/null || true)

  if [[ -n "${developer_id}" ]]; then
    printf '%s|%s\n' "${developer_id}" "${developer_name}"
    return 0
  fi
  if [[ -n "${mac_developer_id}" ]]; then
    printf '%s|%s\n' "${mac_developer_id}" "${mac_developer_name}"
    return 0
  fi

  return 1
}

derive_team_id() {
  local identity="$1"
  if [[ -n "${PICKY_DEVELOPMENT_TEAM:-}" ]]; then
    printf '%s\n' "${PICKY_DEVELOPMENT_TEAM}"
    return 0
  fi
  if [[ "${identity}" =~ \(([A-Z0-9]{10})\)$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
}

quit_existing_app() {
  echo "⏹️  Quitting existing ${APP_NAME} processes..."
  /usr/bin/osascript -e "tell application id \"${BUNDLE_ID}\" to quit" >/dev/null 2>&1 || true

  local waited=0
  while /usr/bin/pgrep -x "${APP_NAME}" >/dev/null 2>&1; do
    if (( waited >= 50 )); then
      break
    fi
    sleep 0.2
    waited=$((waited + 1))
  done

  if /usr/bin/pgrep -x "${APP_NAME}" >/dev/null 2>&1; then
    echo "⚠️  ${APP_NAME} did not quit in time; terminating remaining processes."
    /usr/bin/killall "${APP_NAME}" >/dev/null 2>&1 || true
    sleep 0.5
  fi

  # Clean up any orphaned agentd node child still pointing at EXPORT_DIR.
  # Picky normally tears its daemon down on quit, but if the previous launch
  # crashed or was force-killed the node child can stay alive and trip the
  # package step's "is running" check on the next run.
  local main_binary="${EXPORT_DIR}/${APP_NAME}.app/Contents/MacOS/${APP_NAME}"
  local agentd_entry="${EXPORT_DIR}/${APP_NAME}.app/Contents/Resources/agentd/dist/index.js"
  local stale_pids
  stale_pids="$(/bin/ps -A -o pid=,command= 2>/dev/null \
    | /usr/bin/awk -v main="${main_binary}" -v entry="${agentd_entry}" \
        '{
          cmd = $0
          sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", cmd)
          n = split(cmd, parts, /[[:space:]]+/)
          for (i = 1; i <= n; i++) {
            if (parts[i] == main || parts[i] == entry) {
              printf "%s ", $1
              next
            }
          }
        }')"
  stale_pids="${stale_pids%% }"
  if [[ -n "${stale_pids}" ]]; then
    echo "⏹️  Terminating orphaned ${APP_NAME} processes (pids: ${stale_pids})..."
    # shellcheck disable=SC2086
    /bin/kill ${stale_pids} >/dev/null 2>&1 || true
    sleep 0.3
    # shellcheck disable=SC2086
    /bin/kill -9 ${stale_pids} >/dev/null 2>&1 || true
  fi
}

IDENTITY_RECORD="$(choose_identity_record || true)"
CODE_SIGN_IDENTITY="${IDENTITY_RECORD%%|*}"
CODE_SIGN_DISPLAY_NAME="${IDENTITY_RECORD#*|}"
if [[ -z "${IDENTITY_RECORD}" || -z "${CODE_SIGN_IDENTITY}" ]]; then
  cat >&2 <<'EOF'
❌ No valid Apple code signing identity was found.

Run this to inspect available identities:
  security find-identity -v -p codesigning

Then rerun with:
  PICKY_CODE_SIGN_IDENTITY="Apple Development: Your Name (TEAMID)" \
  PICKY_DEVELOPMENT_TEAM="TEAMID" \
  ./scripts/run-dev-signed-app.sh
EOF
  exit 1
fi

if [[ "${CODE_SIGN_IDENTITY}" == "-" && "${PICKY_ALLOW_ADHOC:-0}" != "1" ]]; then
  cat >&2 <<'EOF'
❌ Ad-hoc signing was requested, but this script is meant to preserve macOS permissions.
Use an Apple Development or Developer ID Application identity instead.

If you really want ad-hoc signing, set:
  PICKY_ALLOW_ADHOC=1
EOF
  exit 1
fi

DEVELOPMENT_TEAM="$(derive_team_id "${CODE_SIGN_DISPLAY_NAME}" || true)"

if [[ "${SKIP_QUIT}" != "1" ]]; then
  quit_existing_app
fi

# Objects built by another toolchain do not link against this one; the failure
# surfaces as an undefined ___swift_coroFrameAllocStub. Rebuild from scratch
# when the toolchain changes. This runs after quit_existing_app so the bundle
# being removed is not the one currently running.
TOOLCHAIN_STAMP="${BUILD_ROOT}/.toolchain"
if [[ -d "${BUILD_ROOT}" && "$(cat "${TOOLCHAIN_STAMP}" 2>/dev/null || true)" != "${DEVELOPER_DIR}" ]]; then
  echo "🧹 Toolchain changed; clearing ${BUILD_ROOT}"
  if [[ -d "${PACKAGED_APP}" ]]; then
    # Picky.app embeds Sparkle's separately registered Updater.app, and
    # LaunchServices cannot unregister bundles once their paths are gone.
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister" \
      -u -R "${PACKAGED_APP}" >/dev/null 2>&1 || true
  fi
  rm -rf "${BUILD_ROOT}"
fi
mkdir -p "${BUILD_ROOT}"
printf '%s\n' "${DEVELOPER_DIR}" > "${TOOLCHAIN_STAMP}"

echo "🔐 Building ${APP_NAME}.app with stable development signing..."
echo "   identity: ${CODE_SIGN_DISPLAY_NAME}"
echo "   identity sha1: ${CODE_SIGN_IDENTITY}"
echo "   team: ${DEVELOPMENT_TEAM:-<not set>}"
echo "   bundle id: ${BUNDLE_ID}"
echo "   configuration: ${CONFIGURATION}"
echo "   output: ${PACKAGED_APP}"

PICKY_CONFIGURATION="${CONFIGURATION}" \
PICKY_PACKAGE_BUILD_DIR="${BUILD_ROOT}" \
PICKY_EXPORT_DIR="${EXPORT_DIR}" \
PICKY_CODE_SIGN_IDENTITY="${CODE_SIGN_IDENTITY}" \
PICKY_DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM}" \
PICKY_BUNDLE_ID="${BUNDLE_ID}" \
PICKY_CREATE_ZIP="${CREATE_ZIP}" \
PICKY_CLEAN="${CLEAN}" \
  "${ROOT_DIR}/scripts/package-signed-app.sh"

if [[ "${SKIP_LAUNCH}" == "1" ]]; then
  echo "✅ Built dev-signed app: ${PACKAGED_APP}"
  exit 0
fi

echo "🚀 Launching ${PACKAGED_APP} (PICKY_BACKGROUND_HOST=${BACKGROUND_HOST})"
/usr/bin/open --env "PICKY_BACKGROUND_HOST=${BACKGROUND_HOST}" "${PACKAGED_APP}"
sleep 1

if /usr/bin/pgrep -x "${APP_NAME}" >/dev/null 2>&1; then
  # Match the app process by exact name; a full-command match also lists
  # unrelated tools that run the bundled Node, with their environments.
  echo "✅ ${APP_NAME} is running (pid: $(/usr/bin/pgrep -x "${APP_NAME}" | /usr/bin/paste -sd ' ' -))."
else
  echo "⚠️  Launch command returned, but ${APP_NAME} is not running yet. Check Console.app for launch errors." >&2
  exit 1
fi
