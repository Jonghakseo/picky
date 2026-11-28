#!/usr/bin/env bash
# Renders the feature films (docs/feature-films.md). Drafts are 30 fps with the mix as
# composed (about -16 LUFS); masters are 60 fps and brought to -14 LUFS like studio/master.sh.
#
#   studio/feature.sh                 the four Korean masters
#   studio/feature.sh --draft a b     drafts of A and B
#   studio/feature.sh --lang en       the four English masters (--lang goes first; then --draft)
#
# Needs the narration takes (audio/narrate.py), the cue sheet src/features/cues.ko.json
# (audio/preview.py --name han), and the bed build/launch-video/music/close-up-24bar.wav
# (audio/cut.py --map cuts-close-up.json), which this copies into public/audio/.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
OUT="$ROOT/build/launch-video/out"
BED="$ROOT/build/launch-video/music/close-up-24bar.wav"
cd "$SCRIPT_DIR/.."

lang=ko
if [[ "${1:-}" == "--lang" ]]; then
  lang="$2"
  shift 2
fi
draft=0
if [[ "${1:-}" == "--draft" ]]; then
  draft=1
  shift
fi
films=("${@:-a b c d}")

[[ -f "$BED" ]] || { echo "❌ feature: no bed at $BED. Run audio/cut.py --map cuts-close-up.json." >&2; exit 66; }
cmp -s "$BED" public/audio/close-up-24bar.wav || cp "$BED" public/audio/close-up-24bar.wav
mkdir -p "$OUT"

for film in ${films[*]}; do
  if [[ $draft == 1 ]]; then
    out="$OUT/feature-$film-$lang-draft.mp4"
    echo "▶ FeatureDraft-$film-$lang"
    pnpm exec remotion render src/index.ts "FeatureDraft-$film-$lang" "$out" --image-format=jpeg --crf=18 --log=error
  else
    raw="$OUT/feature-$film-$lang.raw.mp4"
    out="$OUT/picky-feature-$film-$lang.mp4"
    echo "▶ Feature-$film-$lang"
    pnpm exec remotion render src/index.ts "Feature-$film-$lang" "$raw" --image-format=jpeg --jpeg-quality=95 --crf=16 --log=error
    # Measure, then apply the measured values, so the gain is linear (as studio/master.sh does).
    stats="$(ffmpeg -hide_banner -i "$raw" -af loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json -f null - 2>&1 | sed -n '/^{/,/^}/p')"
    value() { echo "$stats" | sed -n "s/.*\"$1\" : \"\(.*\)\".*/\1/p"; }
    ffmpeg -v error -y -i "$raw" -c:v copy -c:a aac -b:a 256k -ar 48000 \
      -af "loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=$(value input_i):measured_TP=$(value input_tp):measured_LRA=$(value input_lra):measured_thresh=$(value input_thresh):offset=$(value target_offset):linear=true" \
      -movflags +faststart "$out"
    rm -f "$raw"
  fi
  echo "✅ $out"
done
