#!/bin/bash
# Shared helpers for the window-indicator PoC scenarios. SRC holds the sources; P (the work folder, built by
# build.sh) holds the binaries, fifos, window ids, and the throwaway Chrome profile; OUT gets logs and captures.
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
P="${WI_POC_WORK:-$(cd "$SRC/../.." && pwd)/build/window-indicator-poc}"
OUT="$P/out"
[ -x "$P/target" ] || { echo "Run $SRC/build.sh first" >&2; exit 1; }
mkdir -p "$OUT"
cd "$P" || exit 1

start_target() { # name -> fd 3 (first app) or 5 (second app)
  local name=$1 fd=$2
  rm -f "$P/$name.fifo" "$P/$name-ids.json"; mkfifo "$P/$name.fifo"
  ./target "$OUT/${RUN:-run}-$name.log" "$P/$name-ids.json" < "$P/$name.fifo" &
  eval "${name}_PID=$!"
  eval "exec $fd>$P/$name.fifo"
}
t() { echo "$*" >&3; }   # first target app
t2() { echo "$*" >&5; }  # second target app (another process, covers the first)
wid() { python3 -c "import json,sys; print(json.load(open('$P/$1-ids.json'))['$2'])"; }

start_overlay() { # window-id log-name extra-args... -> fd 4
  local id=$1 name=$2; shift 2
  rm -f "$P/ov.fifo"; mkfifo "$P/ov.fifo"
  ./overlay --window "$id" --log "$OUT/$name.log" "$@" < "$P/ov.fifo" &
  OV_PID=$!
  exec 4>"$P/ov.fifo"
}
o() { echo "$*" >&4; }
stop_overlay() { o quit 2>/dev/null; exec 4>&-; sleep 0.3; kill "$OV_PID" 2>/dev/null; wait "$OV_PID" 2>/dev/null; }
stop_targets() {
  t quit 2>/dev/null; exec 3>&-
  [ -n "${occ_PID:-}" ] && { t2 quit 2>/dev/null; exec 5>&-; }
  sleep 0.3; kill ${tgt_PID:-} ${occ_PID:-} 2>/dev/null; wait ${tgt_PID:-} ${occ_PID:-} 2>/dev/null
}
# shot name x y w h (CG points, top-left of the primary display)
shot() { [ "${CAPTURE:-0}" = 1 ] && "$P/capture" "$OUT/$1.png" "$2" "$3" "$4" "$5"; true; }
z() { ./zorder ids "$@"; }
