#!/usr/bin/env bash
# Keeps contracts/plugin-catalog/ equal to what the Mac app's plugin rules answer, so that the Host's TypeScript
# (agentd/src/host/plugins/) is compared with Swift and not with itself. Compiles the rules' own source with swiftc; no Xcode project,
# no app, and only a temporary folder is written to.
#
# Usage: scripts/plugin-catalog-fixture/run.sh            record the answers
#        scripts/plugin-catalog-fixture/run.sh --check    fail when they differ; under a second while no input has changed
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RECORDED="contracts/plugin-catalog"
CHECKED="${PICKY_PLUGIN_CATALOG_FIXTURE_CACHE:-$HOME/Library/Caches/Picky/plugin-catalog-fixture}"
WORK="$(mktemp -d "$(cd "${TMPDIR:-/tmp}" && pwd)/picky-plugin-catalog-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

SOURCES=(Picky/App/{PickySkillInstaller,PickyExtensionInstaller,PickyDuplicateResourceTrash,PickyPiInstallation}.swift
  Picky/Hub/Plugins/{PickyPluginLanguageEditions,PickyPluginRecommendation}.swift)
python3 "$HERE/extract.py" > "$WORK/Extracted.swift"
inputs="$({ sw_vers -buildVersion; for file in "$HERE"/*.* "$WORK/Extracted.swift" "${SOURCES[@]}" "$RECORDED"/*; do cat "$file"; echo; done; } | shasum -a 256 | cut -c1-24)"
if [ "${1:-}" = --check ] && [ -e "$CHECKED/$inputs" ]; then
  echo "✅ $RECORDED matches the Swift plugin rules (checked before)"
  exit 0
fi
mkdir "$WORK/answers" "$WORK/scratch"
"$(xcrun --find swiftc)" -sdk "$(xcrun --sdk macosx --show-sdk-path)" -j 2 -swift-version 5 -default-isolation MainActor -suppress-warnings \
  -enable-upcoming-feature InferIsolatedConformances -enable-upcoming-feature NonisolatedNonsendingByDefault \
  -parse-as-library -module-name PluginCatalogFixture -module-cache-path "$WORK/modules" -o "$WORK/record" \
  "${SOURCES[@]}" \
  "$HERE/Stubs.swift" "$HERE/Record.swift" "$WORK/Extracted.swift"
"$WORK/record" "$WORK/answers" "$WORK/scratch"

if [ "${1:-}" = --check ]; then
  if ! diff -ru "$RECORDED" "$WORK/answers"; then
    echo "❌ $RECORDED differs from the Swift plugin rules. Run scripts/plugin-catalog-fixture/run.sh, then the Host's tests:" >&2
    echo "   pnpm --dir agentd exec vitest run src/host/plugins" >&2
    exit 1
  fi
  mkdir -p "$CHECKED"
  find "$CHECKED" -type f -mtime +30 -delete
  touch "$CHECKED/$inputs"
  echo "✅ $RECORDED matches the Swift plugin rules"
else
  rm -rf "$RECORDED"
  cp -R "$WORK/answers" "$RECORDED"
  echo "✅ recorded $RECORDED"
fi
