#!/usr/bin/env bash
# Runs one command while holding a machine-wide lock, so parallel meeting-mode workers never run two Xcode builds at once.
# Usage: tools/meeting-spike/xcode-lock.sh xcodebuild ...
set -u
LOCK=/private/tmp/picky-meeting-xcode.lock
until mkdir "$LOCK" 2>/dev/null; do
  owner=$(cat "$LOCK/pid" 2>/dev/null || true)
  if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  sleep 15
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
"$@"
