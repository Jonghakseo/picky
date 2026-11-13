#!/usr/bin/env bash
# VaultFill: round 2's model (logins typed into a tab, one-time codes, enrollment). Same conventions as run.sh.
# TLA_MODES picks the modes (default "r2 fixed"), TLA_REQ the requests in flight (default 1; 2 takes much longer).
# TLA_ALL=1 checks everything in one run per mode instead of one run per violation.
set -u
cd "$(dirname "$0")"
JAR="${TLA_JAR:-$HOME/.cache/tla/tla2tools-1.7.4.jar}"
OUT="${TLA_OUT:-/private/tmp/vault-tla}"
mkdir -p "$OUT"
check() {
  local mode=$1 watch=$2 inv=$3 name="VaultFill-$1-$2-$3"
  { echo "SPECIFICATION Spec"; echo "CONSTANT MAX_REQ = ${TLA_REQ:-1}"; echo "CONSTANT MODE = \"$mode\""; echo "CONSTANT WATCH = \"$watch\""; echo "INVARIANT TypeOK"; echo "INVARIANT $inv"; } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers "${TLA_WORKERS:-4}" -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" VaultFill > "$OUT/$name.out" 2>&1
  local verdict states
  verdict=$(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*|\*\*\*Parse Error\*\*\*" "$OUT/$name.out" | head -1)
  states=$(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/')
  echo "$mode ${watch/none/-} $inv: ${verdict:-?} ($states)"
}
# check_all <mode>: every violation (WATCH = "any") and every state invariant in one run. For a mode expected to pass, and
# for two requests in flight, where one run takes long.
check_all() {
  local mode=$1 name="VaultFill-$1-all"
  { echo "SPECIFICATION Spec"; echo "CONSTANT MAX_REQ = ${TLA_REQ:-1}"; echo "CONSTANT MODE = \"$mode\""; echo 'CONSTANT WATCH = "any"'
    for inv in TypeOK NoViolation GrantsClean WaitingHasOwner TicketHasSession; do echo "INVARIANT $inv"; done; } > "$OUT/$name.cfg"
  rm -rf "$OUT/states-$name"
  java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers "${TLA_WORKERS:-4}" -deadlock -metadir "$OUT/states-$name" \
    -config "$OUT/$name.cfg" VaultFill > "$OUT/$name.out" 2>&1
  echo "$mode all (MAX_REQ=${TLA_REQ:-1}): $(grep -oE "Invariant [A-Za-z]+ is violated|Model checking completed. No error|Error: .*" "$OUT/$name.out" | head -1) ($(grep -E "distinct states found" "$OUT/$name.out" | tail -1 | sed -E 's/.* ([0-9,]+) distinct states found.*/\1 distinct/'))"
}
if [ -n "${TLA_ALL:-}" ]; then for mode in ${TLA_MODES:-fixed}; do check_all "$mode"; done; exit 0; fi
for mode in ${TLA_MODES:-r2 fixed}; do
  for watch in ${TLA_WATCH:-offOrGone subject wrongSite silent external externalEscalated otpGone sessionGone nobodyWaiting stoppedButTyped spurious enrolledAfterStop enrolledForRemovedSession enrolledNobodyWaiting enrolledUnusable}; do
    check "$mode" "$watch" NoViolation
  done
  for inv in GrantsClean WaitingHasOwner TicketHasSession; do check "$mode" none "$inv"; done
done
