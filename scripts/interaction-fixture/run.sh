#!/usr/bin/env bash
# Keeps contracts/voice/port/ equal to what Picky's Swift interaction machines answer, so that the TypeScript port
# (web/client-core/src/interaction/) is compared with Swift and not with itself. Compiles the machines' own files and their own
# tests with swiftc; no Xcode project, no app, nothing on screen.
#
# Usage: scripts/interaction-fixture/run.sh            record the answers
#        scripts/interaction-fixture/run.sh --check    fail when they differ; under a second while no input has changed
#        scripts/interaction-fixture/run.sh --compare <set> <first seed> <count>    print where the two implementations part
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RECORD="scripts/interaction-fixture/run.sh"
CACHE="${PICKY_INTERACTION_FIXTURE_CACHE:-$HOME/Library/Caches/Picky/interaction-fixture}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-interaction-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

# Files compiled whole.
SOURCES=(
  Picky/Interaction/*.swift
  Picky/Overlay/{PickyAnnotationPathGeometry,PickyGuideStepPillPolicy,Pointer/PickyPointerOverlayResolver}.swift
  Picky/Protocol/{PickyVisualNarrationProtocol,PickyNarrationProtocol,PickyReplyReference}.swift
  Picky/Context/PickyContextPacket.swift
  Picky/Companion/Speech/PickySpeechTextSanitizer.swift
  Picky/Companion/Dictation/{BuddyTranscriptionSilenceGuard,PickyTranscriptionVocabulary}.swift
  Picky/Companion/OpenAI/{OpenAIAudioConfiguration,OpenAICompatibleRateLimit}.swift
  Picky/Companion/AzureOpenAI/AzureOpenAIAudioConfiguration.swift
  Picky/Feedback/PickyDiagnosticTextRedactor.swift
  Picky/Meetings/Conversation/PickyTalkMachine.swift
)
TESTS=(PickyTests/{PickyInteractionReducerTests,PickyInteractionStateMachineTests,PickyVoiceInteractionMachineTests,PickyInteractionRuntimeTests,PickyInteractionCoordinatorTests}.swift)

# Single declarations out of files whose other contents need SwiftUI or settings, and the app's own scenario players, so a record is
# what PickyVoiceScenarioTests compares.
STYLE=Picky/Overlay/PickyAnnotationVisualStyle.swift
REPLACE=Picky/Overlay/ReplaceText/PickyReplaceTextStyle.swift
POLICIES=Picky/Companion/CompanionVoicePolicies.swift
INK=Picky/Context/PickyInkContext.swift
SPEECH=Picky/Companion/Speech/PickySpeechPlaybackProvider.swift
ELEVENLABS=Picky/Companion/ElevenLabs/ElevenLabsSpeechPlaybackProvider.swift
TALK=Picky/Meetings/Conversation/PickyConversationTypes.swift
PLAYER=PickyTests/PickyVoiceScenarioTests.swift
python3 "$HERE/extract.py" \
  "Picky/Overlay/PickyGuideTargetRing.swift::nonisolated enum PickyGuideTargetGeometry" \
  "Picky/Debug/PickyInteractionTraceSample.swift::struct PickyInteractionTraceSample" \
  "Picky/Overlay/PickyResponseReadingPosition.swift::struct PickyResponseReadingPosition" \
  "$POLICIES::enum CompanionVoiceState" "$POLICIES::enum CompanionVoicePromptBubbleState" "$POLICIES::struct CompanionVoicePresentationState" \
  "$POLICIES::enum PickyCursorVoiceStatePolicy" "$POLICIES::struct PickyQuickReplyTTSDeduplicator" \
  "$STYLE::struct PickyScreenshotSampleColor" "$STYLE::struct PickyScreenshotColorSampleGrid" "$STYLE::enum PickyAnnotationPaletteRole" "$STYLE::enum PickyAnnotationPaletteResolver" "$STYLE::enum PickyAnnotationKeylineTone" "$STYLE::struct PickyAnnotationVisualStyle" \
  "$REPLACE::struct PickyReplaceTextStyle" "$REPLACE::enum PickyReplaceTextAppearance" "$REPLACE::struct PickyReplaceTextPixels" "$REPLACE::private extension PickyScreenshotSampleColor" "$REPLACE::enum PickyReplaceTextStyleAnalyzer" \
  "Picky/Protocol/PickyInboxProtocol.swift::nonisolated struct PickyInboxItemReference" \
  "Picky/Protocol/PickyMeetingProtocol.swift::nonisolated struct PickyMeetingReference" \
  "$INK::enum PickyInkCaptureSource" "$INK::enum PickyInkMarkKind" "$INK::struct PickyInkMarkContext" \
  "$SPEECH::protocol PickySpeechPlaybackProvider" "$SPEECH::extension PickySpeechPlaybackProvider" "$SPEECH::struct PickySpeechPlaybackMilestone" "$SPEECH::final class PickyMutedSpeechPlaybackProvider" \
  "$ELEVENLABS::enum ElevenLabsSpeechEndpoint" "$ELEVENLABS::struct ElevenLabsSpeechConfiguration" "$ELEVENLABS::enum ElevenLabsSpeechProviderError" "$ELEVENLABS::private extension String" \
  "Picky/Companion/Dictation/BuddyTranscriptionProvider.swift::struct BuddyTranscriptionHints" \
  "$TALK::nonisolated struct PickyConversationUtterance" "$TALK::nonisolated struct PickyConversationSpoken" "$TALK::nonisolated struct PickyConversationCancel" \
  "$TALK::nonisolated struct PickyConversationReplyChunk" "$TALK::nonisolated enum PickyConversationFailure" \
  | sed 's/^import Foundation$/import Foundation; import ImageIO/' > "$WORK/Extracted.swift"
python3 "$HERE/extract.py" \
  "$PLAYER::private struct VoiceScenarioInteractionPlayer" "$PLAYER::private struct VoiceScenarioCursorPlayer" "$PLAYER::private enum VoiceScenarioError" \
  "$PLAYER::private enum VoiceScenarioClock" "$PLAYER::private enum VoiceScenarioEffectField" "$PLAYER::private enum VoiceScenarioEffect {" \
  "$PLAYER::private extension JSONValue" "Picky/Protocol/PickyAgentProtocolCodec.swift::nonisolated enum JSONValue" \
  | sed -e 's/private //' -e 's/^import CoreGraphics$/import CoreGraphics; import Testing/' -e 's/^import Foundation$/import Foundation; @testable import Picky/' > "$WORK/Players.swift"

hash_of() { shasum -a 256 | cut -c1-24; }
SWIFTC="$(xcrun --find swiftc)"
swift_hash="$({ stat -f '%N %m' "$SWIFTC"; cat "$HERE/run.sh" "$HERE"/*.swift "$WORK"/*.swift; for file in "${SOURCES[@]}" "${TESTS[@]}"; do echo "$file"; cat "$file"; done; } | hash_of)"
# The generator follows the TypeScript machines to choose what comes next, so what it runs is an input too: bundled, and nothing else.
for tool in record compare; do
  web/client-core/node_modules/.bin/esbuild "$HERE/$tool.mts" --bundle --platform=node --format=esm --tsconfig=web/client-core/tsconfig.json --log-level=warning --outfile="$WORK/$tool.mjs"
done
all_hash="$({ echo "$swift_hash"; cat "$WORK/record.mjs"; find contracts/voice/port -type f | LC_ALL=C sort | while read -r file; do echo "$file"; cat "$file"; done; } | hash_of)"

if [ "${1:-}" = --check ] && [ -e "$CACHE/checked/$all_hash" ]; then
  echo "✅ contracts/voice/port matches the Swift machines (checked before)"
  exit 0
fi

BUILD="$CACHE/build/$swift_hash"
if [ ! -x "$BUILD/capture" ]; then
  OUT="$WORK/build"; mkdir -p "$OUT"
  # Two jobs at most: this runs beside other work.
  "$SWIFTC" -sdk "$(xcrun --sdk macosx --show-sdk-path)" -j 2 -O -swift-version 5 -default-isolation MainActor -suppress-warnings \
    -enable-upcoming-feature InferIsolatedConformances -enable-upcoming-feature NonisolatedNonsendingByDefault \
    -module-name Picky -enable-testing -parse-as-library -emit-module -emit-module-path "$OUT/Picky.swiftmodule" \
    -emit-library -static -o "$OUT/libPicky.a" -module-cache-path "$OUT/modules" "${SOURCES[@]}" "$HERE/Stubs.swift" "$WORK/Extracted.swift"
  DEV="$(xcode-select -p)/Platforms/MacOSX.platform/Developer"
  FLAGS=(-sdk "$(xcrun --sdk macosx --show-sdk-path)" -j 2 -O -swift-version 5 -suppress-warnings -parse-as-library -default-isolation MainActor -I "$OUT" -L "$OUT" -lPicky
    -F "$DEV/Library/Frameworks" -Xlinker -rpath -Xlinker "$DEV/Library/Frameworks" -Xlinker -rpath -Xlinker "$DEV/usr/lib"
    -plugin-path "$(dirname "$SWIFTC")/../lib/swift/host/plugins/testing" -module-cache-path "$OUT/modules")
  "$SWIFTC" "${FLAGS[@]}" -o "$OUT/harness" "$HERE/Harness.swift" "$HERE/Canonical.swift" "$HERE/Pure.swift" "$HERE/Speech.swift" "$WORK/Players.swift"
  "$SWIFTC" "${FLAGS[@]}" -o "$OUT/capture" "$HERE/Capture.swift" "${TESTS[@]}"
  mkdir -p "$BUILD"
  find "$CACHE/build" -mindepth 1 -maxdepth 1 -mtime +7 -exec rm -rf {} +
  mv "$OUT/harness" "$OUT/capture" "$BUILD/"
fi

if [ "${1:-}" = --compare ]; then
  node "$WORK/compare.mjs" "$BUILD/harness" "${@:2}"
  exit
fi
node "$WORK/record.mjs" "$BUILD" "$WORK/port" "$WORK/capture.json"
if [ "${1:-}" = --check ]; then
  if ! diff -ru contracts/voice/port "$WORK/port"; then
    echo "❌ contracts/voice/port differs from the Swift interaction machines or their tests. Run $RECORD, then the port's tests:" >&2
    echo "   pnpm --dir agentd exec vitest run ../web/client-core/src/interaction" >&2
    exit 1
  fi
  mkdir -p "$CACHE/checked"
  find "$CACHE/checked" -type f -mtime +30 -delete
  touch "$CACHE/checked/$all_hash"
  echo "✅ contracts/voice/port matches the Swift machines"
else
  rm -rf contracts/voice/port
  cp -R "$WORK/port" contracts/voice/port
  echo "✅ recorded contracts/voice/port"
fi
