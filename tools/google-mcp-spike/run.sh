#!/bin/bash
# usage: SPIKE_ACCOUNT=<account> [SPIKE_OTHER_ACCOUNT=<second account>] ./run.sh <workspace.mjs|gmail.mjs> [sections]
# Run from anywhere; needs agentd built (pnpm --dir agentd run build) and Picky running for `picky chrome`.
HERE="$(cd "$(dirname "$0")" && pwd)"; cd "$HERE/../.."; rm -f /tmp/picky-probe-authurl /tmp/picky-probe.log
(ONLY="$2" node "$HERE/$(basename "$1")" > /tmp/picky-probe.log 2>&1 &)
"$HERE/consent.sh" | tail -1
for i in $(seq 1 150); do pgrep -f "$(basename "$1")" >/dev/null || break; sleep 2; done
cat /tmp/picky-probe.log
