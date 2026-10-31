#!/bin/bash
# Re-check after the fixes: maximized window, mostly covered window, full screen.
RUN=fix; source "$(dirname "$0")/lib.sh"
OUT="$OUT/live"; CAPTURE=1
cap() { "$P/capture" "$OUT/$1.png" "$2" "$3" "$4" "$5" >/dev/null 2>&1; echo "  shot $1"; }
trap 'stop_overlay 2>/dev/null; stop_targets 2>/dev/null' EXIT
start_target tgt 3; start_target occ 5
echo "== maximized on DELL (fills the usable area under the menu bar)"
t window M titled 1728 -228 1920 1050; sleep 1.2; M=$(wid tgt M)
start_overlay "$M" fix-maximized --sharing readonly; sleep 1.2
cap fix-maximized-top 1728 -258 1920 120
cap fix-maximized-bottomright 3448 722 200 100
stop_overlay; t close M
echo "== mostly covered, then half covered"
t window A titled 1950 60 600 400; sleep 1.0; A=$(wid tgt A)
t2 window B titled 1900 20 800 480; sleep 1.0
start_overlay "$A" fix-covered --sharing readonly; sleep 1.5
cap fix-mostly-covered 1850 -30 900 600
t2 move B 2250 20; sleep 1.5
cap fix-half-covered 1850 -30 900 600
stop_overlay; t2 close B
echo "== full screen"
start_overlay "$A" fix-fullscreen --sharing readonly; sleep 1.0
t fullscreen A; sleep 4.5
cap fix-fullscreen 1728 -258 1920 1080
./zorder | head -3 | sed 's/^/  /'
t fullscreen A; sleep 3.0
stop_overlay
