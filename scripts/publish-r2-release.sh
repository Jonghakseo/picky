#!/usr/bin/env bash
# Publish one notarized Picky release to the Cloudflare R2 bucket behind
# https://dl.picky.day and update the R2-hosted Sparkle appcast.
#
# The release workflow runs this from the default-branch checkout, after the
# GitHub Release publish. It can also run locally against a throwaway key
# prefix (PICKY_R2_KEY_PREFIX) to verify the upload contract.
#
# Object layout and cache contract (see docs/private-distribution-migration.md):
#   appcast.xml                    no-cache                         (Sparkle feed)
#   releases/<tag>/<dmg>           public, max-age=31536000, immutable
#   releases/<tag>/<update zip>    public, max-age=31536000, immutable
#   Picky.dmg                      public, max-age=300   (stable only, newest stable dmg)
#   latest.json                    no-cache              (stable only, read by the picky.day page)
#
# Required environment:
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY  R2 API token (bucket-scoped)
#   PICKY_R2_ENDPOINT                         https://<account>.r2.cloudflarestorage.com
#   TARGET_TAG, RELEASE_CHANNEL (stable|beta|alpha), FINAL_DMG
#   MARKETING_VERSION, BUILD_NUMBER
#   For stable/beta also: UPDATE_ZIP, ED_SIGNATURE, LENGTH_BYTES
# Optional:
#   PICKY_R2_BUCKET (default picky-releases)
#   PICKY_R2_PUBLIC_BASE_URL (default https://dl.picky.day)
#   PICKY_R2_KEY_PREFIX (default empty; e.g. "_smoke/run-1/" for tests)
#   DMG_SHA256 (recorded in latest.json when present)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

require() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "publish-r2-release: missing required environment variable ${name}" >&2
    exit 1
  fi
}

for name in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY PICKY_R2_ENDPOINT TARGET_TAG RELEASE_CHANNEL FINAL_DMG MARKETING_VERSION BUILD_NUMBER; do
  require "${name}"
done

if ! command -v aws >/dev/null 2>&1; then
  echo "publish-r2-release: aws CLI not found on PATH" >&2
  exit 1
fi

bucket="${PICKY_R2_BUCKET:-picky-releases}"
public_base="${PICKY_R2_PUBLIC_BASE_URL:-https://dl.picky.day}"
public_base="${public_base%/}"
prefix="${PICKY_R2_KEY_PREFIX:-}"
channel="$(tr '[:upper:]' '[:lower:]' <<<"${RELEASE_CHANNEL}")"
immutable_cache="public, max-age=31536000, immutable"

export AWS_DEFAULT_REGION=auto
# aws-cli >= 2.23 adds CRC checksums that R2 rejects on some operations.
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
s3=(aws s3 --endpoint-url "${PICKY_R2_ENDPOINT}" --only-show-errors)
s3api=(aws s3api --endpoint-url "${PICKY_R2_ENDPOINT}")

put() {
  # put <local file> <key> <content-type> <cache-control>
  "${s3[@]}" cp "$1" "s3://${bucket}/${prefix}$2" --content-type "$3" --cache-control "$4"
  echo "uploaded ${public_base}/${prefix}$2"
}

[[ -f "${FINAL_DMG}" ]] || { echo "publish-r2-release: dmg not found: ${FINAL_DMG}" >&2; exit 1; }
dmg_name="$(basename "${FINAL_DMG}")"
dmg_key="releases/${TARGET_TAG}/${dmg_name}"
put "${FINAL_DMG}" "${dmg_key}" application/x-apple-diskimage "${immutable_cache}"

if [[ "${channel}" == "alpha" ]]; then
  echo "alpha channel: dmg only, no appcast entry."
  exit 0
fi

for name in UPDATE_ZIP ED_SIGNATURE LENGTH_BYTES; do
  require "${name}"
done
[[ -f "${UPDATE_ZIP}" ]] || { echo "publish-r2-release: update zip not found: ${UPDATE_ZIP}" >&2; exit 1; }
zip_name="$(basename "${UPDATE_ZIP}")"
zip_key="releases/${TARGET_TAG}/${zip_name}"
put "${UPDATE_ZIP}" "${zip_key}" application/zip "${immutable_cache}"

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/picky-r2-publish.XXXXXX")"
trap 'rm -rf "${work_dir}"' EXIT
appcast_path="${work_dir}/appcast.xml"
appcast_key="${prefix}appcast.xml"

# Read the current R2 feed. Only a missing object (HTTP 404) may bootstrap a
# new feed; any other failure aborts so a publish never overwrites a feed it
# could not read.
appcast_args=()
if head_err="$("${s3api[@]}" head-object --bucket "${bucket}" --key "${appcast_key}" 2>&1 >/dev/null)"; then
  "${s3[@]}" cp "s3://${bucket}/${appcast_key}" "${appcast_path}"
  appcast_args+=(--require-existing)
elif grep -q "(404)" <<<"${head_err}"; then
  echo "R2 has no ${appcast_key} yet; bootstrapping a new feed." >&2
else
  echo "publish-r2-release: could not read existing appcast: ${head_err}" >&2
  exit 1
fi

python3 "${SCRIPT_DIR}/update-sparkle-appcast.py" \
  ${appcast_args[@]+"${appcast_args[@]}"} \
  --require-no-shrink \
  --appcast "${appcast_path}" \
  --repository "Jonghakseo/picky" \
  --channel-link "https://picky.day" \
  --marketing-version "${MARKETING_VERSION}" \
  --build-number "${BUILD_NUMBER}" \
  --release-channel "${channel}" \
  --download-url "${public_base}/${prefix}${zip_key}" \
  --ed-signature "${ED_SIGNATURE}" \
  --length-bytes "${LENGTH_BYTES}"

if [[ "${channel}" == "stable" ]]; then
  put "${FINAL_DMG}" "Picky.dmg" application/x-apple-diskimage "public, max-age=300"
  python3 - "${work_dir}/latest.json" <<PY
import json, sys
json.dump({
    "channel": "stable",
    "version": "${MARKETING_VERSION}",
    "build": "${BUILD_NUMBER}",
    "tag": "${TARGET_TAG}",
    "dmg": "${public_base}/${prefix}${dmg_key}",
    "sha256": "${DMG_SHA256:-}" or None,
}, open(sys.argv[1], "w"), indent=2)
PY
  put "${work_dir}/latest.json" "latest.json" application/json no-cache
fi

# The feed goes last so it never points at a zip that is not uploaded yet.
put "${appcast_path}" "appcast.xml" application/xml no-cache

# Confirm the public feed serves the new build. appcast.xml is never edge-cached, but the public
# address can answer with the previous object for a few seconds after the upload (it failed both
# 0.20.14 releases on the first read), so read it again for up to a minute before giving up.
public_appcast="${public_base}/${prefix}appcast.xml"
feed_lists_build=false
for _ in $(seq 1 12); do
  feed="$(curl -fsSL --retry 3 --retry-delay 2 "${public_appcast}" || true)"
  if grep -qF "<sparkle:version>${BUILD_NUMBER}</sparkle:version>" <<<"${feed}"; then
    feed_lists_build=true
    break
  fi
  sleep 5
done
if [[ "${feed_lists_build}" != true ]]; then
  echo "publish-r2-release: ${public_appcast} does not list build ${BUILD_NUMBER}" >&2
  exit 1
fi
echo "verified ${public_appcast} lists build ${BUILD_NUMBER} (${channel})"

# Keep the bucket bounded: only the newest betas stay (stable is never pruned).
"${SCRIPT_DIR}/prune-r2-betas.sh"
