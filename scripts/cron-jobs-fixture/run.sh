#!/usr/bin/env bash
# Keeps contracts/cron-jobs/ equal to what the Mac app's readers of Cron's files answer, so that the Host's TypeScript
# (agentd/src/host/cron-jobs/cron-jobs-reader.ts) is compared with Swift and not with itself. Compiles the readers' own source with swiftc;
# no Xcode project, no app, and only a temporary folder is written to.
#
# Usage: scripts/cron-jobs-fixture/run.sh            record the answers
#        scripts/cron-jobs-fixture/run.sh --check    fail when they differ; under a second while no input has changed
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RECORDED="contracts/cron-jobs"
CHECKED="${PICKY_CRON_JOBS_FIXTURE_CACHE:-$HOME/Library/Caches/Picky/cron-jobs-fixture}"
WORK="$(mktemp -d "$(cd "${TMPDIR:-/tmp}" && pwd -P)/picky-cron-jobs-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

SOURCES=(Picky/App/{PickyCronJobReader,PickyCronJobContentReader,PickyPiInstallation}.swift)
python3 scripts/interaction-fixture/extract.py "Picky/Hub/PickyCronJobRecovery.swift::enum PickyCronJobRecovery {" > "$WORK/Extracted.swift"
inputs="$({ sw_vers -buildVersion; for file in "$HERE"/*.* "$WORK/Extracted.swift" "${SOURCES[@]}" "$RECORDED"/*; do cat "$file"; echo; done; } | shasum -a 256 | cut -c1-24)"
if [ "${1:-}" = --check ] && [ -e "$CHECKED/$inputs" ]; then
  echo "✅ $RECORDED matches the Swift readers (checked before)"
  exit 0
fi
mkdir "$WORK/answers" "$WORK/scratch"
node "$HERE/cases.mjs" "$WORK/answers/cases.json"
"$(xcrun --find swiftc)" -sdk "$(xcrun --sdk macosx --show-sdk-path)" -j 2 -swift-version 5 -default-isolation MainActor -suppress-warnings \
  -enable-upcoming-feature InferIsolatedConformances -enable-upcoming-feature NonisolatedNonsendingByDefault \
  -module-name CronJobsFixture -module-cache-path "$WORK/modules" -o "$WORK/record" \
  "${SOURCES[@]}" "$HERE/Stubs.swift" "$HERE/main.swift" "$WORK/Extracted.swift"
"$WORK/record" "$WORK/answers/cases.json" "$WORK/scratch" "$WORK/answers/answers.json"

if [ "${1:-}" = --check ]; then
  if ! diff -ru "$RECORDED" "$WORK/answers"; then
    echo "❌ $RECORDED differs from the Swift readers. Run scripts/cron-jobs-fixture/run.sh, then the Host's tests:" >&2
    echo "   pnpm --dir agentd exec vitest run src/host/cron-jobs" >&2
    exit 1
  fi
  mkdir -p "$CHECKED"
  find "$CHECKED" -type f -mtime +30 -delete
  touch "$CHECKED/$inputs"
  echo "✅ $RECORDED matches the Swift readers"
else
  rm -rf "$RECORDED"
  cp -R "$WORK/answers" "$RECORDED"
  echo "✅ recorded $RECORDED"
fi
