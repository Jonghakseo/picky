#!/usr/bin/env bash
# Checks every invariant of both models against the code as it was (old) and as it is (fixed). Not product code.
# Needs Java 11+ and tla2tools.jar (TLA_JAR, default ~/.cache/tla/tla2tools-1.7.4.jar). Each invariant runs on its own,
# because TLC stops at the first one it finds violated.
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-$HOME/.cache/tla/tla2tools-1.7.4.jar}"
OUT="${TLA_OUT:-/private/tmp/github-connector-tla}"
mkdir -p "$OUT"
# check <module> <mode> <invariant> [cfg]. PrAutoConflict.cfg is PrAutoPolicy with merge conflicts on and fewer events, because
# the merge state multiplies the states (the full bounds with conflicts pass 87 million states per invariant).
check() {
  local spec=$1 mode=$2 inv=$3 cfg=${4:-$1} name="${4:-$1}-$2-$3"
  { cat "$cfg.cfg"; echo "CONSTANT MODE = \"$mode\""; echo "INVARIANT $inv"; } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 4 -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" "$spec" > "$OUT/$name.out" 2>&1
  local verdict
  verdict=$(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*" "$OUT/$name.out" | head -1)
  local states
  states=$(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "$spec $mode $inv: ${verdict:-?} ($states)"
}
for mode in old fixed; do
  for inv in InvNoStall InvNoStallEvents InvNoBadMsg InvBatchWindow; do check PrAutoPolicy "$mode" "$inv"; done
  for inv in InvNoResurrect InvNoLostToggle InvNoSendAfterOff InvNoResend InvCursorForward InvNoLostEvent; do check PrAutoRaces "$mode" "$inv"; done
done
for mode in old conflict1 fixed; do
  for inv in InvNoStall InvNoBadMsg InvBatchWindow InvNoStallConflict InvNoStaleConflict; do check PrAutoPolicy "$mode" "$inv" PrAutoConflict; done
done
