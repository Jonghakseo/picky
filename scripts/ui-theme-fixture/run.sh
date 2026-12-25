#!/usr/bin/env bash
# Keeps what TypeScript knows of a user theme equal to Picky's Swift theme code, so its tests compare with Swift and not with itself:
# - contracts/ui-theme/theme-documents.json: the colors and images a document draws (web/ui/src/desktop/theme.test.ts);
# - contracts/ui-theme/theme-answers.json: what `picky ui-theme-*` is answered, and which SVG files are refused (agentd/src/features/ui-theme/);
# - agentd/src/features/ui-theme/token-table.generated.ts: the table of colors and image slots;
# - agentd/src/features/ui-theme/symbol-names.generated.ts: the symbols a theme may name, from the icons Windows has for them.
# Compiles the theme's own files with swiftc; no Xcode project, no app, nothing on screen.
#
# Usage: scripts/ui-theme-fixture/run.sh [--check]
#   To add a case, write its input ("name" and "document", "value" or "svg") into the file and run this without --check.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOST="$ROOT/agentd/src/features/ui-theme"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-ui-theme-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

swiftc -suppress-warnings -module-cache-path "$WORK/modules" -o "$WORK/record" \
  "$ROOT"/scripts/ui-theme-fixture/{main,Answers}.swift \
  "$ROOT"/Picky/Theme/{PickyThemeColor,PickyColorToken,PickyThemeDocument,PickyThemePalette,PickyImageSlot,PickyThemeSettings,PickyThemeSVGInspector}.swift \
  "$ROOT/Picky/Protocol/PickyAgentProtocolCodec.swift"

STATUS=0
keep() {
  local recorded="$1" file="$2"
  if [ "$MODE" != "--check" ]; then
    cp "$recorded" "$file"
    echo "✅ recorded ${file#"$ROOT/"}"
  elif diff -u "$file" "$recorded"; then
    echo "✅ ${file#"$ROOT/"} matches"
  else
    echo "❌ ${file#"$ROOT/"} differs from its source. Run scripts/ui-theme-fixture/run.sh" >&2
    STATUS=1
  fi
}
MODE="${1:-}"

"$WORK/record" "$ROOT/contracts/ui-theme/theme-documents.json" > "$WORK/documents.json"
keep "$WORK/documents.json" "$ROOT/contracts/ui-theme/theme-documents.json"
"$WORK/record" --answers "$ROOT/contracts/ui-theme/theme-answers.json" > "$WORK/answers.json"
keep "$WORK/answers.json" "$ROOT/contracts/ui-theme/theme-answers.json"
"$WORK/record" --table > "$WORK/table.ts"
keep "$WORK/table.ts" "$HOST/token-table.generated.ts"
node "$ROOT/scripts/ui-theme-fixture/symbol-names.mjs" > "$WORK/symbols.ts"
keep "$WORK/symbols.ts" "$HOST/symbol-names.generated.ts"
exit "$STATUS"
