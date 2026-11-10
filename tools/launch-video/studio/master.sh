#!/usr/bin/env bash
# Renders the four masters (60 s film and 20 s cut, Korean and English) at
# 1920x1080, 60 fps, and brings each one's sound to -14 LUFS.
#
#   studio/master.sh            all four
#   studio/master.sh Film-en    one composition
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
OUT="$ROOT/build/launch-video/out"
mkdir -p "$OUT"
cd "$SCRIPT_DIR/.."

name_of() {
  case "$1" in
    Film-ko) echo picky-launch-ko-60s ;;
    Film-en) echo picky-launch-en-60s ;;
    Cut-ko) echo picky-launch-ko-20s ;;
    Cut-en) echo picky-launch-en-20s ;;
    *) echo "❌ master: unknown composition $1" >&2; exit 64 ;;
  esac
}

for composition in "${@:-Film-ko Film-en Cut-ko Cut-en}"; do
  for id in $composition; do
    name="$(name_of "$id")"
    raw="$OUT/$name.raw.mp4"
    echo "▶ $id"
    pnpm exec remotion render src/index.ts "$id" "$raw" --image-format=jpeg --jpeg-quality=95 --crf=16 --log=error
    # Two passes: measure, then apply the measured values, so the gain is linear and
    # the music's dynamics are left alone.
    stats="$(ffmpeg -hide_banner -i "$raw" -af loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json -f null - 2>&1 | sed -n '/^{/,/^}/p')"
    value() { echo "$stats" | sed -n "s/.*\"$1\" : \"\(.*\)\".*/\1/p"; }
    ffmpeg -v error -y -i "$raw" -c:v copy -c:a aac -b:a 256k -ar 48000 \
      -af "loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=$(value input_i):measured_TP=$(value input_tp):measured_LRA=$(value input_lra):measured_thresh=$(value input_thresh):offset=$(value target_offset):linear=true" \
      -movflags +faststart "$OUT/$name.mp4"
    rm -f "$raw"
    echo "✅ $OUT/$name.mp4"
  done
done
