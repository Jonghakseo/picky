#!/usr/bin/env bash
# Keeps contracts/markdown/expected.json equal to what Picky's Swift Markdown code makes of contracts/markdown/cases.json, so that the
# TypeScript readers (web/ui/src/room/markdown, web/ui/src/hub/markdown) are compared with Swift and not with themselves. Compiles the
# app's own files with swiftc; no Xcode project, no app.
#
# Usage: scripts/markdown-fixture/run.sh            record the answers
#        scripts/markdown-fixture/run.sh --check    fail when they differ; no compiler while no input has changed
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE/../.."
CACHE="${PICKY_MARKDOWN_FIXTURE_CACHE:-$HOME/Library/Caches/Picky/markdown-fixture}"
[ -e contracts/markdown/expected.json ] || echo '{}' > contracts/markdown/expected.json
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-markdown-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
CASES=contracts/markdown/cases.json
EXPECTED=contracts/markdown/expected.json
SOURCES=(Picky/HUD/Artifacts/PickyReportMarkdownModel.swift Picky/Markdown/PickyBareLinkBounds.swift Picky/Hub/Components/Markdown/PickyMarkdownDocument.swift
  Picky/Markdown/PickyReadingDocument.swift Picky/HUD/PickyMarkdownRhythm.swift Picky/HUD/PickyMarkdownBlockSpacing.swift)

python3 scripts/interaction-fixture/extract.py "Picky/Hub/Components/Markdown/PickyMarkdownEditor.swift::nonisolated enum PickyMarkdownSourceStyle" \
  | sed 's/^import Foundation$/import AppKit; import SwiftUI/' > "$WORK/Extracted.swift"
# The Hub's type sizes, under a name of their own: the file they are in needs the whole design system.
python3 scripts/interaction-fixture/extract.py "Picky/Hub/PickyHubTheme.swift::    enum Typography" | sed 's/enum Typography/enum HubTypography/' > "$WORK/Typography.swift"
hash="$(cat "$HERE"/run.sh "$HERE"/*.swift "$WORK"/*.swift "${SOURCES[@]}" "$CASES" "$EXPECTED" | shasum -a 256 | cut -c1-24)"
if [ "${1:-}" = --check ] && [ -e "$CACHE/$hash" ]; then
  echo "✅ $EXPECTED matches the Swift Markdown code (checked before)"
  exit 0
fi

"$(xcrun --find swiftc)" -sdk "$(xcrun --sdk macosx --show-sdk-path)" -j 2 -swift-version 5 -default-isolation MainActor -suppress-warnings -parse-as-library \
  -module-cache-path "$WORK/modules" -o "$WORK/record" "${SOURCES[@]}" "$HERE"/*.swift "$WORK"/*.swift
"$WORK/record" "$CASES" > "$WORK/expected.json"
if [ "${1:-}" = --check ]; then
  if ! diff -u "$EXPECTED" "$WORK/expected.json"; then
    echo "❌ $EXPECTED differs from the Swift Markdown code. Run scripts/markdown-fixture/run.sh, then the readers' tests:" >&2
    echo "   pnpm --dir agentd exec vitest run ../web/ui/src/room/markdown ../web/ui/src/hub/markdown" >&2
    exit 1
  fi
  mkdir -p "$CACHE"
  touch "$CACHE/$hash"
  echo "✅ $EXPECTED matches the Swift Markdown code"
else
  cp "$WORK/expected.json" "$EXPECTED"
  echo "✅ recorded $EXPECTED"
fi
