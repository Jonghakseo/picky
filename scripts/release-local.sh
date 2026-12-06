#!/usr/bin/env bash
# Build, notarize, and publish one Picky release from this Mac.
#
# Replaces the build and publish jobs of the former GitHub Actions release
# workflow. The WindowServer UI-effect gate must run in an isolated macOS VM
# (docs/test-desktop-isolation.md). For stable tags this script runs it after
# the build in a disposable local VM (scripts/vm-ui-gate/run.sh against the
# tag's worktree) and publishes nothing until it passes. --github-ui-gate runs
# it on GitHub instead (.github/workflows/isolated-ui-tests.yml, dispatched at
# the start). Beta and alpha tags skip the gate unless one of the gate options
# is given; the stable release of the same commit still has to pass it.
#
# Usage:
#   scripts/release-local.sh <tag> [--notes-file FILE] [--title TITLE]
#                            [--github-ui-gate | --ui-gate-run RUN_ID | --local-ui-gate LOG]
#                            [--publish-only | --build-only]
#
#   <tag>           Pushed tag: X.Y.Z (stable), X.Y.Z-beta.N, or X.Y.Z-alpha.N.
#   --notes-file    Release notes for a GitHub Release that does not exist yet.
#   --title         Release title (default: the tag).
#   --github-ui-gate Run the gate on a GitHub-hosted VM instead of the local
#                   VM. Only when the user asks for GitHub. On a beta/alpha
#                   tag it opts into the gate.
#   --ui-gate-run   Reuse an existing isolated-ui-tests run for this tag
#                   instead of dispatching a new one. On a beta/alpha tag it
#                   opts into waiting for that run.
#   --local-ui-gate Reuse the log of a passing local VM gate run of this tag
#                   (scripts/vm-ui-gate/run.sh --source <tag checkout>). The
#                   log must name this tag's commit and end in a pass.
#   --publish-only  Skip the build and publish the artifacts a previous run left
#                   in the release worktree (after a publish-step failure).
#   --build-only    Build, notarize, and sign the update zip, then stop. No UI
#                   gate, no GitHub Release, no R2 or Slack side effects.
#
# Inputs outside the repo (never committed):
#   ~/.config/picky/release.env                 signing identity, team, notary
#                                               keychain profile, Slack values
#   ~/.config/picky/r2-release-credentials.env  R2 upload token
#   Keychain: Developer ID certificate, the notarytool profile, and the Sparkle
#   EdDSA key (account "ed25519"), which sign_update reads by default.
#
# The tag is built in a dedicated worktree (PICKY_RELEASE_WORKTREE, default
# ~/Library/Caches/Picky/release-worktree) so the developer's checkout and its
# uncommitted changes are never touched. Policy helpers come from this checkout,
# like the workflow's separate policy checkout did.
set -euo pipefail

POLICY_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME=Picky
XCODE_DEVELOPER_DIR="${PICKY_RELEASE_DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
WORKTREE="${PICKY_RELEASE_WORKTREE:-${HOME}/Library/Caches/Picky/release-worktree}"
RELEASE_ENV="${PICKY_RELEASE_ENV:-${HOME}/.config/picky/release.env}"
R2_ENV="${PICKY_R2_ENV:-${HOME}/.config/picky/r2-release-credentials.env}"
LOCK_DIR="${TMPDIR:-/tmp}/picky-release-local.lock"

log() { printf '\n==> %s\n' "$*" >&2; }
die() { printf 'release-local: %s\n' "$*" >&2; exit 1; }

# Install the signed update zip over the newest older published build of the
# same channel with Sparkle's own updater. 0.17.0 passed every other check and
# still failed every install; this is the check that would have stopped it.
# Args: metadata file, package dir.
install_gate() {
  local meta="$1" dir="$2"
  log "Installing the update over the previous $(jq -r .channel "${meta}") build with Sparkle"
  python3 "${POLICY_ROOT}/scripts/sparkle-install-smoke.py" \
    --zip "${dir}/$(jq -r .update_zip_name "${meta}")" \
    --ed-signature "$(jq -r .ed_signature "${meta}")" --length "$(jq -r .length_bytes "${meta}")" \
    --build "$(jq -r .build_number "${meta}")" --version "$(jq -r .marketing_version "${meta}")" \
    --channel "$(jq -r .channel "${meta}")" --baseline-feed https://dl.picky.day/appcast.xml \
    --package-resolved "${WORKTREE}/Picky.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved" \
    || die "the update did not install over the previous build; nothing was published"
}

tag=""
notes_file=""
title=""
ui_gate_run=""
local_ui_gate=""
github_ui_gate=false
publish_only=false
build_only=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes-file) notes_file="$2"; shift 2 ;;
    --title) title="$2"; shift 2 ;;
    --github-ui-gate) github_ui_gate=true; shift ;;
    --ui-gate-run) ui_gate_run="$2"; shift 2 ;;
    --local-ui-gate) local_ui_gate="$2"; shift 2 ;;
    --publish-only) publish_only=true; shift ;;
    --build-only) build_only=true; shift ;;
    -h|--help) sed -n '2,33p' "$0"; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) [[ -z "${tag}" ]] || die "only one tag"; tag="$1"; shift ;;
  esac
done
[[ -n "${tag}" ]] || die "usage: scripts/release-local.sh <tag> [--notes-file FILE]"
[[ -z "${notes_file}" || -f "${notes_file}" ]] || die "notes file not found: ${notes_file}"
if [[ -n "${notes_file}" ]]; then
  notes_file="$(cd "$(dirname "${notes_file}")" && pwd)/$(basename "${notes_file}")"
fi
title="${title:-${tag}}"
gate_options=0
[[ "${github_ui_gate}" == true ]] && gate_options=$((gate_options + 1))
[[ -n "${ui_gate_run}" ]] && gate_options=$((gate_options + 1))
[[ -n "${local_ui_gate}" ]] && gate_options=$((gate_options + 1))
[[ "${gate_options}" -le 1 ]] || die "--github-ui-gate, --ui-gate-run, and --local-ui-gate are mutually exclusive"
[[ -z "${local_ui_gate}" || -f "${local_ui_gate}" ]] || die "local UI gate log not found: ${local_ui_gate}"
if [[ "${publish_only}" == true && "${build_only}" == true ]]; then
  die "--publish-only and --build-only are mutually exclusive"
fi

case "${tag}" in
  *-beta.*) channel=beta; prerelease=true ;;
  *-alpha.*) channel=alpha; prerelease=true ;;
  *) channel=stable; prerelease=false ;;
esac

# vm: run scripts/vm-ui-gate/run.sh now (default for stable); github: dispatch
# or reuse an isolated-ui-tests run; log: reuse a local VM gate log; skip.
if [[ "${build_only}" == true ]]; then
  ui_gate_mode=skip
elif [[ -n "${local_ui_gate}" ]]; then
  ui_gate_mode=log
elif [[ "${github_ui_gate}" == true || -n "${ui_gate_run}" ]]; then
  ui_gate_mode=github
elif [[ "${channel}" == stable ]]; then
  ui_gate_mode=vm
else
  ui_gate_mode=skip
fi

# --- Preflight -------------------------------------------------------------
log "Preflight for ${tag} (${channel})"
for command_name in gh jq git python3 pnpm aws curl xcrun; do
  command -v "${command_name}" >/dev/null 2>&1 || die "${command_name} not found on PATH"
done
[[ -f "${RELEASE_ENV}" ]] || die "missing ${RELEASE_ENV} (see runbook/release.md)"
[[ -f "${R2_ENV}" ]] || die "missing ${R2_ENV} (see docs/private-distribution-migration.md)"
set -a
# shellcheck disable=SC1090
source "${RELEASE_ENV}"
set +a
: "${PICKY_CODE_SIGN_IDENTITY:?set in ${RELEASE_ENV}}"
: "${PICKY_DEVELOPMENT_TEAM:?set in ${RELEASE_ENV}}"
: "${PICKY_NOTARY_KEYCHAIN_PROFILE:?set in ${RELEASE_ENV}}"
: "${PICKY_RELEASE_SLACK_CHANNEL_ID:=}"

export DEVELOPER_DIR="${XCODE_DEVELOPER_DIR}"
# shellcheck source=scripts/lib/pinned-toolchain.sh
. "${POLICY_ROOT}/scripts/lib/pinned-toolchain.sh"
picky_require_exact_pinned_xcode "release-local" || die "install Xcode ${PICKY_PINNED_XCODE_VERSION} or set PICKY_RELEASE_DEVELOPER_DIR"
security find-identity -v -p codesigning | grep -qF "${PICKY_CODE_SIGN_IDENTITY}" \
  || die "signing identity not in keychain: ${PICKY_CODE_SIGN_IDENTITY}"
if [[ "${ui_gate_mode}" == vm ]]; then
  # Fail before a 30-minute build, not after it.
  # shellcheck source=scripts/vm-ui-gate/lib.sh
  . "${POLICY_ROOT}/scripts/vm-ui-gate/lib.sh"
  vm_require_tart || die "the local VM UI gate needs tart; pass --github-ui-gate to use GitHub"
  vm_exists "${PICKY_VM_GOLDEN}" \
    || die "no ${PICKY_VM_GOLDEN} VM; run scripts/vm-ui-gate/provision-golden.sh or pass --github-ui-gate"
fi

repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
git -C "${POLICY_ROOT}" fetch --quiet --tags origin
git -C "${POLICY_ROOT}" ls-remote --exit-code --tags origin "refs/tags/${tag}" >/dev/null \
  || die "tag ${tag} is not pushed to origin"

metadata="$(python3 "${POLICY_ROOT}/scripts/release-version-policy.py" resolve \
  --tag "${tag}" --release-channel "${channel}" --prerelease "${prerelease}")"
[[ "$(jq -r .tagPolicy <<<"${metadata}")" == canonical ]] \
  || die "${tag} is not a canonical tag; legacy reruns are not supported locally"
python3 "${POLICY_ROOT}/scripts/release-version-policy.py" check-lineage --tag "${tag}" --repo "${POLICY_ROOT}"
marketing_version="$(jq -r .marketingVersion <<<"${metadata}")"

if release_json="$(gh release view "${tag}" -R "${repo}" --json isPrerelease 2>/dev/null)"; then
  [[ "$(jq -r .isPrerelease <<<"${release_json}")" == "${prerelease}" ]] \
    || die "existing GitHub Release ${tag} has the wrong prerelease state"
fi

mkdir "${LOCK_DIR}" 2>/dev/null || die "another release-local run holds ${LOCK_DIR}"
trap 'rm -rf "${LOCK_DIR}"' EXIT

# --- UI gate on GitHub (remote, runs while we build) -------------------------
if [[ "${build_only}" == true ]]; then
  echo "build-only: skipping the UI gate" >&2
elif [[ "${ui_gate_mode}" == log ]]; then
  echo "UI gate: reusing the local VM run in ${local_ui_gate}" >&2
elif [[ "${ui_gate_mode}" == vm ]]; then
  echo "UI gate: local VM, after the build" >&2
elif [[ "${ui_gate_mode}" == skip ]]; then
  echo "${channel}: skipping the UI gate (stable releases only)" >&2
elif [[ -z "${ui_gate_run}" ]]; then
  log "Dispatching isolated UI gate for ${tag}"
  dispatched_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  default_branch="$(gh repo view "${repo}" --json defaultBranchRef --jq .defaultBranchRef.name)"
  gh workflow run isolated-ui-tests.yml -R "${repo}" --ref "${default_branch}" -f ref="${tag}"
  for _ in $(seq 1 30); do
    ui_gate_run="$(gh run list -R "${repo}" --workflow isolated-ui-tests.yml --event workflow_dispatch \
      --limit 10 --json databaseId,createdAt \
      --jq "[.[] | select(.createdAt >= \"${dispatched_at}\")] | sort_by(.createdAt) | first | .databaseId // empty")"
    [[ -n "${ui_gate_run}" ]] && break
    sleep 4
  done
  [[ -n "${ui_gate_run}" ]] || die "could not find the dispatched isolated-ui-tests run"
fi
[[ -n "${ui_gate_run}" ]] && echo "UI gate run: https://github.com/${repo}/actions/runs/${ui_gate_run}" >&2

package_dir="${WORKTREE}/build/package"
app="${package_dir}/export/${APP_NAME}.app"
meta_file="${package_dir}/release-local-metadata.json"

if [[ "${publish_only}" == false ]]; then
  # --- Source --------------------------------------------------------------
  log "Checking out ${tag} in ${WORKTREE}"
  if [[ ! -e "${WORKTREE}/.git" ]]; then
    mkdir -p "$(dirname "${WORKTREE}")"
    git -C "${POLICY_ROOT}" worktree add --detach "${WORKTREE}" "${tag}"
  else
    git -C "${WORKTREE}" checkout --quiet --force --detach "${tag}"
    # This worktree belongs to the release script; keep only dependency and
    # SwiftPM caches between runs.
    git -C "${WORKTREE}" clean -ffdxq -e build/package/spm-cache -e node_modules -e agentd/node_modules \
      -e build/cache
  fi
  cd "${WORKTREE}"
  git --no-pager log -1 --oneline

  # --- Tests (formerly the agentd-tests workflow gate) ---------------------
  log "agentd typecheck and tests"
  pnpm install --frozen-lockfile
  pnpm --dir agentd run typecheck
  pnpm --dir agentd run --if-present typecheck:web
  pnpm --dir agentd run test:ci
  python3 -m unittest discover -s "${POLICY_ROOT}/scripts/tests" -p 'test_*.py'

  # --- Build and sign ------------------------------------------------------
  log "Building Developer ID signed app"
  PICKY_RELEASE_CHANNEL="${channel}" \
  PICKY_MARKETING_VERSION="${marketing_version}" \
  PICKY_ALLOW_LEGACY_MARKETING_VERSION=0 \
  PICKY_CREATE_ZIP=0 \
    ./scripts/package-signed-app.sh

  log "Re-signing nested Mach-O files and the app"
  # Reading four bytes per file is much faster than /usr/bin/file on ~23k
  # agentd files; confirm candidates with file because 0xCAFEBABE is shared
  # with Java class files.
  while IFS= read -r file; do
    /usr/bin/codesign --force --options runtime --timestamp --sign "${PICKY_CODE_SIGN_IDENTITY}" "${file}"
  done < <(python3 - "${app}/Contents/Resources/agentd" <<'PY'
import os, subprocess, sys
magics = {bytes.fromhex(v) for v in ("feedface", "cefaedfe", "feedfacf", "cffaedfe",
                                     "cafebabe", "bebafeca", "cafebabf", "bfbafeca")}
for directory, _, names in os.walk(sys.argv[1]):
    for name in names:
        path = os.path.join(directory, name)
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        with open(path, "rb") as handle:
            if handle.read(4) not in magics:
                continue
        if "Mach-O" in subprocess.run(["/usr/bin/file", "-b", path], check=True,
                                        capture_output=True, text=True).stdout:
            print(path)
PY
)
  /usr/bin/codesign --force --deep --options runtime --timestamp \
    --entitlements Picky/Picky.entitlements --sign "${PICKY_CODE_SIGN_IDENTITY}" "${app}"
  /usr/bin/codesign --verify --deep --strict --verbose=2 "${app}"

  # An app without the right releaseChannel falls back to alpha at runtime,
  # which silently turns Sparkle updates off.
  build_info="${app}/Contents/Resources/PickyBuildInfo.json"
  [[ "$(jq -r .releaseChannel "${build_info}")" == "${channel}" ]] \
    || die "PickyBuildInfo.json releaseChannel does not match ${channel}"
  # The final re-sign must not strip V8's JIT entitlement from the bundled Node.
  node_bin="${app}/Contents/Resources/agentd-runtime/bin/node"
  [[ -x "${node_bin}" ]] || die "bundled Node runtime missing at ${node_bin}"
  allow_jit="$(/usr/bin/codesign -d --entitlements :- "${node_bin}" 2>/dev/null \
    | /usr/bin/plutil -extract 'com\.apple\.security\.cs\.allow-jit' raw -o - - 2>/dev/null || true)"
  [[ "${allow_jit}" == true ]] || die "bundled Node lost com.apple.security.cs.allow-jit"

  # The agentd inside the app runs as one Pickle's daemon on the bundled Node, with the real Pi
  # runtime and an offline model: a background bash job and a subagent go through the providers
  # the package installed. 0.23.15 passed every other check and recorded no subagent usage,
  # because only the packaged loader path kept Pi 1.8.0's appendUsage from those providers.
  log "Running background jobs and a subagent on the packaged agentd"
  async_check_log="${package_dir}/async-runtime-check.log"
  PICKY_ASYNC_EVIDENCE_DIR="${package_dir}/async-runtime-evidence" \
    "${node_bin}" "${POLICY_ROOT}/scripts/verify-packaged-async-runtime.mjs" "${app}" >"${async_check_log}" 2>&1 \
    || die "the packaged agentd failed its background job and subagent check (${async_check_log}); nothing was published"

  # --- DMG, notarization, stapling -----------------------------------------
  log "Creating and notarizing the DMG"
  build_number="$(jq -r .buildNumber "${build_info}")"
  build_label="$(jq -r .buildLabel "${build_info}")"
  git_sha="$(jq -r .gitSha "${build_info}")"
  final_dmg="${package_dir}/${APP_NAME}-${marketing_version}-${build_label}.dmg"
  notary_result="${package_dir}/dmg-notary-submit-result.json"
  stapler=(python3 "${POLICY_ROOT}/scripts/retry-transient-stapler.py" --)

  ./scripts/dmg/create-styled-dmg.sh --app "${app}" --output "${final_dmg}" --volname "${APP_NAME}"
  /usr/bin/codesign --force --timestamp --sign "${PICKY_CODE_SIGN_IDENTITY}" "${final_dmg}"
  /usr/bin/codesign --verify --verbose=2 "${final_dmg}"
  # Submit, then poll. notarytool 1.0.0's own --wait overflowed its stack and died
  # with SIGBUS about five minutes into a slow Apple queue (2026-10-24, twice).
  # notarytool 1.1.3 died the same way inside `submit`, 26 and 47 seconds in
  # (2026-11-22, twice): the upload was cut off, and its entry in the notary history
  # stays "In Progress" for good, so that entry must never be polled. With
  # --no-progress the same DMG uploaded in 22 seconds and was accepted in 4 minutes.
  submission_id=""
  for submit_attempt in 1 2 3; do
    submission_id="$(xcrun notarytool submit "${final_dmg}" --keychain-profile "${PICKY_NOTARY_KEYCHAIN_PROFILE}" \
      --no-progress --output-format json | jq -r '.id // empty' || true)"
    [[ -z "${submission_id}" ]] || break
    log "notarytool submit returned no id (attempt ${submit_attempt} of 3)"
  done
  [[ -n "${submission_id}" ]] || die "DMG notarization submit returned no id"
  log "Notary submission ${submission_id}; polling until Apple finishes"
  notary_deadline=$((SECONDS + 3600))
  while :; do
    if xcrun notarytool info "${submission_id}" --keychain-profile "${PICKY_NOTARY_KEYCHAIN_PROFILE}" \
      --output-format json > "${notary_result}.tmp" 2>/dev/null \
      && [[ "$(jq -r .status "${notary_result}.tmp")" != "In Progress" ]]; then
      mv "${notary_result}.tmp" "${notary_result}"
      break
    fi
    (( SECONDS < notary_deadline )) || die "DMG notarization ${submission_id} did not finish within an hour"
    sleep 30
  done
  cat "${notary_result}"
  [[ "$(jq -r .status "${notary_result}")" == Accepted ]] || {
    xcrun notarytool log "${submission_id}" --keychain-profile "${PICKY_NOTARY_KEYCHAIN_PROFILE}" || true
    die "DMG notarization was not accepted"
  }
  "${stapler[@]}" xcrun stapler staple "${final_dmg}"
  "${stapler[@]}" xcrun stapler validate "${final_dmg}"
  /usr/sbin/spctl -a -vvv --type open --context context:primary-signature "${final_dmg}"
  # The DMG submission also covers the app inside it; staple the export app
  # before it becomes the Sparkle update payload.
  "${stapler[@]}" xcrun stapler staple "${app}"
  "${stapler[@]}" xcrun stapler validate "${app}"
  /usr/sbin/spctl -a -vvv --type exec "${app}"

  # --- Sparkle update zip ----------------------------------------------------
  update_zip_name="" ed_signature="" length_bytes=""
  if [[ "${channel}" != alpha ]]; then
    log "Signing the Sparkle update zip"
    update_zip_name="${APP_NAME}-${marketing_version}-${build_label}-update.zip"
    # Zips without xattrs/AppleDouble and verifies the layout; a __MACOSX tree
    # made Sparkle pick an empty bundle and broke every update to 0.17.0.
    python3 "${POLICY_ROOT}/scripts/sparkle-update-zip.py" create \
      --app "${package_dir}/export/${APP_NAME}.app" --output "${package_dir}/${update_zip_name}" \
      || die "Sparkle update zip failed its layout check"
    sparkle_bin="$(/usr/bin/find "${package_dir}/spm-cache" "${package_dir}/DerivedData" \
      -path '*/artifacts/sparkle/Sparkle/bin' -type d -print -quit 2>/dev/null || true)"
    [[ -x "${sparkle_bin}/sign_update" ]] || die "Sparkle sign_update not found under ${package_dir}"
    # Without -f, sign_update reads the EdDSA key from the login keychain.
    sparkle_attrs="$("${sparkle_bin}/sign_update" "${package_dir}/${update_zip_name}")"
    ed_signature="$(sed -nE 's/.*sparkle:edSignature="([^"]+)".*/\1/p' <<<"${sparkle_attrs}")"
    length_bytes="$(sed -nE 's/.*length="([0-9]+)".*/\1/p' <<<"${sparkle_attrs}")"
    [[ -n "${ed_signature}" && -n "${length_bytes}" ]] || die "could not parse sign_update output"
  fi

  jq -n \
    --arg tag "${tag}" --arg channel "${channel}" --arg marketing_version "${marketing_version}" \
    --arg build_number "${build_number}" --arg build_label "${build_label}" --arg git_sha "${git_sha}" \
    --arg final_dmg_name "$(basename "${final_dmg}")" \
    --arg sha256 "$(shasum -a 256 "${final_dmg}" | awk '{print $1}')" \
    --arg dmg_submission_id "$(jq -r .id "${notary_result}")" \
    --arg update_zip_name "${update_zip_name}" --arg ed_signature "${ed_signature}" \
    --arg length_bytes "${length_bytes}" \
    '$ARGS.named' > "${meta_file}"
fi

if [[ "${build_only}" == true ]]; then
  [[ "${channel}" == alpha ]] || install_gate "${meta_file}" "${package_dir}"
  log "build-only: artifacts and metadata are in ${package_dir}"
  jq . "${meta_file}"
  exit 0
fi

[[ -f "${meta_file}" ]] || die "no build metadata at ${meta_file}; run without --publish-only"
[[ "$(jq -r .tag "${meta_file}")" == "${tag}" ]] || die "${meta_file} belongs to another tag"
m() { jq -r ".$1" "${meta_file}"; }
final_dmg="${package_dir}/$(m final_dmg_name)"
update_zip="${package_dir}/$(m update_zip_name)"

# --- Gates before any public side effect -------------------------------------
# Also runs on --publish-only, so artifacts left by a run that died in the gate
# cannot be published without passing it.
[[ "${channel}" == alpha ]] || install_gate "${meta_file}" "${package_dir}"

if [[ -n "${ui_gate_run}" ]]; then
  log "Waiting for the isolated UI gate (run ${ui_gate_run})"
  gh run watch "${ui_gate_run}" -R "${repo}" --exit-status --interval 30 >/dev/null \
    || die "isolated UI gate failed: https://github.com/${repo}/actions/runs/${ui_gate_run}"
  [[ "$(gh run view "${ui_gate_run}" -R "${repo}" --json conclusion --jq .conclusion)" == success ]] \
    || die "isolated UI gate did not succeed"
elif [[ "${ui_gate_mode}" == vm || "${ui_gate_mode}" == log ]]; then
  if [[ "${ui_gate_mode}" == vm ]]; then
    local_ui_gate="${HOME}/Library/Logs/picky-vm-ui-gate-${tag}.log"
    log "Running the UI gate in a local VM (log: ${local_ui_gate})"
    # The tag's worktree is the source; guest scripts and checks come from this
    # checkout. A persistent cache keeps repeat releases incremental.
    set +e
    PICKY_DERIVED_DATA_PATH="${HOME}/Library/Caches/Picky/ReleaseUIGateDD" \
      "${POLICY_ROOT}/scripts/vm-ui-gate/run.sh" --source "${WORKTREE}" 2>&1 | tee "${local_ui_gate}"
    vm_gate_status=${PIPESTATUS[0]}
    set -e
    [[ "${vm_gate_status}" -eq 0 ]] || die "local VM UI gate failed; see ${local_ui_gate}"
  fi
  # scripts/vm-ui-gate/run.sh names the exact source commit first and prints
  # the pass line last; a modified checkout carries a "+modified" suffix.
  tag_commit="$(git -C "${POLICY_ROOT}" rev-parse "${tag}^{commit}")"
  grep -qxF "vm UI gate: source ${tag_commit}" "${local_ui_gate}" \
    || die "${local_ui_gate} is not a local VM UI gate run of ${tag} (${tag_commit})"
  grep -qF "VM UI gate passed." "${local_ui_gate}" \
    || die "the local VM UI gate in ${local_ui_gate} did not pass"
elif [[ "${channel}" == stable ]]; then
  die "stable releases need the isolated UI gate"
fi
gate_text="UI gate skipped (${channel})"
gate_note="skipped (${channel})"
if [[ -n "${ui_gate_run}" ]]; then
  gate_text="<https://github.com/${repo}/actions/runs/${ui_gate_run}|UI gate run>"
  gate_note="https://github.com/${repo}/actions/runs/${ui_gate_run}"
elif [[ -n "${local_ui_gate}" ]]; then
  gate_text="UI gate passed in a disposable local macOS VM"
  gate_note="passed in a disposable local macOS VM (scripts/vm-ui-gate)"
fi

# --- Publish -----------------------------------------------------------------
log "Publishing GitHub Release ${tag}"
if ! gh release view "${tag}" -R "${repo}" >/dev/null 2>&1; then
  create_args=(release create "${tag}" -R "${repo}" --verify-tag --title "${title}")
  if [[ -n "${notes_file}" ]]; then
    create_args+=(--notes-file "${notes_file}")
  else
    create_args+=(--notes "Automated ${APP_NAME} ${channel} release.")
  fi
  if [[ "${prerelease}" == true ]]; then
    create_args+=(--prerelease --latest=false)
  else
    create_args+=(--latest)
  fi
  gh "${create_args[@]}"
fi
release_url="$(gh release view "${tag}" -R "${repo}" --json url --jq .url)"
gh release upload "${tag}" -R "${repo}" "${final_dmg}" --clobber

if [[ "${channel}" != alpha ]]; then
  gh release upload "${tag}" -R "${repo}" "${update_zip}" --clobber

  # GitHub feed read by builds before 0.17.0. The repository is private, so it
  # is a maintainer-only archive now; installs read the R2 feed. Only a
  # release without appcast.xml may bootstrap a feed.
  log "Updating the GitHub auto-update appcast"
  appcast_dir="$(mktemp -d "${TMPDIR:-/tmp}/picky-appcast.XXXXXX")"
  appcast_args=()
  if gh release view auto-update -R "${repo}" --json assets --jq '.assets[].name' | grep -qxF appcast.xml; then
    gh release download auto-update -R "${repo}" --pattern appcast.xml --dir "${appcast_dir}"
    appcast_args+=(--require-existing)
  fi
  python3 "${POLICY_ROOT}/scripts/update-sparkle-appcast.py" \
    ${appcast_args[@]+"${appcast_args[@]}"} \
    --require-no-shrink \
    --appcast "${appcast_dir}/appcast.xml" \
    --repository "${repo}" \
    --marketing-version "$(m marketing_version)" \
    --build-number "$(m build_number)" \
    --release-channel "${channel}" \
    --download-url "https://github.com/${repo}/releases/download/${tag}/$(m update_zip_name)" \
    --ed-signature "$(m ed_signature)" \
    --length-bytes "$(m length_bytes)"
  gh release upload auto-update -R "${repo}" "${appcast_dir}/appcast.xml" --clobber
  rm -rf "${appcast_dir}"
fi

log "Publishing to R2 (dl.picky.day)"
(
  set -a
  # shellcheck disable=SC1090
  source "${R2_ENV}"
  set +a
  AWS_ACCESS_KEY_ID="${R2_ACCESS_KEY_ID}" AWS_SECRET_ACCESS_KEY="${R2_SECRET_ACCESS_KEY}" \
  PICKY_R2_ENDPOINT="${R2_ENDPOINT}" PICKY_R2_BUCKET="${R2_BUCKET}" \
  TARGET_TAG="${tag}" RELEASE_CHANNEL="${channel}" FINAL_DMG="${final_dmg}" \
  UPDATE_ZIP="$( [[ "${channel}" != alpha ]] && echo "${update_zip}" )" \
  ED_SIGNATURE="$(m ed_signature)" LENGTH_BYTES="$(m length_bytes)" \
  MARKETING_VERSION="$(m marketing_version)" BUILD_NUMBER="$(m build_number)" DMG_SHA256="$(m sha256)" \
    "${POLICY_ROOT}/scripts/publish-r2-release.sh"
)

log "Recording build metadata in the release notes"
notes_dir="$(mktemp -d "${TMPDIR:-/tmp}/picky-notes.XXXXXX")"
gh release view "${tag}" -R "${repo}" --json body --jq .body > "${notes_dir}/current.md"
cat > "${notes_dir}/block.md" <<EOF
<!-- picky-notarized-build:start -->
### Notarized macOS ${channel} build

- Download: [$(m final_dmg_name)](https://dl.picky.day/releases/${tag}/$(m final_dmg_name))
- Version: $(m marketing_version) ($(m build_number))
- Build label: $(m build_label)
- Release channel: ${channel}
- Git SHA: $(m git_sha)
- SHA256: \`$(m sha256)\`
- Apple notary submission ID: \`$(m dmg_submission_id)\`
- UI gate: ${gate_note}

Install:
1. Double-click the dmg to mount it.
2. Drag \`${APP_NAME}.app\` onto the \`Applications\` shortcut.
3. Open \`${APP_NAME}\` and grant requested macOS permissions.
<!-- picky-notarized-build:end -->
EOF
python3 - "${notes_dir}/current.md" "${notes_dir}/block.md" "${notes_dir}/updated.md" <<'PY'
import re, sys
from pathlib import Path
current = Path(sys.argv[1]).read_text()
block = Path(sys.argv[2]).read_text().strip() + "\n"
pattern = re.compile(r"<!-- picky-notarized-build:start -->.*?<!-- picky-notarized-build:end -->\n?", re.S)
if pattern.search(current):
    updated = pattern.sub(block, current)
else:
    updated = current.rstrip()
    updated = f"{updated}\n\n{block}" if updated else block
Path(sys.argv[3]).write_text(updated, encoding="utf-8")
PY
gh release edit "${tag}" -R "${repo}" --notes-file "${notes_dir}/updated.md"
if [[ "${channel}" == stable ]]; then
  gh release edit "${tag}" -R "${repo}" --latest
fi
rm -rf "${notes_dir}"

# Every public endpoint installed apps depend on, read back from the internet.
# Runs before Slack so a broken distribution is never announced as released.
log "Checking the public distribution"
python3 "${POLICY_ROOT}/scripts/check-distribution-health.py" \
  || die "${tag} is published but the distribution check failed; follow runbook/rollback.md"

if [[ -n "${PICKY_SLACK_BOT_TOKEN:-}" && -n "${PICKY_RELEASE_SLACK_CHANNEL_ID}" ]]; then
  log "Notifying Slack"
  payload="$(jq -n \
    --arg channel "${PICKY_RELEASE_SLACK_CHANNEL_ID}" --arg tag "${tag}" --arg title "${title}" \
    --arg release_url "${release_url}" --arg dmg "$(m final_dmg_name)" \
    --arg dmg_url "https://dl.picky.day/releases/${tag}/$(m final_dmg_name)" \
    --arg version "$(m marketing_version) ($(m build_number))" --arg release_channel "${channel}" \
    --arg build_label "$(m build_label)" --arg sha "$(m git_sha)" --arg sha256 "$(m sha256)" \
    --arg gate "${gate_text}" '
    {channel: $channel, text: ("Picky notarized DMG is ready: " + $dmg),
     unfurl_links: false, unfurl_media: false,
     blocks: [
       {type: "header", text: {type: "plain_text", text: "Picky notarized DMG is ready"}},
       {type: "section", text: {type: "mrkdwn",
         text: ("*<" + $release_url + "|" + $title + ">*\nBuilt, notarized, and published from a local release run.")}},
       {type: "section", fields: [
         {type: "mrkdwn", text: ("*Version*\n" + $version)},
         {type: "mrkdwn", text: ("*Channel*\n" + $release_channel)},
         {type: "mrkdwn", text: ("*Tag*\n`" + $tag + "`")},
         {type: "mrkdwn", text: ("*Build label*\n`" + $build_label + "`")},
         {type: "mrkdwn", text: ("*Git SHA*\n`" + $sha + "`")},
         {type: "mrkdwn", text: ("*DMG*\n<" + $dmg_url + "|" + $dmg + ">")}]},
       {type: "context", elements: [
         {type: "mrkdwn", text: ("SHA256: `" + $sha256 + "`")},
         {type: "mrkdwn", text: $gate}]}]}')"
  response="$(curl -fsS -X POST https://slack.com/api/chat.postMessage \
    -H "Authorization: Bearer ${PICKY_SLACK_BOT_TOKEN}" \
    -H "Content-Type: application/json; charset=utf-8" --data "${payload}")"
  [[ "$(jq -r .ok <<<"${response}")" == true ]] || echo "Slack notification failed: $(jq -r .error <<<"${response}")" >&2
fi

log "Released ${tag}: ${release_url}"
