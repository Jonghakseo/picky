#!/usr/bin/env bash
# Checks the auto delivery rules: the first plan ("plan"), a steer with a deadline that stops the turn with the queue left as
# it is ("deadline"), and the rules as built ("built"), then the built rules with one piece taken away. Not product code.
# Needs Java 11+ and tla2tools.jar (TLA_JAR, default ~/.cache/tla/tla2tools-1.7.4.jar).
# TLC stops at the first invariant it finds broken, so each one runs on its own.
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-$HOME/.cache/tla/tla2tools-1.7.4.jar}"
OUT="${TLA_OUT:-/private/tmp/pickle-input-route-tla}"
mkdir -p "$OUT"
INVARIANTS="NoDuplicate OrderKept BoundedWait NoKillShortBatch NoRunAfterStop NoDeadDelivery NoStranded NoLoss"
# check <label> <mode> <serial> <stop-cancels> <follow-up-waits> <invariant>
check() {
  local label=$1 mode=$2 serial=$3 cancels=$4 waits=$5 inv=$6 name="PickleInputRoute-$1-$6"
  {
    echo "SPECIFICATION Spec"
    echo "CONSTANT K = ${TLA_K:-2}"; echo "CONSTANT N = ${TLA_N:-2}"; echo "CONSTANT MAX_T = ${TLA_MAX_T:-5}"
    echo "CONSTANT MODE = \"$mode\""; echo "CONSTANT SERIAL = $serial"; echo "CONSTANT STOP_CANCELS = $cancels"
    echo "CONSTANT FOLLOWUP_WAITS = $waits"
    echo "INVARIANT $inv"
  } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers "${TLA_WORKERS:-4}" -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" PickleInputRoute > "$OUT/$name.out" 2>&1
  local verdict states
  verdict=$(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*" "$OUT/$name.out" | head -1)
  states=$(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "$label $inv: ${verdict:-?} ($states)"
}
run() { for inv in ${TLA_INVARIANTS:-$INVARIANTS}; do check "$@" "$inv"; done; }
for label in ${TLA_CASES:-plan deadline built built-unordered built-stop-keeps built-followup-skips}; do
  case "$label" in
    plan) run plan plan FALSE FALSE FALSE ;;
    deadline) run deadline deadline TRUE TRUE FALSE ;;
    built) run built built TRUE TRUE TRUE ;;
    built-unordered) run built-unordered built FALSE TRUE TRUE ;;
    built-stop-keeps) run built-stop-keeps built TRUE FALSE TRUE ;;
    built-followup-skips) run built-followup-skips built TRUE TRUE FALSE ;;
  esac
done
