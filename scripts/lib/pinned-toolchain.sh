#!/usr/bin/env bash
# Resolve a toolchain this project can actually build with and export it as
# DEVELOPER_DIR, so nested xcodebuild/swift invocations inherit it instead of
# following whatever `xcode-select` happens to point at.
#
# The project builds with Xcode 27 (Swift 6.4). Releases and the GitHub UI gate
# pin the exact build below. Xcode 26.x (Swift 6.2 and 6.3) miscompiles the
# implicit isolated deinit that SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor
# produces, and Xcode 16.x (Swift 6.0 and 6.1) cannot parse the explicit
# `isolated deinit`/`nonisolated deinit` the sources now use.
# See docs/known-issues/xcode-26-3-isolated-deinit.md.
#
# Source this file, then call `picky_require_pinned_toolchain`.

# The exact Xcode that releases and the isolated UI gate build with.
PICKY_PINNED_XCODE_VERSION="27.1"
PICKY_PINNED_XCODE_BUILD="27A9275"
# The oldest Swift a local build may use.
PICKY_MINIMUM_SWIFT_VERSION="6.4"

picky_require_pinned_toolchain() {
  local label="${1:-toolchain}"
  local developer_dir="${PICKY_DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
  local swift_binary="${developer_dir}/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift"

  if [ ! -x "$swift_binary" ]; then
    echo "❌ ${label}: no Xcode toolchain at ${developer_dir}." >&2
    echo "   Set PICKY_DEVELOPER_DIR to an Xcode ${PICKY_PINNED_XCODE_VERSION} Contents/Developer path." >&2
    return 127
  fi

  local swift_version
  swift_version="$("$swift_binary" -version 2>/dev/null |
    sed -n 's/.*Swift version \([0-9][0-9.]*\).*/\1/p' | head -1)"

  if [ -z "$swift_version" ] ||
     [ "$(printf '%s\n%s\n' "$swift_version" "$PICKY_MINIMUM_SWIFT_VERSION" | sort -V | head -1)" != "$PICKY_MINIMUM_SWIFT_VERSION" ]; then
    echo "❌ ${label}: ${developer_dir} ships Swift ${swift_version:-unknown}; this project needs Swift ${PICKY_MINIMUM_SWIFT_VERSION} or newer (Xcode ${PICKY_PINNED_XCODE_VERSION})." >&2
    echo "   See docs/known-issues/xcode-26-3-isolated-deinit.md." >&2
    return 1
  fi

  export DEVELOPER_DIR="$developer_dir"
  echo "▶ Toolchain: Swift ${swift_version} (${developer_dir})"
}

# Fails unless DEVELOPER_DIR is exactly the pinned Xcode. Releases and the UI gate call this.
picky_require_exact_pinned_xcode() {
  local label="${1:-toolchain}"
  local actual
  actual="$(xcodebuild -version 2>/dev/null)"
  if [ "$actual" != "Xcode ${PICKY_PINNED_XCODE_VERSION}"$'\n'"Build version ${PICKY_PINNED_XCODE_BUILD}" ]; then
    echo "❌ ${label}: expected Xcode ${PICKY_PINNED_XCODE_VERSION} (${PICKY_PINNED_XCODE_BUILD}) at ${DEVELOPER_DIR:-xcode-select}, got: ${actual}" >&2
    return 1
  fi
}
