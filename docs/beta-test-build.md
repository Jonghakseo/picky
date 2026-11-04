# Beta Test Build Guide

This guide is for **Developer ID-signed, notarized macOS beta builds** that can be shared with external or less-trusted testers without asking them to remove quarantine attributes manually.

Use this when the alpha flow in [`docs/alpha-test-build.md`](./alpha-test-build.md) is no longer enough. Apple documents Developer ID + notarization as the expected path for distributing macOS software outside the Mac App Store: <https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution>.

## Scope

Use this flow when all of the following are true:

- The tester should be able to open the app through Gatekeeper normally.
- The app is distributed outside the Mac App Store.
- You have access to a **Developer ID Application** certificate.
- You have a working `notarytool` credential profile.
- The build is intended for beta distribution, not local-only smoke testing.

Do **not** use this flow for App Store/TestFlight distribution. The current release flow (`scripts/release-local.sh`) publishes a signed/notarized DMG for testers and a separate Sparkle update zip/appcast for automatic updates. Local zip steps below are kept as a manual fallback/debugging path, not the primary beta artifact.

## Release automation

Notarized releases are built on the release Mac by `scripts/release-local.sh` (see `runbook/release.md`). For a pushed tag it:

1. for stable tags, runs the WindowServer UI gate after the build in a disposable local VM (`scripts/vm-ui-gate/run.sh`), or on GitHub with `--github-ui-gate`; beta and alpha skip it,
2. runs `./scripts/package-signed-app.sh` with `PICKY_RELEASE_CHANNEL=beta` or `stable` and the keychain Developer ID identity,
3. re-signs nested native Node add-ons, the bundled Node runtime, and the final app with secure timestamps,
4. creates a styled DMG with `scripts/dmg/create-styled-dmg.sh`,
5. signs, notarizes (`notarytool --keychain-profile picky-notary`), staples, and validates the DMG,
6. creates and Sparkle-signs a separate update zip from the notarized app,
7. after the gates succeed, uploads the DMG and update zip to the GitHub Release and to `https://dl.picky.day`,
8. updates both appcasts (GitHub `auto-update` and R2), and
9. inserts/updates a release-note block between `<!-- picky-notarized-build:start -->` and `<!-- picky-notarized-build:end -->`.

New beta tags must use `X.Y.Z-beta.N` with `N` starting at 1. The app bundle
keeps numeric `CFBundleShortVersionString=X.Y.Z`; channel identity stays in
`PickyBuildInfo.json`, the build label, GitHub release metadata, and Sparkle's
explicit channel. Existing historical plain-number beta tags are not renamed,
and the local release script refuses to rebuild them.

### Release machine inputs

The release Mac needs, outside the repo:

| Input | Where |
| --- | --- |
| Developer ID Application certificate and key | login keychain (`security find-identity -v -p codesigning`) |
| notarytool credentials | keychain profile `picky-notary` (`xcrun notarytool store-credentials picky-notary`) |
| Sparkle EdDSA private key | login keychain, account `ed25519` |
| Signing identity, team, notary profile name, Slack token/channels | `~/.config/picky/release.env` (mode 600) |
| R2 upload token | `~/.config/picky/r2-release-credentials.env` (mode 600) |

The GitHub repository secrets from the former CI pipeline (`PICKY_DEVELOPER_ID_CERT_*`, `PICKY_NOTARY_*`, `PICKY_SPARKLE_ED_PRIVATE_KEY`, `PICKY_SLACK_*`, `PICKY_R2_*`) are no longer read by any workflow. They remain as a backup for setting up another release Mac.

## Required local credentials

Check the Developer ID signing identity:

```bash
security find-identity -v -p codesigning | grep 'Developer ID Application'
```

Expected local identity format for the current beta flow:

```text
Developer ID Application: Example Org (TEAMID)
```

Check the notary profile:

```bash
xcrun notarytool history \
  --keychain-profile picky-notary \
  --output-format json \
  --no-progress
```

If the profile is missing, create/store credentials first. See Apple's `notarytool` documentation: <https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution/customizing_the_notarization_workflow>.

## Build

Start from the Picky repository. Confirm the worktree before building so unrelated local changes are intentional:

```bash
git status --short --branch
```

Build a Developer ID-signed beta Release package without changing Xcode project defaults:

```bash
PICKY_RELEASE_CHANNEL=beta \
PICKY_CODE_SIGN_IDENTITY="Developer ID Application: Example Org (TEAMID)" \
PICKY_DEVELOPMENT_TEAM="TEAMID" \
./scripts/package-signed-app.sh
```

The script writes:

```text
build/package/export/Picky.app
build/package/Picky-<version>-beta.<build>-<git-sha>-<timestamp>.zip
```

It also embeds build metadata in:

```text
build/package/export/Picky.app/Contents/Resources/PickyBuildInfo.json
```

The package script signs the app bundle and bundles pinned Node by default. The release script still performs a final explicit Developer ID re-sign before DMG creation because notarization validates nested native Node add-ons, the bundled Node binary, secure timestamps, and release entitlements strictly.

The sections below describe the legacy/manual zip fallback that is useful for debugging notarization locally. The primary release artifact is the signed/notarized/stapled DMG created by `scripts/release-local.sh`.

## Re-sign for notarization

Apple notarization rejects archives with debug entitlements such as `com.apple.security.get-task-allow`, unsigned nested binaries, invalid Developer ID signatures, or missing secure timestamps. See Apple's common issue guide: <https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution/resolving_common_notarization_issues>.

Run this after `package-signed-app.sh`:

```bash
APP="$PWD/build/package/export/Picky.app"
IDENTITY="Developer ID Application: Example Org (TEAMID)"

# Sign native Node add-ons bundled under agentd.
while IFS= read -r -d '' file; do
  if /usr/bin/file "$file" | /usr/bin/grep -q 'Mach-O'; then
    /usr/bin/codesign \
      --force \
      --options runtime \
      --timestamp \
      --sign "$IDENTITY" \
      "$file"
  fi
done < <(/usr/bin/find "$APP/Contents/Resources/agentd" -type f -print0)

# Re-sign the final app with the checked-in release entitlements.
/usr/bin/codesign \
  --force \
  --deep \
  --options runtime \
  --timestamp \
  --entitlements Picky/Picky.entitlements \
  --sign "$IDENTITY" \
  "$APP"

/usr/bin/codesign --verify --deep --strict --verbose=2 "$APP"
/usr/bin/codesign -d --entitlements :- "$APP" 2>/dev/null | /usr/bin/plutil -p -
```

Confirm the printed entitlements do **not** include:

```text
com.apple.security.get-task-allow
```

## Legacy manual zip notarization fallback

For local notarization debugging, create a fresh zip after the final re-sign:

```bash
UPLOAD_ZIP="$PWD/build/package/Picky-beta-notary-upload.zip"
rm -f "$UPLOAD_ZIP"
(
  cd build/package/export
  /usr/bin/ditto -c -k --sequesterRsrc --keepParent Picky.app "$UPLOAD_ZIP"
)
```

Do not submit a raw `.app` bundle. Submit a zip, DMG, or pkg container. Apple documents supported notarization upload formats in the notarization workflow guide: <https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution/customizing_the_notarization_workflow>.

## Submit to Apple Notary service

```bash
xcrun notarytool submit "$UPLOAD_ZIP" \
  --keychain-profile picky-notary \
  --wait
```

Save the submission ID printed by `notarytool`. If the result is `Invalid`, inspect the log:

```bash
SUBMISSION_ID="<submission-id>"
xcrun notarytool log "$SUBMISSION_ID" \
  --keychain-profile picky-notary \
  --output-format json > "build/package/notary-log-$SUBMISSION_ID.json"
```

Common Picky-specific failures:

- `The executable requests the com.apple.security.get-task-allow entitlement.`
  - Re-run the final app re-sign with `Picky/Picky.entitlements`.
- `The binary is not signed` for `*.node` files under `Contents/Resources/agentd/node_modules`.
  - Re-run the nested Mach-O signing loop.
- `The signature does not include a secure timestamp.`
  - Ensure the re-sign commands include `--timestamp` and are not using ad-hoc signing.

## Staple and validate

After `notarytool submit --wait` returns `Accepted`, staple the ticket to the app and validate it:

```bash
APP="$PWD/build/package/export/Picky.app"

xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
/usr/bin/codesign --verify --deep --strict --verbose=2 "$APP"
/usr/sbin/spctl -a -vvv --type execute "$APP"
/usr/bin/lipo -info "$APP/Contents/MacOS/Picky"
cat "$APP/Contents/Resources/PickyBuildInfo.json"
```

Expected results:

- `stapler validate` prints `The validate action worked!`
- `spctl` prints `accepted` and `source=Notarized Developer ID`
- `lipo` reports `arm64` for the current Apple Silicon beta build

## Legacy final distribution zip

If you used the manual zip fallback, create the zip **after stapling**. Beta/stable releases should instead share the notarized DMG artifact:

```bash
read MARKETING_VERSION BUILD_LABEL < <(python3 - <<'PY'
import json
from pathlib import Path
info = json.loads(Path('build/package/export/Picky.app/Contents/Resources/PickyBuildInfo.json').read_text())
print(info['marketingVersion'], info['buildLabel'])
PY
)
FINAL_ZIP="$PWD/build/package/Picky-${MARKETING_VERSION}-${BUILD_LABEL}-notarized.zip"

rm -f "$FINAL_ZIP"
(
  cd build/package/export
  /usr/bin/ditto -c -k --sequesterRsrc --keepParent Picky.app "$FINAL_ZIP"
)

shasum -a 256 "$FINAL_ZIP"
```

Verify the final zip by extracting it in a temporary directory:

```bash
TMP_DIR="$(mktemp -d /tmp/picky-notarized-verify.XXXXXX)"
/usr/bin/ditto -x -k "$FINAL_ZIP" "$TMP_DIR"
xcrun stapler validate "$TMP_DIR/Picky.app"
/usr/sbin/spctl -a -vvv --type execute "$TMP_DIR/Picky.app"
rm -rf "$TMP_DIR"
```

## Share with beta testers

For regular releases, send `https://picky.day` or the release's `https://dl.picky.day/releases/<tag>/` DMG link. Do not send the raw app bundle or any pre-staple upload container. If you used the legacy manual zip fallback, send only the final `*-notarized.zip` created after stapling.

Suggested message:

```text
Picky beta build

Download: <dmg link>
Version: <marketing version> (<build number>)
Build label: <build label>
SHA256: <sha256>

Install:
1. Open the DMG.
2. Drag Picky.app to Applications.
3. Open Picky.
4. Grant macOS permissions when prompted: Accessibility, Screen Recording, Microphone, and Speech Recognition if needed.
```

Because this build is Developer ID-signed, notarized, and stapled, testers normally should **not** need:

```bash
xattr -dr com.apple.quarantine /Applications/Picky.app
```

## macOS permissions across updates

macOS privacy permissions are tied to the app identity, including bundle identifier and code signing requirement. Picky's bundle identifier is:

```text
com.jonghakseo.picky
```

Expected behavior:

- Moving from ad-hoc/dev-signed builds to the first Developer ID notarized build may require granting Accessibility, Screen Recording, Microphone, or Speech Recognition again.
- Updating from one Developer ID notarized Picky build to the next should generally preserve permissions if the bundle identifier and signing identity remain stable.
- Ask testers to keep the app at `/Applications/Picky.app` for the least surprising update behavior.

## Runtime troubleshooting

The packaged app resolves `picky-agentd` in this order:

1. `PICKY_AGENTD_ROOT`, when explicitly set.
2. Bundled `Picky.app/Contents/Resources/agentd/dist/index.js`.
3. Friendly startup failure.

If the app launches but the daemon does not start, ask the tester to check bundled-runtime diagnostics first:

```bash
ls -la ~/Library/Application\ Support/Picky/Logs/
cat ~/Library/Application\ Support/Picky/Logs/agentd.node-preflight.json 2>/dev/null || true
tail -200 ~/Library/Application\ Support/Picky/Logs/agentd.stderr.log
```

A packaged beta normally uses the bundled `Contents/Resources/agentd-runtime/bin/node`; `node --version` is only useful when testing a source/dev override, `PICKY_NODE_PATH`, or a `PICKY_SKIP_NODE_BUNDLE=1` package.

## References

- Apple notarization overview: <https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution>
- Apple Developer ID distribution: <https://developer.apple.com/developer-id/>
- Apple notarization workflow customization: <https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution/customizing_the_notarization_workflow>
- Apple common notarization issues: <https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution/resolving_common_notarization_issues>
- Apple `stapler` usage is covered as part of notarization workflow guidance: <https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution>
