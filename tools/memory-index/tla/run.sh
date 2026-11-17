#!/usr/bin/env bash
# Checks the memory index model in three modes: the section rebuilt every turn (live), the first rule on sections
# (marker), and the code as it is (fixed). Not product code.
# Needs Java 11+ and tla2tools.jar (TLA_JAR, default ~/.cache/tla/tla2tools-1.7.4.jar).
# Every invariant runs on its own: TLC stops at the first one it finds broken.
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-$HOME/.cache/tla/tla2tools-1.7.4.jar}"
OUT="${TLA_OUT:-/private/tmp/memory-index-tla}"
mkdir -p "$OUT"
# check <mode> <invariant>
check() {
  local mode=$1 inv=$2 name="MemoryIndex-$1-$2"
  {
    echo "SPECIFICATION Spec"
    echo "CONSTANTS"
    echo "  N_TITLES = ${TLA_TITLES:-2}"
    echo "  MAX_LOG = ${TLA_LOG:-8}"
    echo "  MAX_CHANGES = ${TLA_CHANGES:-2}"
    echo "  MODE = \"$mode\""
    echo "INVARIANT TypeOK"
    echo "INVARIANT $inv"
  } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers "${TLA_WORKERS:-4}" -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" MemoryIndex > "$OUT/$name.out" 2>&1
  local verdict states
  verdict=$(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*" "$OUT/$name.out" | head -1)
  states=$(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "$mode $inv: ${verdict:-?} ($states)"
}
for mode in ${TLA_MODES:-live marker fixed}; do
  for inv in BeliefMatches NoNoise ListOnlyWhenOwed; do check "$mode" "$inv"; done
done
