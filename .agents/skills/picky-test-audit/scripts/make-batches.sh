#!/usr/bin/env bash
# Collect audit target test files and split them into line-balanced batches.
#
# Usage: make-batches.sh <audit-dir> [max-lines-per-batch] [path-prefix...]
#   audit-dir             output directory (created; old batch/report files are removed)
#   max-lines-per-batch   default 6500
#   path-prefix           optional repo-relative prefixes to limit scope (e.g. agentd/src PickyTests)
#
# Writes <audit-dir>/files.txt and <audit-dir>/batch-NN.txt, prints "NN lines" per batch.
set -euo pipefail

audit_dir="${1:?audit dir required}"
max_lines="${2:-6500}"
shift $(( $# >= 2 ? 2 : 1 ))

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

mkdir -p "$audit_dir"
rm -f "$audit_dir"/batch-*.txt "$audit_dir"/report-*.md "$audit_dir"/verdict-*.md

{
  git ls-files \
    | grep -E '(\.test\.(ts|tsx|js|mjs)$|\.rule-test\.ts$|^PickyTests/.*\.swift$|^PickyUITests/.*\.swift$|^Packages/.*/Tests/.*\.swift$|(^|/)tests?/test_[^/]*\.py$|(^|/)tests/.*\.test\.ts$)' \
    | grep -v '/Fixtures/' \
    | grep -v '^agentd/vendor/' \
    | grep -v '/node_modules/' || true
} | sort -u > "$audit_dir/files.all.txt"

if [ "$#" -gt 0 ]; then
  : > "$audit_dir/files.txt"
  for prefix in "$@"; do
    grep -E "^${prefix%/}(/|$)" "$audit_dir/files.all.txt" >> "$audit_dir/files.txt" || true
  done
  sort -u -o "$audit_dir/files.txt" "$audit_dir/files.txt"
else
  cp "$audit_dir/files.all.txt" "$audit_dir/files.txt"
fi
rm -f "$audit_dir/files.all.txt"

if [ ! -s "$audit_dir/files.txt" ]; then
  echo "no test files matched" >&2
  exit 1
fi

# A single file larger than max_lines becomes its own batch.
while IFS= read -r f; do
  printf '%s %s\n' "$(wc -l < "$f" | tr -d ' ')" "$f"
done < "$audit_dir/files.txt" \
  | awk -v max="$max_lines" -v dir="$audit_dir" '
      BEGIN { b = 1; s = 0 }
      {
        if (s > 0 && s + $1 > max) { b++; s = 0 }
        s += $1
        print $2 > sprintf("%s/batch-%02d.txt", dir, b)
        sums[b] = s
      }
      END { for (i = 1; i <= b; i++) printf "%02d %d\n", i, sums[i] }'

echo "files: $(wc -l < "$audit_dir/files.txt" | tr -d ' ')"
