#!/usr/bin/env bash
# Makes the files picky.day's first screen plays, into picky-day/public/film/:
#
#   backdrop-<lang>.mp4        the wordless loop behind the headline (Backdrop-<lang>), 1080p, no sound
#   backdrop-<lang>-small.mp4  the same at 540p, for narrow screens
#   backdrop-<lang>.webp       its poster: what shows before the loop starts (the first thing the page loads, so kept small)
#   backdrop-<lang>-small.webp the poster for narrow screens
#   film-<lang>.mp4            the 60 second film with sound, from the master
#   film-<lang>.jpg            its poster
#
# The film comes from build/launch-video/out/picky-launch-<lang>-60s.mp4, so run
# studio/master.sh first. These files are committed: the site deploys from git.
#
#   studio/web.sh           all of them
#   studio/web.sh film      only the film, when the backdrop's screens did not change
#
# The feature films (docs/feature-films.md) are a section further down the page, one card a film:
#
#   feature-<film>-<lang>.mp4   the film with sound, from build/launch-video/out/picky-feature-<film>-<lang>.mp4
#   feature-<film>-<lang>.webp  its card and poster: the title, a second and a half in
#   feature-<film>-<lang>.vtt   its narration as captions (audio/captions.py, from the cue sheet)
#
#   studio/web.sh features        every language whose four masters exist (run studio/feature.sh first)
#   studio/web.sh features en     one language
set -euo pipefail
ONLY="${1:-all}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
MASTERS="$ROOT/build/launch-video/out"
DEST="$ROOT/picky-day/public/film"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/picky-film-web.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$DEST"
cd "$SCRIPT_DIR/.."

x264=(-c:v libx264 -preset slow -pix_fmt yuv420p -profile:v high -movflags +faststart)

if [ "$ONLY" = features ]; then
  shift
  for lang in "${@:-ko en}"; do
    for lang in $lang; do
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
  done
  ls -lh "$DEST" | grep feature-
  exit 0
fi
for lang in ko en; do
  master="$MASTERS/picky-launch-$lang-60s.mp4"
  [ -f "$master" ] || { echo "❌ web: $master is missing. Run studio/master.sh." >&2; exit 1; }
  echo "▶ $lang"
  if [ "$ONLY" != film ]; then
    pnpm exec remotion render src/index.ts "Backdrop-$lang" "$WORK/backdrop.mp4" --image-format=jpeg --jpeg-quality=92 --crf=18 --muted --log=error
    ffmpeg -v error -y -i "$WORK/backdrop.mp4" -an "${x264[@]}" -crf 28 "$DEST/backdrop-$lang.mp4"
    ffmpeg -v error -y -i "$WORK/backdrop.mp4" -an -vf scale=960:540 "${x264[@]}" -crf 28 "$DEST/backdrop-$lang-small.mp4"
    # One second in: the whole desktop, tilted, after the first whip has settled.
    ffmpeg -v error -y -ss 1 -i "$WORK/backdrop.mp4" -frames:v 1 -vf scale=1600:-2 -c:v libwebp -quality 50 -compression_level 6 "$DEST/backdrop-$lang.webp"
    ffmpeg -v error -y -ss 1 -i "$WORK/backdrop.mp4" -frames:v 1 -vf scale=960:-2 -c:v libwebp -quality 50 -compression_level 6 "$DEST/backdrop-$lang-small.webp"
  fi
  ffmpeg -v error -y -i "$master" -vf fps=30 "${x264[@]}" -crf 25 -c:a aac -b:a 128k "$DEST/film-$lang.mp4"
  ffmpeg -v error -y -ss 14.5 -i "$master" -frames:v 1 -vf scale=1600:-2 -q:v 5 "$DEST/film-$lang.jpg"
done
ls -lh "$DEST"
