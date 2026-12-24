#!/usr/bin/env bash
set -euo pipefail

# Build a signed local Picky.app package without changing project defaults.
#
# The final app embeds picky-agentd under Contents/Resources/agentd and re-signs
# the mutated bundle, so beta testers do not need pnpm/tsx or the source tree at
# launch time. A pinned Node runtime is bundled under Resources/agentd-runtime
# so beta testers do not need a system Node installation.
#
# Defaults to ad-hoc "Sign to Run Locally" signing so contributors can verify
# bundle sealing and app launch without an Apple Developer certificate. For a
# Developer ID build, pass:
#
#   PICKY_CODE_SIGN_IDENTITY="Developer ID Application: Example (TEAMID)" \
#   PICKY_DEVELOPMENT_TEAM="TEAMID" \
#   ./scripts/package-signed-app.sh
#
# Optional in-app feedback wiring:
#
#   PICKY_SLACK_BOT_TOKEN="xoxb-..." \
#   PICKY_SLACK_CHANNEL_ID="C0123456789" \
#   ./scripts/package-signed-app.sh
#
# This script intentionally does not notarize or publish. It is the safe local
# package/signing smoke used before a future full release pipeline.

SCRIPT_START_TS=${SECONDS}
PICKY_STEP_TIMINGS=()
__picky_current_step=""
__picky_current_step_ts=0

step_start() {
  __picky_current_step="$1"
  __picky_current_step_ts=${SECONDS}
  printf '⏱️  [start] %s\n' "${__picky_current_step}"
}

step_end() {
  if [[ -n "${__picky_current_step}" ]]; then
    local elapsed=$(( SECONDS - __picky_current_step_ts ))
    PICKY_STEP_TIMINGS+=("${__picky_current_step}|${elapsed}")
    printf '⏱️  [end]   %s — %ds\n' "${__picky_current_step}" "${elapsed}"
    __picky_current_step=""
  fi
}

print_step_timings() {
  step_end
  local total=$(( SECONDS - SCRIPT_START_TS ))
  printf '\n⏱️  Step timings (total %ds):\n' "${total}"
  local entry name secs
  for entry in "${PICKY_STEP_TIMINGS[@]}"; do
    name=${entry%%|*}
    secs=${entry##*|}
    printf '   %5ds  %s\n' "${secs}" "${name}"
  done
}
trap print_step_timings EXIT

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# shellcheck source=scripts/lib/pinned-toolchain.sh
. "${ROOT_DIR}/scripts/lib/pinned-toolchain.sh"
picky_require_pinned_toolchain "package-signed-app"

PROJECT_PATH="${PICKY_PROJECT_PATH:-${ROOT_DIR}/Picky.xcodeproj}"
SCHEME="${PICKY_SCHEME:-Picky}"
CONFIGURATION="${PICKY_CONFIGURATION:-Release}"
APP_NAME="${PICKY_APP_NAME:-Picky}"
BUILD_ROOT="${PICKY_PACKAGE_BUILD_DIR:-${ROOT_DIR}/build/package}"
DERIVED_DATA_PATH="${PICKY_DERIVED_DATA_PATH:-${BUILD_ROOT}/DerivedData}"
EXPORT_DIR="${PICKY_EXPORT_DIR:-${BUILD_ROOT}/export}"
CODE_SIGN_IDENTITY="${PICKY_CODE_SIGN_IDENTITY:--}"
DEVELOPMENT_TEAM="${PICKY_DEVELOPMENT_TEAM:-}"
DESTINATION="${PICKY_DESTINATION:-platform=macOS,arch=$(uname -m)}"
CREATE_ZIP="${PICKY_CREATE_ZIP:-1}"
PACKAGE_AGENTD="${PICKY_PACKAGE_AGENTD:-1}"
AGENTD_RUNTIME_DIR="${PICKY_AGENTD_RUNTIME_DIR:-${BUILD_ROOT}/agentd-runtime}"
# Keep SwiftPM checkouts/artifacts outside DerivedData so a clean rebuild
# (PICKY_CLEAN=1) does not invalidate the SPM cache. CI restores this path
# from actions/cache.
CLONED_SOURCE_PACKAGES_DIR="${PICKY_CLONED_SOURCE_PACKAGES_DIR:-${BUILD_ROOT}/spm-cache}"
# A clean package build deletes its DerivedData. Other scripts default
# PICKY_DERIVED_DATA_PATH to the shared agent cache, which is meant to persist
# (docs/build-and-test.md), so a shell that exported it for them must not lose that cache here.
SHARED_AGENT_DERIVED_DATA="${HOME}/Library/Caches/Picky/AgentDD"
if [[ "${PICKY_CLEAN:-1}" == "1" && "${DERIVED_DATA_PATH%/}" == "${SHARED_AGENT_DERIVED_DATA}" ]]; then
  echo "❌ PICKY_DERIVED_DATA_PATH is the shared agent cache (${SHARED_AGENT_DERIVED_DATA}), which a clean package build would delete." >&2
  echo "   Unset it to package under ${BUILD_ROOT}/DerivedData, or pass PICKY_CLEAN=0 to build there without deleting it." >&2
  exit 1
fi
# The full xcodebuild transcript goes to this file; the terminal gets a summary.
# PICKY_VERBOSE=1 also streams the full transcript.
XCODEBUILD_LOG="${BUILD_ROOT}/xcodebuild.log"
VERBOSE="${PICKY_VERBOSE:-0}"

read_project_setting() {
  local key="$1"
  /usr/bin/awk -v key="${key}" '
    $1 == key && $2 == "=" {
      value = $3
      gsub(/;/, "", value)
      print value
      exit
    }
  ' "${PROJECT_PATH}/project.pbxproj"
}

sanitize_version_part() {
  printf '%s' "$1" | /usr/bin/sed -E 's/[^A-Za-z0-9._-]+/-/g; s/^-+//; s/-+$//'
}

BUNDLE_ID="${PICKY_BUNDLE_ID:-$(read_project_setting PRODUCT_BUNDLE_IDENTIFIER)}"
if [[ -z "${BUNDLE_ID}" ]]; then
  echo "❌ Could not resolve PRODUCT_BUNDLE_IDENTIFIER from ${PROJECT_PATH}." >&2
  exit 1
fi

# Only the exported, runnable package owns the notification identity. Otherwise
# LaunchServices can launch the incomplete DerivedData app on a notification click.
BUILD_BUNDLE_ID="${BUNDLE_ID}.build"

MARKETING_VERSION="${PICKY_MARKETING_VERSION:-$(read_project_setting MARKETING_VERSION)}"
MARKETING_VERSION="${MARKETING_VERSION:-1.0}"
ALLOW_LEGACY_MARKETING_VERSION="${PICKY_ALLOW_LEGACY_MARKETING_VERSION:-0}"
if [[ "${ALLOW_LEGACY_MARKETING_VERSION}" == "1" ]]; then
  echo "⚠️  Allowing historical non-numeric marketing version: ${MARKETING_VERSION}" >&2
else
  python3 "${ROOT_DIR}/scripts/release-version-policy.py" validate-marketing-version "${MARKETING_VERSION}" >/dev/null
fi
BUILD_NUMBER="${PICKY_BUILD_NUMBER:-$(git -C "${ROOT_DIR}" rev-list --count HEAD 2>/dev/null || true)}"
BUILD_NUMBER="${BUILD_NUMBER:-$(date -u +%Y%m%d%H%M)}"
RELEASE_CHANNEL="${PICKY_RELEASE_CHANNEL:-alpha}"
GIT_SHA="${PICKY_GIT_SHA:-$(git -C "${ROOT_DIR}" rev-parse --short HEAD 2>/dev/null || true)}"
GIT_SHA="${GIT_SHA:-nogit}"
BUILD_TIMESTAMP="${PICKY_BUILD_TIMESTAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
BUILD_LABEL="${PICKY_BUILD_LABEL:-${RELEASE_CHANNEL}.${BUILD_NUMBER}-${GIT_SHA}-${BUILD_TIMESTAMP}}"
SAFE_BUILD_LABEL="$(sanitize_version_part "${BUILD_LABEL}")"
ENTITLEMENTS_PLIST="${BUILD_ROOT}/${APP_NAME}-${CONFIGURATION}.entitlements.plist"

APP_PRODUCTS_DIR="${DERIVED_DATA_PATH}/Build/Products/${CONFIGURATION}"
BUILT_APP="${APP_PRODUCTS_DIR}/${APP_NAME}.app"
PACKAGED_APP="${EXPORT_DIR}/${APP_NAME}.app"
ZIP_PATH="${PICKY_ZIP_PATH:-${BUILD_ROOT}/${APP_NAME}-${MARKETING_VERSION}-${SAFE_BUILD_LABEL}.zip}"
BUILD_INFO_PATH="${PACKAGED_APP}/Contents/Resources/PickyBuildInfo.json"

if [[ ! -d "${PROJECT_PATH}" ]]; then
  echo "❌ Xcode project not found: ${PROJECT_PATH}" >&2
  exit 1
fi

if [[ ! -f "${ROOT_DIR}/agentd/package.json" ]]; then
  echo "❌ agentd/package.json not found. Run this script from the Picky repository." >&2
  exit 1
fi

mkdir -p "${BUILD_ROOT}"
mkdir -p "${EXPORT_DIR}"

# Refuse to repackage while a Picky launched from EXPORT_DIR is still alive.
# Removing or replacing Contents/Resources/agentd under a running daemon makes
# its node child crash with `ENOENT: uv_cwd` next time it calls process.cwd(),
# which silently kills any in-flight Pickle session. Set PICKY_PACKAGE_FORCE=1
# to override (e.g. when you have already quit the app yourself).
#
# Match the main binary and the agentd entry point exactly, not any process
# whose command line happens to mention the .app path. macOS system services
# (mdworker, lsd, tccd, quicklookd) briefly touch the bundle while signing
# settles and would otherwise be flagged as "Picky still running".
MAIN_BINARY="${EXPORT_DIR}/${APP_NAME}.app/Contents/MacOS/${APP_NAME}"
AGENTD_ENTRY="${EXPORT_DIR}/${APP_NAME}.app/Contents/Resources/agentd/dist/index.js"
find_live_picky_pids() {
  /bin/ps -A -o pid=,command= 2>/dev/null \
    | /usr/bin/awk -v main="${MAIN_BINARY}" -v entry="${AGENTD_ENTRY}" \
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
        }'
}
# Sample twice with a short delay so we don't trip on transient PIDs from
# Spotlight / Launch Services / signature validation that briefly exec the
# binary right after a quit. Only flag a PID that survives both samples.
LIVE_PICKY_PIDS="$(find_live_picky_pids)"
LIVE_PICKY_PIDS="${LIVE_PICKY_PIDS%% }"
if [[ -n "${LIVE_PICKY_PIDS}" ]]; then
  sleep 0.6
  SECOND_SAMPLE="$(find_live_picky_pids)"
  SECOND_SAMPLE="${SECOND_SAMPLE%% }"
  STABLE_PIDS=""
  for _pid in ${LIVE_PICKY_PIDS}; do
    case " ${SECOND_SAMPLE} " in
      *" ${_pid} "*) STABLE_PIDS="${STABLE_PIDS}${_pid} ";;
    esac
  done
  LIVE_PICKY_PIDS="${STABLE_PIDS%% }"
fi
if [[ -n "${LIVE_PICKY_PIDS}" ]]; then
  if [[ "${PICKY_PACKAGE_FORCE:-0}" == "1" ]]; then
    echo "⚠️  Packaging forced while ${APP_NAME}.app is running (pids: ${LIVE_PICKY_PIDS}); the running daemon will likely crash." >&2
  else
    echo "❌ ${APP_NAME}.app is running from ${EXPORT_DIR} (pids: ${LIVE_PICKY_PIDS})." >&2
    for _pid in ${LIVE_PICKY_PIDS}; do
      _cmd="$(/bin/ps -A -o pid=,command= 2>/dev/null | /usr/bin/awk -v pid="${_pid}" '$1 == pid { sub(/^[[:space:]]*[0-9]+[[:space:]]+/, ""); print; exit }')"
      echo "   pid=${_pid} cmd=${_cmd:-<exited>}" >&2
    done
    echo "   Quit it first, or rerun with PICKY_PACKAGE_FORCE=1 to proceed anyway." >&2
    exit 1
  fi
fi

# Retire the old identity before replacing a pre-isolation intermediate bundle.
# Unregister while its path still exists; no app is launched or terminated here.
if [[ -d "${BUILT_APP}" ]]; then
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister" \
    -u -R "${BUILT_APP}" >/dev/null 2>&1 || true
fi

if [[ "${PICKY_CLEAN:-1}" == "1" ]]; then
  rm -rf "${DERIVED_DATA_PATH}"
  rm -rf "${EXPORT_DIR:?}"/*
fi
mkdir -p "${CLONED_SOURCE_PACKAGES_DIR}"

# Cache guard: skip the agentd repackage step when nothing relevant changed.
# The hash covers TS sources, the bundler and minifier scripts, the minify
# switch, pinned provider bytes and dependencies, package metadata, and the
# workspace lockfile. A newly qualified capsule must never reuse an older
# signed agentd runtime.
agentd_input_hash() {
  (
    cd "${ROOT_DIR}"
    {
    /usr/bin/find \
      agentd/src \
      web \
      agentd/scripts/build.mjs \
      Picky/Resources/Localizable.xcstrings \
      agentd/vendor/async-task-providers \
      agentd/async-task-providers.lock.json \
      agentd/async-task-provider-deps \
      agentd/package.json \
      agentd/tsconfig.json \
      scripts/package-agentd-runtime.sh \
      scripts/minify-agentd-dist.mjs \
      scripts/install-async-task-providers.mjs \
      docs/user-manual.md \
      pnpm-lock.yaml \
      -type f -not -path '*/.generated/*' -not -path 'web/*/node_modules/*' -print0 2>/dev/null \
      | LC_ALL=C sort -z \
      | /usr/bin/xargs -0 /usr/bin/shasum -a 256
    printf 'minify=%s\n' "${PICKY_SKIP_AGENTD_MINIFY:-0}"
    } \
      | /usr/bin/shasum -a 256 \
      | /usr/bin/awk '{print $1}'
  )
}

AGENTD_HASH_FILE="${AGENTD_RUNTIME_DIR}/.picky-agentd-input-hash"
NEEDS_AGENTD_BUILD=1
CURRENT_AGENTD_HASH=""
if [[ "${PACKAGE_AGENTD}" == "1" ]]; then
  CURRENT_AGENTD_HASH="$(agentd_input_hash || true)"
  if [[ -n "${CURRENT_AGENTD_HASH}" \
      && -f "${AGENTD_HASH_FILE}" \
      && -f "${AGENTD_RUNTIME_DIR}/dist/index.js" \
      && -d "${AGENTD_RUNTIME_DIR}/node_modules" ]]; then
    CACHED_AGENTD_HASH="$(/bin/cat "${AGENTD_HASH_FILE}" 2>/dev/null || true)"
    if [[ "${CURRENT_AGENTD_HASH}" == "${CACHED_AGENTD_HASH}" ]]; then
      NEEDS_AGENTD_BUILD=0
      echo "♻️  agentd inputs unchanged; reusing ${AGENTD_RUNTIME_DIR}"
    fi
  fi
fi

step_start "build_xcodebuild_and_agentd"
# Run agentd packaging in parallel with xcodebuild when a rebuild is needed.
AGENTD_PID=""
AGENTD_LOG=""
if [[ "${PACKAGE_AGENTD}" == "1" && "${NEEDS_AGENTD_BUILD}" == "1" ]]; then
  AGENTD_LOG="${BUILD_ROOT}/agentd-runtime.log"
  echo "🛠️  Building picky-agentd runtime in parallel (log: ${AGENTD_LOG})..."
  (
    PICKY_PACKAGE_BUILD_DIR="${BUILD_ROOT}" \
    PICKY_AGENTD_RUNTIME_DIR="${AGENTD_RUNTIME_DIR}" \
      "${ROOT_DIR}/scripts/package-agentd-runtime.sh"
  ) >"${AGENTD_LOG}" 2>&1 &
  AGENTD_PID=$!
fi

XCODEBUILD_ARGS=(
  -project "${PROJECT_PATH}"
  -scheme "${SCHEME}"
  -configuration "${CONFIGURATION}"
  -destination "${DESTINATION}"
  -derivedDataPath "${DERIVED_DATA_PATH}"
  -clonedSourcePackagesDirPath "${CLONED_SOURCE_PACKAGES_DIR}"
  -skipPackagePluginValidation
  build
  CODE_SIGNING_ALLOWED=YES
  CODE_SIGN_STYLE=Manual
  CODE_SIGN_IDENTITY="${CODE_SIGN_IDENTITY}"
  DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM}"
  PRODUCT_BUNDLE_IDENTIFIER="${BUILD_BUNDLE_ID}"
  MARKETING_VERSION="${MARKETING_VERSION}"
  CURRENT_PROJECT_VERSION="${BUILD_NUMBER}"
)

# Prints each distinct warning once, and on failure the errors (or the log
# tail when xcodebuild reported none), so problems stay visible without the
# thousands of compile-command lines.
summarize_xcodebuild_log() {
  local status="$1"
  local warning_count
  warning_count="$(/usr/bin/awk '/(^|: )warning: / && !seen[$0]++ { n++ } END { print n + 0 }' "${XCODEBUILD_LOG}")"
  if [[ "${warning_count}" -gt 0 ]]; then
    echo "⚠️  xcodebuild reported ${warning_count} distinct warning(s):"
    /usr/bin/awk -v root="${ROOT_DIR}/" '/(^|: )warning: / && !seen[$0]++ {
      line = $0
      if (index(line, root) == 1) line = substr(line, length(root) + 1)
      print "   " line
    }' "${XCODEBUILD_LOG}"
  fi
  if [[ "${status}" -ne 0 ]]; then
    echo "❌ xcodebuild failed (exit ${status})." >&2
    if /usr/bin/grep -Eq '(^|: )(fatal )?error: ' "${XCODEBUILD_LOG}"; then
      /usr/bin/awk '/(^|: )(fatal )?error: / && !seen[$0]++ { print "   " $0 }' "${XCODEBUILD_LOG}" >&2
      /usr/bin/awk '/^The following build commands failed:/ { show = 1 } show { print } show && /^$/ { exit }' "${XCODEBUILD_LOG}" >&2
    else
      echo "   No error lines found; last 80 lines of the log:" >&2
      /usr/bin/tail -n 80 "${XCODEBUILD_LOG}" >&2 || true
    fi
  else
    echo "✅ xcodebuild succeeded."
  fi
  echo "   Full xcodebuild log: ${XCODEBUILD_LOG}"
}

echo "🔨 Running xcodebuild (${CONFIGURATION})..."
set +e
if [[ "${VERBOSE}" == "1" ]]; then
  xcodebuild "${XCODEBUILD_ARGS[@]}" 2>&1 | /usr/bin/tee "${XCODEBUILD_LOG}"
  XCODEBUILD_STATUS=${PIPESTATUS[0]}
else
  xcodebuild "${XCODEBUILD_ARGS[@]}" >"${XCODEBUILD_LOG}" 2>&1
  XCODEBUILD_STATUS=$?
fi
set -e
summarize_xcodebuild_log "${XCODEBUILD_STATUS}"

if [[ -n "${AGENTD_PID}" ]]; then
  if ! wait "${AGENTD_PID}"; then
    echo "❌ picky-agentd runtime build failed. Last 200 lines:" >&2
    /usr/bin/tail -n 200 "${AGENTD_LOG}" >&2 || true
    exit 1
  fi
  /usr/bin/tail -n 5 "${AGENTD_LOG}" || true
fi

if [[ "${XCODEBUILD_STATUS}" -ne 0 ]]; then
  exit "${XCODEBUILD_STATUS}"
fi

if [[ ! -d "${BUILT_APP}" ]]; then
  echo "❌ Build succeeded but app bundle was not found: ${BUILT_APP}" >&2
  exit 1
fi

if [[ "${PACKAGE_AGENTD}" == "1" && "${NEEDS_AGENTD_BUILD}" == "1" && -n "${CURRENT_AGENTD_HASH}" ]]; then
  printf '%s\n' "${CURRENT_AGENTD_HASH}" > "${AGENTD_HASH_FILE}"
fi
step_end

step_start "stage_app_bundle"
# Sync the freshly built bundle into PACKAGED_APP without wiping cached
# Resources/agentd, Resources/pi-extensions, or Resources/pi-skills trees that we plan to update
# selectively below. rsync's --delete prunes stale Xcode-produced files only.
mkdir -p "${PACKAGED_APP}"
# macOS /usr/bin/rsync is openrsync, which does not accept the GNU short flag
# -X. Use --extended-attributes (supported by both openrsync and Apple rsync
# 2.6.9) so com.apple.* xattrs survive the copy; codesign will re-seal anyway.
/usr/bin/rsync -a --extended-attributes --delete \
  --exclude '/Contents/Resources/agentd/' \
  --exclude '/Contents/Resources/pi-extensions/' \
  --exclude '/Contents/Resources/pi-skills/' \
  "${BUILT_APP}/" "${PACKAGED_APP}/"

# Restore the stable runtime identity before sealing the exported bundle.
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ${BUNDLE_ID}" "${PACKAGED_APP}/Contents/Info.plist"

PACKAGED_BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${PACKAGED_APP}/Contents/Info.plist" 2>/dev/null || true)"
if [[ "${PACKAGED_BUNDLE_ID}" != "${BUNDLE_ID}" ]]; then
  echo "❌ Packaged bundle identifier mismatch: expected ${BUNDLE_ID}, got ${PACKAGED_BUNDLE_ID:-<missing>}." >&2
  exit 1
fi

/usr/bin/python3 - "${BUILD_INFO_PATH}" "${APP_NAME}" "${MARKETING_VERSION}" "${BUILD_NUMBER}" "${RELEASE_CHANNEL}" "${GIT_SHA}" "${BUILD_TIMESTAMP}" "${BUILD_LABEL}" "${CONFIGURATION}" <<'PY'
import json
import sys
from pathlib import Path

path = Path(sys.argv[1])
keys = ["appName", "marketingVersion", "buildNumber", "releaseChannel", "gitSha", "buildTimestamp", "buildLabel", "configuration"]
path.parent.mkdir(parents=True, exist_ok=True)
path.write_text(json.dumps(dict(zip(keys, sys.argv[2:])), indent=2, sort_keys=True) + "\n", encoding="utf-8")
PY

# Inject the in-app feedback Slack configuration from environment variables.
# Always write the file (even with empty values) so the bundle layout is stable
# and codesign seals the same set of resources every run. Empty values leave the
# feedback feature disabled at runtime via PickyFeedbackConfiguration.isConfigured.
FEEDBACK_SECRETS_PATH="${PACKAGED_APP}/Contents/Resources/PickyFeedbackSecrets.json"
if [[ -z "${PICKY_SLACK_BOT_TOKEN:-}" ]]; then
  echo "⚠️  PICKY_SLACK_BOT_TOKEN not set; in-app feedback Slack token will be empty (feature disabled)."
fi
if [[ -z "${PICKY_SLACK_CHANNEL_ID:-}" ]]; then
  echo "⚠️  PICKY_SLACK_CHANNEL_ID not set; in-app feedback Slack channel will be empty (feature disabled)."
fi
/usr/bin/python3 - "${FEEDBACK_SECRETS_PATH}" <<'PY'
import json
import os
import sys
from pathlib import Path

path = Path(sys.argv[1])
token = os.environ.get("PICKY_SLACK_BOT_TOKEN", "").strip()
channel_id = os.environ.get("PICKY_SLACK_CHANNEL_ID", "").strip()
path.parent.mkdir(parents=True, exist_ok=True)
path.write_text(json.dumps({"slackBotToken": token, "slackChannelID": channel_id}, indent=2, sort_keys=True) + "\n", encoding="utf-8")
PY

# Bundle picky-agentd. The runtime tree contains ~17k node_modules files, so
# rsync's per-file stat compare costs ~8s even on a no-op pass. Two-stage
# optimization:
#   1) If the deployed bundle's hash marker matches CURRENT_AGENTD_HASH, skip
#      the copy entirely.
#   2) Otherwise replace the directory with `cp -Rc`, which uses APFS
#      clonefile and finishes in ~2-3s for the same tree.
if [[ "${PACKAGE_AGENTD}" == "1" ]]; then
  PACKAGED_AGENTD_DIR="${PACKAGED_APP}/Contents/Resources/agentd"
  PACKAGED_AGENTD_HASH_FILE="${PACKAGED_AGENTD_DIR}/.picky-agentd-input-hash"
  AGENTD_DEPLOYED_HASH=""
  if [[ -f "${PACKAGED_AGENTD_HASH_FILE}" ]]; then
    AGENTD_DEPLOYED_HASH="$(/bin/cat "${PACKAGED_AGENTD_HASH_FILE}" 2>/dev/null || true)"
  fi
  if [[ -n "${CURRENT_AGENTD_HASH}" \
      && "${CURRENT_AGENTD_HASH}" == "${AGENTD_DEPLOYED_HASH}" \
      && -f "${PACKAGED_AGENTD_DIR}/dist/index.js" ]]; then
    echo "♻️  Bundled agentd matches input hash; skipping copy"
  else
    rm -rf "${PACKAGED_AGENTD_DIR}"
    mkdir -p "${PACKAGED_APP}/Contents/Resources"
    /bin/cp -Rc "${AGENTD_RUNTIME_DIR}" "${PACKAGED_AGENTD_DIR}"
  fi
fi

# One build id for the app and its agentd (docs/host-background-mode.md): a background Host adopts only
# daemons of its own build, and the app talks to a Host of another build through the fixed lifecycle
# commands only. Written after the agentd copy, so a reused agentd tree still carries this package's id.
PICKY_BUILD_ID="${MARKETING_VERSION}+${SAFE_BUILD_LABEL}"
if [[ "${PACKAGE_AGENTD}" == "1" ]]; then
  /usr/bin/python3 - "${PACKAGED_APP}/Contents/Resources/agentd/dist/build-info.json" "${PICKY_BUILD_ID}" "${MARKETING_VERSION}" <<'PY'
import json
import sys
from pathlib import Path

Path(sys.argv[1]).write_text(json.dumps({"buildId": sys.argv[2], "appVersion": sys.argv[3]}) + "\n", encoding="utf-8")
PY
fi
/usr/libexec/PlistBuddy -c "Delete :PickyBuildId" "${PACKAGED_APP}/Contents/Info.plist" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :PickyBuildId string ${PICKY_BUILD_ID}" "${PACKAGED_APP}/Contents/Info.plist"
echo "🏷️  Build id: ${PICKY_BUILD_ID}"

# Bundle Pi resources so Picky installers can copy them into ~/.pi/agent on
# demand. Run outside Xcode's user-script sandbox because recursive directory
# writes under Resources are restricted when declared as a single script output
# directory.
if [[ -d "${ROOT_DIR}/pi-extensions" ]]; then
  rm -rf "${PACKAGED_APP}/Contents/Resources/pi-extensions"
  mkdir -p "${PACKAGED_APP}/Contents/Resources"
  /bin/cp -Rc "${ROOT_DIR}/pi-extensions" "${PACKAGED_APP}/Contents/Resources/pi-extensions"
fi
if [[ -d "${ROOT_DIR}/pi-skills" ]]; then
  rm -rf "${PACKAGED_APP}/Contents/Resources/pi-skills"
  mkdir -p "${PACKAGED_APP}/Contents/Resources"
  "${ROOT_DIR}/scripts/bundle-skills.sh" "${PACKAGED_APP}/Contents/Resources/pi-skills"
fi

# Ship third-party notices (and Picky's own license) with the app. Redistributing
# MIT, Apache, BSD and similar components requires their license texts to travel
# with the binary. Copied before codesign so the resource seal covers them.
step_license_dst="${PACKAGED_APP}/Contents/Resources"
mkdir -p "${step_license_dst}"
for notice_file in THIRD_PARTY_NOTICES.md LICENSE; do
  if [[ ! -f "${ROOT_DIR}/${notice_file}" ]]; then
    echo "❌ ${notice_file} not found at ${ROOT_DIR}/${notice_file}" >&2
    exit 1
  fi
  /bin/cp -f "${ROOT_DIR}/${notice_file}" "${step_license_dst}/${notice_file}"
done
if [[ ! -d "${ROOT_DIR}/licenses" ]]; then
  echo "❌ licenses/ directory not found at ${ROOT_DIR}/licenses" >&2
  exit 1
fi
rm -rf "${step_license_dst}/licenses"
/bin/cp -Rc "${ROOT_DIR}/licenses" "${step_license_dst}/licenses"

# Bundle the watchdog alert helper. Kept as a tiny standalone executable so
# the watchdog can spawn a recovery dialog without depending on the main
# process (which is unresponsive by definition when the watchdog fires).
# Helpers are built for the app's deployment target, not the build Mac's
# macOS: a helper whose minimum macOS is newer than the user's Mac does not
# run there (the watchdog's recovery dialog would never show, and launchd
# could not start picky-host).
HELPER_MIN_OS="$(read_project_setting MACOSX_DEPLOYMENT_TARGET)"
# build_helper <out> <source.swift>...
build_helper() {
  local out="$1"
  shift
  mkdir -p "$(dirname "${out}")"
  /usr/bin/xcrun swiftc -O -target "arm64-apple-macos${HELPER_MIN_OS}" "$@" -o "${out}"
}

WATCHDOG_HELPER_SRC="${ROOT_DIR}/Picky/Watchdog/PickyWatchdogAlertHelper/main.swift"
if [[ -f "${WATCHDOG_HELPER_SRC}" ]]; then
  build_helper "${PACKAGED_APP}/Contents/Helpers/picky-watchdog-alert" "${WATCHDOG_HELPER_SRC}"
fi

# Bundle the Host launcher, the BundleProgram of the background Host's
# LaunchAgent (Contents/Library/LaunchAgents/com.jonghakseo.picky.host.plist,
# copied by Xcode). It execs Node with the Host entry point, from the runtime
# copy outside the bundle when there is one of this build, otherwise from the
# bundle; docs/host-background-mode.md section U3, docs/host-version-handover.md.
build_helper "${PACKAGED_APP}/Contents/Helpers/picky-host" \
  "${ROOT_DIR}/Picky/BackgroundHost/PickyHostLauncher/main.swift" \
  "${ROOT_DIR}/Picky/BackgroundHost/PickyHostLauncher/PickyHostRuntimeChoice.swift"

step_end

if [[ "${PICKY_SKIP_NODE_BUNDLE:-0}" == "1" ]]; then
  echo "⚠️  PICKY_SKIP_NODE_BUNDLE=1; bundled Node runtime is skipped (Picky will require external node)."
else
  step_start "bundle_node_runtime"
  NODE_BIN_SRC=$("${ROOT_DIR}/scripts/fetch-node-runtime.sh" | tail -n1)
  NODE_RUNTIME_SRC_DIR="$(cd "$(dirname "${NODE_BIN_SRC}")/.." && pwd -P)"
  NPM_DIR_SRC="${NODE_RUNTIME_SRC_DIR}/lib/node_modules/npm"
  if [[ ! -f "${NPM_DIR_SRC}/bin/npm-cli.js" ]]; then
    echo "❌ Bundled npm CLI not found at ${NPM_DIR_SRC}/bin/npm-cli.js" >&2
    exit 1
  fi
  NODE_BIN_DST_DIR="${PACKAGED_APP}/Contents/Resources/agentd-runtime/bin"
  NPM_DIR_DST_PARENT="${PACKAGED_APP}/Contents/Resources/agentd-runtime/lib/node_modules"
  mkdir -p "${NODE_BIN_DST_DIR}" "${NPM_DIR_DST_PARENT}"
  /bin/cp -f "${NODE_BIN_SRC}" "${NODE_BIN_DST_DIR}/node"
  chmod +x "${NODE_BIN_DST_DIR}/node"
  rm -rf "${NPM_DIR_DST_PARENT}/npm"
  # Preserve npm's node_modules/.bin symlinks while copying it into the app bundle.
  (
    cd "$(dirname "${NPM_DIR_SRC}")"
    tar -cf - npm
  ) | (
    cd "${NPM_DIR_DST_PARENT}"
    tar -xpf -
  )
  echo "✅ Bundled Node runtime and npm CLI at ${NODE_BIN_DST_DIR}/node"
  step_end
fi

if [[ "${PICKY_SKIP_CUA_DRIVER_BUNDLE:-0}" == "1" ]]; then
  echo "⚠️  PICKY_SKIP_CUA_DRIVER_BUNDLE=1; device control engine is not bundled (device control reports engine unavailable)."
else
  step_start "bundle_cua_driver"
  # Device control engine (docs/device-control-design.md 8.7). A fetch failure
  # only disables device control, so it does not fail the package.
  if CUA_DRIVER_SRC=$("${ROOT_DIR}/scripts/fetch-cua-driver.sh" | tail -n1) && [[ -x "${CUA_DRIVER_SRC}" ]]; then
    mkdir -p "${PACKAGED_APP}/Contents/Helpers"
    /bin/cp -f "${CUA_DRIVER_SRC}" "${PACKAGED_APP}/Contents/Helpers/cua-driver"
    chmod +x "${PACKAGED_APP}/Contents/Helpers/cua-driver"
    echo "✅ Bundled cua-driver at Contents/Helpers/cua-driver"
  else
    echo "⚠️  Could not fetch cua-driver; device control will report engine unavailable."
  fi
  step_end
fi

step_start "codesign"
# Mutating the bundle after xcodebuild signing invalidates the resource seal.
# Re-sign the final app exactly as it will be distributed while preserving the
# entitlements Xcode generated for this configuration/signing identity.
CODESIGN_ARGS=(--force --deep --options runtime --sign "${CODE_SIGN_IDENTITY}")
if /usr/bin/codesign -d --entitlements :- "${BUILT_APP}" > "${ENTITLEMENTS_PLIST}" 2>/dev/null \
  && /usr/bin/grep -q "<plist" "${ENTITLEMENTS_PLIST}"; then
  CODESIGN_ARGS+=(--entitlements "${ENTITLEMENTS_PLIST}")
else
  rm -f "${ENTITLEMENTS_PLIST}"
fi
if [[ "${CODE_SIGN_IDENTITY}" == "-" ]]; then
  CODESIGN_ARGS+=(--timestamp=none)
fi
/usr/bin/codesign "${CODESIGN_ARGS[@]}" "${PACKAGED_APP}"
step_end

step_start "codesign_node_runtime"
NODE_BIN_PATH="${PACKAGED_APP}/Contents/Resources/agentd-runtime/bin/node"
if [[ -f "${NODE_BIN_PATH}" ]]; then
  NODE_ENTITLEMENTS="${ROOT_DIR}/Picky/NodeRuntime.entitlements"
  if [[ ! -f "${NODE_ENTITLEMENTS}" ]]; then
    echo "❌ NodeRuntime.entitlements not found at ${NODE_ENTITLEMENTS}" >&2
    exit 1
  fi
  NODE_CODESIGN_ARGS=(--force --options runtime --entitlements "${NODE_ENTITLEMENTS}" --sign "${CODE_SIGN_IDENTITY}")
  if [[ "${CODE_SIGN_IDENTITY}" == "-" ]]; then
    NODE_CODESIGN_ARGS+=(--timestamp=none)
  fi
  /usr/bin/codesign "${NODE_CODESIGN_ARGS[@]}" "${NODE_BIN_PATH}"
  /usr/bin/codesign --verify --strict "${NODE_BIN_PATH}"
else
  echo "⚠️  Node runtime missing at ${NODE_BIN_PATH}; skipping codesign_node_runtime"
fi
step_end

step_start "codesign_cua_driver"
# The --deep pass above applies the app's entitlements to nested executables.
# The Cua daemon needs none of them, so it gets its own hardened-runtime
# signature before the outer bundle is resealed.
CUA_DRIVER_PATH="${PACKAGED_APP}/Contents/Helpers/cua-driver"
if [[ -f "${CUA_DRIVER_PATH}" ]]; then
  CUA_CODESIGN_ARGS=(--force --options runtime --sign "${CODE_SIGN_IDENTITY}")
  if [[ "${CODE_SIGN_IDENTITY}" == "-" ]]; then
    CUA_CODESIGN_ARGS+=(--timestamp=none)
  fi
  /usr/bin/codesign "${CUA_CODESIGN_ARGS[@]}" "${CUA_DRIVER_PATH}"
  /usr/bin/codesign --verify --strict "${CUA_DRIVER_PATH}"
else
  echo "⚠️  cua-driver missing at ${CUA_DRIVER_PATH}; skipping codesign_cua_driver"
fi
step_end

step_start "codesign_host_launcher"
# Like cua-driver: the launcher needs none of the app's entitlements. It execs
# Node, which runs under Node's own signature and JIT entitlements.
HOST_LAUNCHER_PATH="${PACKAGED_APP}/Contents/Helpers/picky-host"
HOST_LAUNCHER_CODESIGN_ARGS=(--force --options runtime --identifier "${BUNDLE_ID}.host" --sign "${CODE_SIGN_IDENTITY}")
if [[ "${CODE_SIGN_IDENTITY}" == "-" ]]; then
  HOST_LAUNCHER_CODESIGN_ARGS+=(--timestamp=none)
fi
/usr/bin/codesign "${HOST_LAUNCHER_CODESIGN_ARGS[@]}" "${HOST_LAUNCHER_PATH}"
/usr/bin/codesign --verify --strict "${HOST_LAUNCHER_PATH}"
step_end

step_start "reseal_app_bundle"
# Re-signing the nested Node and cua-driver binaries changes the outer app resource seal. Refresh
# only the app bundle signature here (without --deep) so Node keeps its dedicated
# JIT entitlements while the final bundle remains sealed and verifiable.
# Replace the intermediate signature identifier only on the outer app, not on
# nested Sparkle/Node executables visited by the earlier --deep signing pass.
APP_SEAL_CODESIGN_ARGS=(--force --options runtime --identifier "${BUNDLE_ID}" --sign "${CODE_SIGN_IDENTITY}")
if [[ -f "${ENTITLEMENTS_PLIST}" ]]; then
  APP_SEAL_CODESIGN_ARGS+=(--entitlements "${ENTITLEMENTS_PLIST}")
fi
if [[ "${CODE_SIGN_IDENTITY}" == "-" ]]; then
  APP_SEAL_CODESIGN_ARGS+=(--timestamp=none)
fi
/usr/bin/codesign "${APP_SEAL_CODESIGN_ARGS[@]}" "${PACKAGED_APP}"
/usr/bin/codesign --verify --deep --strict "${PACKAGED_APP}"
step_end

step_start "check_helper_min_os"
# Every helper built above must run on the oldest macOS the app supports.
for helper in picky-watchdog-alert picky-host; do
  helper_path="${PACKAGED_APP}/Contents/Helpers/${helper}"
  [[ -f "${helper_path}" ]] || continue
  helper_min="$(/usr/bin/xcrun vtool -show-build "${helper_path}" 2>/dev/null | /usr/bin/awk '$1 == "minos" { print $2; exit }' || true)"
  if [[ "${helper_min}" != "${HELPER_MIN_OS}" ]]; then
    echo "❌ ${helper} needs macOS ${helper_min:-unknown}; the app's deployment target is ${HELPER_MIN_OS}" >&2
    exit 1
  fi
done
step_end

step_start "check_host_launch_agent"
# The launcher's dry run needs a Node to name; without the bundled one only the plist is checked.
if [[ -f "${PACKAGED_APP}/Contents/Resources/agentd-runtime/bin/node" ]]; then
  "${ROOT_DIR}/scripts/check-host-launch-agent.sh" "${PACKAGED_APP}" --require-program
else
  "${ROOT_DIR}/scripts/check-host-launch-agent.sh" "${PACKAGED_APP}"
fi
step_end

if [[ "${CREATE_ZIP}" == "1" ]]; then
  step_start "zip"
  rm -f "${ZIP_PATH}"
  (
    cd "${EXPORT_DIR}"
    # No xattrs/AppleDouble: a __MACOSX/<App>.app tree breaks Sparkle installs
    # (see scripts/sparkle-update-zip.py).
    /usr/bin/ditto -c -k --norsrc --noextattr --noacl --keepParent "${APP_NAME}.app" "${ZIP_PATH}"
  )
  step_end
fi

cat <<EOF
✅ Signed Picky package is ready.

App: ${PACKAGED_APP}
Version: ${MARKETING_VERSION} (${BUILD_NUMBER})
Build label: ${BUILD_LABEL}
Signature: ${CODE_SIGN_IDENTITY}
Configuration: ${CONFIGURATION}
Build info: ${BUILD_INFO_PATH}
$(if [[ "${PACKAGE_AGENTD}" == "1" ]]; then printf 'Bundled agentd: %s\n' "${PACKAGED_APP}/Contents/Resources/agentd"; fi)
$(if [[ -d "${PACKAGED_APP}/Contents/Resources/pi-extensions" ]]; then printf 'Bundled pi-extensions: %s\n' "${PACKAGED_APP}/Contents/Resources/pi-extensions"; fi)
$(if [[ -d "${PACKAGED_APP}/Contents/Resources/pi-skills" ]]; then printf 'Bundled pi-skills: %s\n' "${PACKAGED_APP}/Contents/Resources/pi-skills"; fi)
$(if [[ -f "${PACKAGED_APP}/Contents/Resources/agentd-runtime/bin/node" ]]; then printf 'Bundled Node: %s\n' "${PACKAGED_APP}/Contents/Resources/agentd-runtime/bin/node"; fi)
$(if [[ "${CREATE_ZIP}" == "1" ]]; then printf 'Zip: %s\n' "${ZIP_PATH}"; fi)

Smoke tip:
  env PICKY_AGENTD_RUNTIME=mock "${PACKAGED_APP}/Contents/MacOS/${APP_NAME}"
EOF
