#!/usr/bin/env bash
# Keep only the newest beta releases on R2 (dl.picky.day) and drop the rest
# from the R2 appcast. Stable releases are never touched.
#
# Runs at the end of scripts/publish-r2-release.sh; can also run by hand.
#
#   scripts/prune-r2-betas.sh [--dry-run]
#
# Environment: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, PICKY_R2_ENDPOINT,
# optional PICKY_R2_BUCKET (picky-releases), PICKY_R2_KEY_PREFIX,
# PICKY_R2_PUBLIC_BASE_URL (https://dl.picky.day), and PICKY_R2_KEEP_BETAS
# (default 3: the install gate needs the previous beta as its baseline).
#
# Order matters: the feed is rewritten and re-read publicly before any file is
# deleted, so the appcast never points at a missing zip.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dry_run=false
[[ "${1:-}" == --dry-run ]] && dry_run=true

: "${AWS_ACCESS_KEY_ID:?}" "${AWS_SECRET_ACCESS_KEY:?}" "${PICKY_R2_ENDPOINT:?}"
bucket="${PICKY_R2_BUCKET:-picky-releases}"
prefix="${PICKY_R2_KEY_PREFIX:-}"
public_base="${PICKY_R2_PUBLIC_BASE_URL:-https://dl.picky.day}"
public_base="${public_base%/}"
keep="${PICKY_R2_KEEP_BETAS:-3}"

export AWS_DEFAULT_REGION=auto AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
s3=(aws s3 --endpoint-url "${PICKY_R2_ENDPOINT}" --only-show-errors)

tags=()
while IFS= read -r line; do
  [[ -n "${line}" && "${line}" != None ]] && tags+=("$(basename "${line}")")
done < <(aws s3api list-objects-v2 --endpoint-url "${PICKY_R2_ENDPOINT}" --bucket "${bucket}" \
  --prefix "${prefix}releases/" --delimiter / --query 'CommonPrefixes[].Prefix' --output text | tr '\t' '\n')

doomed=()
while IFS= read -r tag; do
  [[ -n "${tag}" ]] && doomed+=("${tag}")
done < <(python3 "${SCRIPT_DIR}/prune-r2-betas.py" select --keep "${keep}" ${tags[@]+"${tags[@]}"})

if [[ ${#doomed[@]} -eq 0 ]]; then
  echo "prune-r2-betas: nothing to prune (keeping ${keep} betas)"
  exit 0
fi
echo "prune-r2-betas: removing ${doomed[*]} (keeping the newest ${keep} betas)"
[[ "${dry_run}" == true ]] && exit 0

work="$(mktemp -d "${TMPDIR:-/tmp}/picky-prune.XXXXXX")"
trap 'rm -rf "${work}"' EXIT
"${s3[@]}" cp "s3://${bucket}/${prefix}appcast.xml" "${work}/appcast.xml"
python3 "${SCRIPT_DIR}/prune-r2-betas.py" drop --appcast "${work}/appcast.xml" "${doomed[@]}"
"${s3[@]}" cp "${work}/appcast.xml" "s3://${bucket}/${prefix}appcast.xml" \
  --content-type application/xml --cache-control no-cache

public_feed="$(curl -fsSL --retry 3 --retry-delay 2 "${public_base}/${prefix}appcast.xml")"
for tag in "${doomed[@]}"; do
  if grep -qF "/releases/${tag}/" <<<"${public_feed}"; then
    echo "prune-r2-betas: public feed still lists ${tag}; not deleting files" >&2
    exit 1
  fi
done

for tag in "${doomed[@]}"; do
  "${s3[@]}" rm --recursive "s3://${bucket}/${prefix}releases/${tag}/"
  echo "deleted ${public_base}/${prefix}releases/${tag}/"
done
