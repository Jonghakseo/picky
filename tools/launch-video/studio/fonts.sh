#!/usr/bin/env bash
# Fetches the film's typeface, Paperlogy (SIL Open Font License 1.1), into
# public/fonts/ from a pinned commit of its repository and checks each file.
# The files are git-ignored like the shots and the music.
#
#   studio/fonts.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$SCRIPT_DIR/../public/fonts"
COMMIT=8ef35f53b318c7ca914c52b1b382b9a8bad07a61
BASE="https://raw.githubusercontent.com/Freesentation/paperlogy/$COMMIT"

mkdir -p "$DEST"
fetch() {
  local name="$1" want="$2" file="$DEST/$1"
  if [ ! -f "$file" ] || [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" != "$want" ]; then
    curl -fsSL -o "$file" "$BASE/woff2/$name"
  fi
  [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" = "$want" ] || { echo "❌ fonts: $name does not match its checksum." >&2; exit 1; }
}
fetch Paperlogy-5Medium.woff2 83f2ba8b73f385f0732ec7326b3a031b6aa326cbd37fa41a2558dbbe121281b3
fetch Paperlogy-6SemiBold.woff2 416702a9fe2215de762cf47ed5b83fbfef65a0cc99a50ab8f26f74e878a0aa16
fetch Paperlogy-7Bold.woff2 39daa190bc0ccaa7dfe8bb55716953fc56acdad812da6701a6e31a4a051173af
fetch Paperlogy-8ExtraBold.woff2 5047db061c39ec5ed5c9d0b71c7aaad4b9547ed15ce48d1cd74090169f132bc0
curl -fsSL -o "$DEST/OFL.txt" "$BASE/OFL%20license.txt"
echo "✅ Paperlogy is in public/fonts/"
