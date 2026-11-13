#!/usr/bin/env bash
# Checks the Vault model in three modes: the first draft of the design (draft), the first implementation (old), and the
# code as it is (fixed). Not product code. Needs Java 11+ and tla2tools.jar (TLA_JAR, default ~/.cache/tla/tla2tools-1.7.4.jar).
# Every violation runs on its own: the model keeps one ghost flag, named by WATCH, and TLC stops at the first invariant it finds broken.
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-$HOME/.cache/tla/tla2tools-1.7.4.jar}"
OUT="${TLA_OUT:-/private/tmp/vault-tla}"
mkdir -p "$OUT"
# check <mode> <watch> <invariant>
check() {
  local mode=$1 watch=$2 inv=$3 name="VaultUse-$1-$2-$3"
  { cat VaultUse.cfg; echo "CONSTANT MODE = \"$mode\""; echo "CONSTANT WATCH = \"$watch\""; echo "INVARIANT $inv"; } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers "${TLA_WORKERS:-4}" -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" VaultUse > "$OUT/$name.out" 2>&1
  local verdict states
  verdict=$(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*" "$OUT/$name.out" | head -1)
  states=$(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "$mode ${watch/none/-} $inv: ${verdict:-?} ($states)"
}
for mode in ${TLA_MODES:-draft old fixed}; do
  for watch in offOrGone subject target silent external externalEscalated sessionGone nobodyWaiting stoppedButSent spurious; do
    check "$mode" "$watch" NoViolation
  done
  for inv in GrantsClean NoticeHasOwner TicketHasSession TicketHasItem; do check "$mode" none "$inv"; done
done
