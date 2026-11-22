#!/usr/bin/env bash
# Checks the virtual meeting's talk loop in five modes: the first design (draft), sentences tagged with their turn (tagged),
# settling on pause with the old resume turn (settled), keeping the app's own turn on resume (turned), and the rules as built (full). Not product code. Needs Java 11+ and tla2tools.jar (TLA_JAR, default ~/.cache/tla/tla2tools-1.7.4.jar).
# TLC stops at the first invariant it finds broken, so each one runs on its own.
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-$HOME/.cache/tla/tla2tools-1.7.4.jar}"
OUT="${TLA_OUT:-/private/tmp/virtual-talk-tla}"
mkdir -p "$OUT"
# check <mode> <opens> <invariant>
check() {
  local mode=$1 opens=$2 inv=$3 name="VirtualTalk-$1-$2-$3"
  { cat VirtualTalk.cfg; echo "CONSTANT MODE = \"$mode\""; echo "CONSTANT OPENS = $opens"; echo "INVARIANT $inv"; } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers "${TLA_WORKERS:-4}" -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" VirtualTalk > "$OUT/$name.out" 2>&1
  local verdict states
  verdict=$(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*" "$OUT/$name.out" | head -1)
  states=$(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "$mode opens=$opens $inv: ${verdict:-?} ($states)"
}
for mode in ${TLA_MODES:-draft tagged settled turned full}; do
  for opens in ${TLA_OPENS:-TRUE FALSE}; do
    for inv in NoStaleSpeech NoStuckWaiting NoUnanswered HeardIsWritten TranscriptInOrder AgreeAtRest; do check "$mode" "$opens" "$inv"; done
  done
done
