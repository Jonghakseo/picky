#!/usr/bin/env bash
# Keeps contracts/meeting-transcription/swift-answers.json equal to what the Mac app's transcription rules answer (what goes to Groq,
# what Groq's answer means, whose voice a line is), so that the client's port (web/client-core/src/meeting-transcription/) is compared
# with Swift and not with itself. Compiles the app's own files with swiftc; no Xcode project, no app, no audio, no network.
#
# Usage: scripts/meeting-transcription-fixture/run.sh [--check]
#   To add a case, add it to cases.mjs and run this without --check.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
FIXTURE="contracts/meeting-transcription/swift-answers.json"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-meeting-transcription-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

SOURCES=Picky/Meetings/Transcription
CAPTURE=Picky/Meetings/Capture/PickyMeetingCaptureTypes.swift
python3 scripts/interaction-fixture/extract.py \
  "$SOURCES/PickyMeetingGroqTranscriber.swift::nonisolated struct PickyGroqTranscriptionProgress" \
  "$SOURCES/PickyGroqTranscriptionClient.swift::nonisolated enum PickyGroqVerboseJSON" \
  "$CAPTURE::nonisolated enum PickyMeetingTrackRole" "$CAPTURE::nonisolated enum PickyMeetingTrackSpeaker" "$CAPTURE::nonisolated struct PickyMeetingTrackFile" \
  > "$WORK/Extracted.swift"

node "$HERE/cases.mjs" > "$WORK/cases.json"
swiftc -swift-version 5 -default-isolation MainActor -suppress-warnings -module-cache-path "$WORK/modules" -o "$WORK/record" \
  "$HERE/main.swift" "$WORK/Extracted.swift" "$SOURCES"/{PickyGroqChunkPlanner,PickyGroqAudioBudget,PickyMeetingTranscriptionTypes,PickyMeetingVoiceAttribution}.swift \
  Picky/Meetings/Capture/PickyMeetingAudioLevels.swift
"$WORK/record" "$WORK/cases.json" "$WORK" > "$WORK/recorded.json"

if [ "${1:-}" = --check ]; then
  if ! cmp -s "$FIXTURE" "$WORK/recorded.json"; then
    echo "❌ $FIXTURE differs from the Swift transcription code. Run scripts/meeting-transcription-fixture/run.sh, then the port's test:" >&2
    echo "   pnpm --dir agentd exec vitest run ../web/client-core/src/meeting-transcription/swift-answers.test.ts" >&2
    exit 1
  fi
  echo "✅ $FIXTURE matches the Swift transcription code"
else
  cp "$WORK/recorded.json" "$FIXTURE"
  echo "✅ recorded $FIXTURE"
fi
