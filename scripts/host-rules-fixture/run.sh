#!/usr/bin/env bash
# Keeps contracts/host-rules/ equal to what the Mac app's Swift code answers, so that the Host's TypeScript ports (activity ledger and
# medals, the Vault's CSV import, its one-time codes) are compared with Swift and not with themselves. Compiles the app's own files with swiftc; no Xcode
# project, no app, nothing on screen. `inputs.mjs` makes the questions, `main.swift` has the app's code answer them.
#
# Usage: scripts/host-rules-fixture/run.sh            record the answers
#        scripts/host-rules-fixture/run.sh --check    fail when they differ; under a second while no input has changed
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-host-rules-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

SOURCES=(
  Picky/Hub/Statistics/{PickyHubActivityLedger,PickyHubBadges,PickyHubStatisticsModels}.swift
  Picky/Vault/Import/{PickyVaultCSVReader,PickyVaultImportCandidate,PickyVaultImportPlan}.swift
  Picky/Vault/PickyTOTP.swift
)
# Single declarations out of files whose other contents need SwiftUI views or settings.
VAULT=Picky/Protocol/PickyVaultProtocol.swift
HIGHLIGHTS=Picky/Hub/Statistics/PickyHubStatisticsHighlights.swift
python3 scripts/interaction-fixture/extract.py \
  "$HIGHLIGHTS::struct PickyHubActivityDay" "$HIGHLIGHTS::struct PickyHubActivityCalendar" \
  "$HIGHLIGHTS::struct PickyHubHourPattern" "$HIGHLIGHTS::enum PickyHubRhythmPolicy" \
  "$VAULT::nonisolated enum PickyVaultKind" "$VAULT::nonisolated enum PickyVaultSubject" "$VAULT::nonisolated enum PickyVaultApproval" \
  "$VAULT::nonisolated struct PickyVaultTarget" "$VAULT::nonisolated struct PickyVaultOtpSettings" "$VAULT::nonisolated struct PickyVaultSource" \
  "$VAULT::nonisolated struct PickyVaultItem" \
  "Picky/Vault/PickyVaultFormPolicy.swift::enum PickyVaultFormIssue" \
  "Picky/Vault/PickyVaultFormPolicy.swift::nonisolated enum PickyVaultFormPolicy" > "$WORK/Extracted.swift"
{
  echo "enum PickyVaultOtpHandoff {"
  python3 scripts/interaction-fixture/extract.py "Picky/Vault/PickyVaultOtpSupport.swift::    static func instruction" | sed '/^import /d'
  echo "}"
} >> "$WORK/Extracted.swift"

CHECKED="${PICKY_HOST_RULES_FIXTURE_CACHE:-$HOME/Library/Caches/Picky/host-rules-fixture}/checked"
hash="$({ xcrun swiftc --version 2>/dev/null; for file in "${SOURCES[@]}" "$WORK/Extracted.swift" "$HERE"/*.{sh,swift,mjs} contracts/host-rules/*; do [ -f "$file" ] && basename "$file" && cat "$file"; done; } | shasum -a 256 | cut -c1-24)"
if [ "${1:-}" = --check ] && [ -e "$CHECKED/$hash" ]; then
  echo "✅ contracts/host-rules matches the Swift code (checked before)"
  exit 0
fi

"$(xcrun --find swiftc)" -sdk "$(xcrun --sdk macosx --show-sdk-path)" -j 2 -O -swift-version 5 -default-isolation MainActor -suppress-warnings \
  -module-cache-path "$WORK/modules" -o "$WORK/recorder" "${SOURCES[@]}" "$WORK/Extracted.swift" "$HERE/Stubs.swift" "$HERE/main.swift"
mkdir "$WORK/out"
node "$HERE/inputs.mjs" "$WORK/recorder" "$WORK/out"

if [ "${1:-}" = --check ]; then
  if ! diff -r contracts/host-rules "$WORK/out" > "$WORK/diff"; then
    head -c 2000 "$WORK/diff" >&2
    echo "❌ contracts/host-rules differs from the Swift code. Run scripts/host-rules-fixture/run.sh, then the ports' tests:" >&2
    echo "   pnpm --dir agentd exec vitest run src/host/activity-ledger-port.test.ts src/host/vault-import-port.test.ts src/host/vault-otp-port.test.ts" >&2
    exit 1
  fi
  mkdir -p "$CHECKED"
  find "$CHECKED" -type f -mtime +30 -delete
  touch "$CHECKED/$hash"
  echo "✅ contracts/host-rules matches the Swift code"
else
  rm -rf contracts/host-rules
  cp -R "$WORK/out" contracts/host-rules
  echo "✅ recorded contracts/host-rules"
fi
