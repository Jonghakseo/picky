#!/usr/bin/env bash
# Keeps contracts/ui-theme/theme-documents.json equal to what the Swift theme code resolves its documents to, so the web's
# reading of the same documents (web/ui/src/desktop/theme.test.ts) is compared with Swift and not with itself.
# Compiles the theme's own files with swiftc; no Xcode project, no app, nothing on screen.
#
# Usage: scripts/ui-theme-fixture/run.sh [--check]
#   To add a case, write its "name" and "document" into the file and run this without --check.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURE="$ROOT/contracts/ui-theme/theme-documents.json"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-ui-theme-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

swiftc -suppress-warnings -module-cache-path "$WORK/modules" -o "$WORK/record" \
  "$ROOT/scripts/ui-theme-fixture/main.swift" \
  "$ROOT"/Picky/Theme/{PickyThemeColor,PickyColorToken,PickyThemeDocument,PickyThemePalette,PickyImageSlot}.swift \
  "$ROOT/Picky/Protocol/PickyAgentProtocolCodec.swift"
"$WORK/record" "$FIXTURE" > "$WORK/recorded.json"

if [ "${1:-}" = "--check" ]; then
  if ! diff -u "$FIXTURE" "$WORK/recorded.json"; then
    echo "❌ contracts/ui-theme/theme-documents.json differs from the Swift theme code. Run scripts/ui-theme-fixture/run.sh" >&2
    exit 1
  fi
  echo "✅ theme-documents.json matches the Swift theme code"
else
  cp "$WORK/recorded.json" "$FIXTURE"
  echo "✅ recorded $FIXTURE"
fi
