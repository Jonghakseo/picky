#!/usr/bin/env bash
# Runs every model as planned (-plan) and with the proposed fixes (-fixed). Not product code.
# Needs Java 11+ and tla2tools.jar (TLA_JAR, default /private/tmp/tla/tla2tools.jar).
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-/private/tmp/tla/tla2tools.jar}"
OUT="${TLA_OUT:-/private/tmp/meeting-tla}"
mkdir -p "$OUT"
for cfg in *-plan.cfg *-fixed.cfg; do
  spec="${cfg%%-*}"
  extra=()
  [[ $cfg == *-plan.cfg ]] && extra=(-continue)
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 4 -deadlock -metadir "$OUT/states-${cfg%.cfg}" \
    "${extra[@]}" -config "$cfg" "$spec" > "$OUT/${cfg%.cfg}.out" 2>&1
  verdict=$(grep -E "Invariant [A-Za-z]+ is violated|Temporal properties were violated|Model checking completed. No error|Error:" "$OUT/${cfg%.cfg}.out" | sort | uniq -c | tr '\n' ';')
  states=$(grep -E "distinct states found" "$OUT/${cfg%.cfg}.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "${cfg%.cfg}: ${verdict:-?} ${states}"
done
