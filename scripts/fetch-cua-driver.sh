#!/usr/bin/env bash
# Fetch the pinned Cua Driver release that Picky embeds for device control
# (docs/device-control-design.md 8.7). Prints the path of the cached
# `cua-driver` executable on success.
#
# Only the CLI binary and its LICENSE are kept. CuaDriver.app, the Node addon,
# and the SDK dylib from the release archive are not used by Picky.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"
VERSION="0.43.2"
ARCHIVE="cua-driver-rs-${VERSION}-darwin-arm64.tar.gz"
EXPECTED_SHA="4ecb41507fb83729c845717921830401b6dc36b20cd1f4352d86d35202823fd6"
URL="https://github.com/trycua/cua/releases/download/cua-driver-rs-v${VERSION}/${ARCHIVE}"
CACHE_DIR="${PICKY_CUA_DRIVER_CACHE_DIR:-${REPO_ROOT}/build/cache/cua-driver}"
TARGET_DIR="${CACHE_DIR}/${VERSION}"
BINARY="${TARGET_DIR}/cua-driver"

log() { echo "$*" >&2; }

if [[ "$(uname -m)" != "arm64" ]]; then
  log "❌ Only darwin-arm64 is supported, got $(uname -m)"
  exit 1
fi

# A cached binary is trusted only if it reports the pinned version. The
# telemetry and update switches keep this check from contacting anyone.
validate() {
  [[ -x "$1" ]] || return 1
  local out
  out="$(DO_NOT_TRACK=1 CUA_DRIVER_RS_TELEMETRY_ENABLED=false CUA_DRIVER_RS_UPDATE_CHECK=false "$1" --version 2>/dev/null)" || return 1
  [[ "${out}" == "cua-driver ${VERSION}" ]]
}

if validate "${BINARY}" && [[ -f "${TARGET_DIR}/LICENSE" ]]; then
  log "✅ Using cached cua-driver ${VERSION} at ${BINARY}"
  printf '%s\n' "${BINARY}"
  exit 0
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

log "📦 Fetching cua-driver ${VERSION} darwin-arm64..."
curl --fail --location --silent --show-error --output "${TMP_DIR}/${ARCHIVE}" "${URL}"
ACTUAL_SHA="$(shasum -a 256 "${TMP_DIR}/${ARCHIVE}" | awk '{ print $1 }')"
if [[ "${ACTUAL_SHA}" != "${EXPECTED_SHA}" ]]; then
  log "❌ SHA256 mismatch for ${ARCHIVE}: expected ${EXPECTED_SHA}, got ${ACTUAL_SHA}"
  exit 1
fi
log "✅ SHA256 verified"

EXTRACTED="${TMP_DIR}/extract/cua-driver-rs-${VERSION}-darwin-arm64"
mkdir -p "${TMP_DIR}/extract"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}/extract" \
  "cua-driver-rs-${VERSION}-darwin-arm64/cua-driver" \
  "cua-driver-rs-${VERSION}-darwin-arm64/LICENSE"

rm -rf "${TARGET_DIR}"
mkdir -p "${TARGET_DIR}"
/bin/cp -f "${EXTRACTED}/cua-driver" "${BINARY}"
/bin/cp -f "${EXTRACTED}/LICENSE" "${TARGET_DIR}/LICENSE"
chmod +x "${BINARY}"
if ! validate "${BINARY}"; then
  log "❌ Extracted cua-driver does not report version ${VERSION}"
  exit 1
fi
log "✅ Cached cua-driver ${VERSION} at ${BINARY}"
printf '%s\n' "${BINARY}"
