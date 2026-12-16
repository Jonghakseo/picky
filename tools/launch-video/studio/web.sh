#!/usr/bin/env bash
# Make the files picky.day plays. The default no longer needs a VM shoot, a
# privately licensed backing track, or the old 60s masters. Keep the four
# narrated features independent: each language needs its four feature masters.
#   studio/web.sh [film [ko|en]]
#   studio/web.sh features [ko|en]
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
case "${1:-film}" in
  film|all) exec "$SCRIPT_DIR/desk.sh" web "${2:-}" ;;
  features) shift ;;
  *) echo 'Usage: studio/web.sh [film|features] [ko|en]' >&2; exit 2 ;;
esac
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
MASTERS="$ROOT/build/launch-video/out"
DEST="$ROOT/picky-day/public/film"
mkdir -p "$DEST"
cd "$SCRIPT_DIR/.."

x264=(-c:v libx264 -preset slow -pix_fmt yuv420p -profile:v high -movflags +faststart)
if [ "$#" = 0 ]; then set -- ko en; fi
for lang in "$@"; do
  missing=0
  for film in a b c d; do [ -f "$MASTERS/picky-feature-$film-$lang.mp4" ] || missing=1; done
  if [ "$missing" = 1 ]; then echo "▷ $lang: no four masters under $MASTERS, skipped"; continue; fi
  echo "▶ features $lang"
  for film in a b c d; do
    master="$MASTERS/picky-feature-$film-$lang.mp4"
    ffmpeg -v error -y -i "$master" -vf fps=30 "${x264[@]}" -crf 25 -c:a aac -b:a 128k "$DEST/feature-$film-$lang.mp4"
    ffmpeg -v error -y -ss 1.5 -i "$master" -frames:v 1 -vf scale=1280:-2 -c:v libwebp -quality 60 -compression_level 6 "$DEST/feature-$film-$lang.webp"
  done
  audio/captions.py --lang "$lang" --out "$DEST" > /dev/null
done
ls -lh "$DEST" | grep feature-
