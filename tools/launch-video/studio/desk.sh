#!/usr/bin/env bash
# The 30s home page film. From tools/launch-video: studio/desk.sh proof | studio/desk.sh web [ko|en]
# Install both pnpm projects first. Needs FFmpeg and Python with NumPy (set PYTHON to the interpreter).
set -euo pipefail
cd "$(dirname "$0")/.."
SITE="$PWD/../../picky-day"
OUT="$PWD/../../build/launch-video/desk"
DEST="$SITE/public/film"
mkdir -p "$OUT/public"
cp "$SITE"/public/desk/{mac-arrow.svg,picky-cursor-*.svg,Reminders.svg,Mail.svg,fuji.webp,kyoto.webp,tokyo.webp,paper.png,*.woff2} "$OUT/public/"
cp "$SITE/public/images/logo.svg" "$OUT/public/"
cp "$SITE/node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2" "$OUT/public/sans.woff2"
MODE="${1:-proof}"
case "${2:-}" in ''|ko|en) ;; *) echo 'Language must be ko or en' >&2; exit 2 ;; esac
case "$MODE" in
  web) "${PYTHON:-python3}" audio/desk.py "$OUT/desk.wav" ;;
  proof) ;;
  *) echo 'Usage: studio/desk.sh proof|web [ko|en]' >&2; exit 2 ;;
esac
render=(pnpm exec remotion render src/desk/index.tsx --public-dir="$OUT/public" --muted --log=error --concurrency=4)
if [[ -n "${PICKY_CHROME_PATH:-}" ]]; then render+=(--browser-executable="$PICKY_CHROME_PATH"); fi
for lang in ko en; do
  [[ -z "${2:-}" || "$2" == "$lang" ]] || continue
  echo "Rendering $MODE $lang"
  if [[ "$MODE" == proof ]]; then
    "${render[@]}" "Proof-$lang" "$OUT/proof-$lang.mp4" --scale=.5 --crf=16
    ffmpeg -loglevel error -y -i "$OUT/proof-$lang.mp4" -vf 'scale=384:-2,tile=4x5' -fps_mode passthrough -q:v 2 "$OUT/$lang-%d.jpg"
  else
    "${render[@]}" "Desk-$lang" "$OUT/master-$lang.mp4" --crf=18 --x264-preset=medium
    ffmpeg -loglevel error -y -i "$OUT/master-$lang.mp4" -i "$OUT/desk.wav" -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -ar 48000 -movflags +faststart "$OUT/film-$lang.mp4"
    ffmpeg -loglevel error -y -ss 29 -i "$OUT/film-$lang.mp4" -frames:v 1 -vf scale=1600:900 -q:v 3 "$OUT/film-$lang.jpg"
    # Keep the first encode with audio for review. A smaller, seekable version goes to the site.
    ffmpeg -loglevel error -y -i "$OUT/film-$lang.mp4" -c:v libx264 -preset slow -pix_fmt yuv420p -profile:v high -crf 24 -movflags +faststart -c:a copy "$OUT/web-$lang.mp4"
    cp "$OUT/web-$lang.mp4" "$DEST/film-$lang.mp4"
    cp "$OUT/film-$lang.jpg" "$DEST/"
  fi
done
