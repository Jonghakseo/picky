#!/usr/bin/env bash
# Keeps contracts/remote-access/swift-answers.json equal to what the Mac app's remote access code answers, so that the Host's port
# (agentd/src/host/remote-access/) is compared with Swift and not with itself. Compiles the app's own files with swiftc; no Xcode
# project, no app, nothing on screen, no network.
#
# Usage: scripts/remote-access-fixture/run.sh [--check]
#   To add a case, add it to cases.mjs and run this without --check.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
FIXTURE="contracts/remote-access/swift-answers.json"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-remote-access-fixture.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

CONTROLLER=Picky/Remote/PickyRemoteAccessController.swift
{
  python3 scripts/interaction-fixture/extract.py \
    "$CONTROLLER::enum PickyTelegramBotToken" "$CONTROLLER::enum PickyTelegramConnectionCode" \
    "Picky/Remote/PickyCloudflareQuickTunnel.swift::enum PickyQuickTunnelLogParser" "Picky/DeviceControl/PickyCuaEngineParsing.swift::extension JSONValue"
  echo "enum TelegramLink {"
  python3 scripts/interaction-fixture/extract.py "$CONTROLLER::    static func telegramAppURL" | sed '/^import /d'
  echo "}"
} > "$WORK/Extracted.swift"

node "$HERE/cases.mjs" > "$WORK/cases.json"
swiftc -swift-version 5 -default-isolation MainActor -suppress-warnings -module-cache-path "$WORK/modules" -o "$WORK/record" \
  "$HERE/main.swift" "$WORK/Extracted.swift" \
  Picky/Remote/{PickyEntranceReachability,PickyRemoteActivityLog,PickyRemoteTailscale}.swift \
  Picky/App/Settings/PickyRemoteAccessSettings.swift Picky/Protocol/PickyAgentProtocolCodec.swift
"$WORK/record" "$WORK/cases.json" "$WORK" > "$WORK/recorded.json"

if [ "${1:-}" = --check ]; then
  if ! cmp -s "$FIXTURE" "$WORK/recorded.json"; then
    echo "❌ $FIXTURE differs from the Swift remote access code. Run scripts/remote-access-fixture/run.sh, then the port's test:" >&2
    echo "   pnpm --dir agentd exec vitest run src/host/remote-access/swift-answers.test.ts" >&2
    exit 1
  fi
  echo "✅ $FIXTURE matches the Swift remote access code"
else
  cp "$WORK/recorded.json" "$FIXTURE"
  echo "✅ recorded $FIXTURE"
fi
