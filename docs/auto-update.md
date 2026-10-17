# Auto-update Guide

Picky uses [Sparkle 2](https://sparkle-project.org) for in-app updates. Updates
are signed with EdDSA, hosted on Cloudflare R2 behind `https://dl.picky.day`,
and delivered through a single appcast that splits stable and beta into
channels. Builds released before the R2 switch still read the GitHub
`auto-update` feed, which the release workflow keeps updating until the repo
goes private (`docs/private-distribution-migration.md`).

## Design summary

| Item              | Decision                                                                           |
| ----------------- | ---------------------------------------------------------------------------------- |
| Framework         | Sparkle 2 via SwiftPM (`https://github.com/sparkle-project/Sparkle`)               |
| Signature         | EdDSA (`SUPublicEDKey` in `Info.plist`, private key in GitHub Secrets)             |
| Update payload    | Notarized `.zip` (separate from the user-facing `.dmg`)                            |
| Appcast hosting   | `https://dl.picky.day/appcast.xml` (R2 bucket `picky-releases`, never edge-cached); legacy GitHub `auto-update` asset kept in sync during the transition |
| Channels          | Single `appcast.xml` with explicit `<sparkle:channel>` tags on every item          |
| stable on appcast | Items with `<sparkle:channel>stable</sparkle:channel>` only                        |
| beta on appcast   | Items with `<sparkle:channel>beta</sparkle:channel>` only                          |
| Auto check        | ON, every 4 hours — Picky's own timer calling `checkForUpdateInformation()`        |
| Auto download     | OFF, always. `automaticallyDownloadsUpdates` is forced to `false` on every launch  |
| UX                | Hub dashboard update card only; Picky implements `SPUUserDriver` and never shows Sparkle's windows |
| alpha builds      | `SPUUpdater` is **not** started — trusted sideload testers update manually via the next internal alpha zip/package |
| Settings entry    | `CompanionPanelStatusView` adds an **Updates** section with a read-only channel    |
| Menu entry        | `Check for Updates…` in the app menu commands                                      |

References:
- Sparkle 2 API: <https://sparkle-project.github.io/documentation/api-reference/>
- Channels: <https://sparkle-project.github.io/documentation/api-reference/Protocols/SPUUpdaterDelegate.html#//api/name/allowedChannelsForUpdater:>
- Programmatic setup: <https://sparkle-project.github.io/documentation/programmatic-setup>
- Code signing & sandboxing: <https://sparkle-project.github.io/documentation/sandboxing/>

## How channel selection works

`PickyUpdaterController` uses the app bundle's own `releaseChannel` from
`PickyBuildInfo.json` and reports that fixed build channel to Sparkle through
`SPUUpdaterDelegate.allowedChannelsForUpdater:`:

| App build channel | `allowedChannels` | Items the updater considers                                     |
| ----------------- | ----------------- | --------------------------------------------------------------- |
| `stable`          | `["stable"]`     | Items tagged `<sparkle:channel>stable</sparkle:channel>` only   |
| `beta`            | `["beta"]`       | Items tagged `<sparkle:channel>beta</sparkle:channel>` only     |

Sparkle always considers default (no-channel) items in addition to explicitly
allowed channels, so Picky's appcast generator writes an explicit `stable` or
`beta` channel tag on every item and migrates older no-channel items to
`stable` the next time it updates `appcast.xml`. This keeps stable apps on
stable updates and beta apps on beta updates.

`alpha` is **not** a Sparkle channel. Builds with `releaseChannel == "alpha"`
in `PickyBuildInfo.json` skip starting the updater entirely.

## Checking and installing are separate

Picky used to let Sparkle download updates in the background and install the
stored archive when the user pressed Update. The stored archive goes stale: a
user who left the notice sitting for a week installed the build from a week
ago, not the newest one. Worse, returning `YES` from
`willInstallUpdateOnQuit` stalls Sparkle's update cycle, so that stale archive
was also the last thing Picky ever found.

The flow now splits in two:

| Step | What runs | What it may do |
| --- | --- | --- |
| Periodic check (4 h) and **Check for updates** | `SPUUpdater.checkForUpdateInformation()` | Read the appcast. Never downloads, never shows a window. |
| **Update** in the Hub | `SPUUpdater.checkForUpdates()` | Fresh appcast read; the item that check returns is downloaded and installed. |

Because the install path re-reads the feed, a release published after the card
appeared is the one that gets installed. `PickyUpdaterController` owns the
timer (`scheduledCheckInterval`, 4 hours, first check 20 s after launch) and
skips a scheduled check while any session is in progress — Sparkle ignores
`checkForUpdateInformation()` during an active session. A click that lands
during a running check is remembered and started from
`updater(_:didFinishUpdateCycleFor:error:)` instead of being dropped.

`SUEnableAutomaticChecks` stays in `Info.plist` so Sparkle never shows its
permission prompt, but `automaticallyChecksForUpdates` is set to `false` at
startup: Sparkle's own scheduler would run a full driver that downloads or
alerts. `automaticallyDownloadsUpdates` is set to `false` at startup too,
which also overwrites the `SUAutomaticallyUpdate` value persisted for users of
earlier Picky versions.

## Dashboard update card

`PickyUpdateUserDriver` is Picky's `SPUUserDriver`; it maps Sparkle callbacks
onto `PickyUpdateUserDriverHost` (implemented by `PickyUpdaterController`),
which feeds `PickyDashboardUpdateState`. `PickyHubDashboardUpdateCard` renders
that state under the dashboard greeting. Sparkle types stop at the driver, so
the controller and its tests stay Sparkle-free. UX draft:
`docs/prototypes/picky-update-card/`.

| State | Card | Primary action |
| ---- | ---- | -------------- |
| Information check found a newer version | Available | **Update**: fresh check, then download |
| A requested check is running | Checking | busy |
| `showDownloadInitiated` … `showDownloadDidReceiveData` | Getting ready (with %) | busy |
| `showReadyToInstallAndRelaunch` | Ready | **Update and Restart** |
| `showUpdaterError`, `updater(_:failedToDownloadUpdate:error:)` | Failed | Retry |
| A requested check found nothing | Up to date (clears after 8 s) | — |

- The relaunch answer is never given on Picky's own: the driver holds Sparkle's
  reply block and calls `confirmReadyUpdateInstall`, which asks when any Pickle
  is `running` or `queued`. Cancelling leaves the card on **Update and
  Restart**; the archive stays on disk and Sparkle still installs it on quit.
  On restart agentd reloads saved conversations and reattaches or blocks
  interrupted Pickles.
- Information-only appcast items (`informationOnlyUpdate`) are never
  downloaded; the card links to their page instead.
- An archive Sparkle already holds — downloaded by an older Picky, or an
  interrupted install — is shown as Available rather than installed silently.
  Those users install that older build; Picky does not cancel it.
- "Later" stores the version in `PickyDashboardDismissedUpdateVersion`; a newer
  version shows the card again, and asking for a check clears it so the result
  of what the user just asked for is always visible.

## One-time setup

### 1. Generate the EdDSA key pair

After Sparkle is added as a SwiftPM dependency, Xcode resolves it under
`~/Library/Developer/Xcode/DerivedData/.../SourcePackages/artifacts/sparkle/Sparkle/bin/`.
The same `bin/` directory ships `generate_keys` and `sign_update`. From a clean
checkout:

```bash
xcodebuild -resolvePackageDependencies -project Picky.xcodeproj -scheme Picky
SPARKLE_BIN="$(/usr/bin/find ~/Library/Developer/Xcode/DerivedData -path '*/artifacts/sparkle/Sparkle/bin' -type d -print -quit)"
"${SPARKLE_BIN}/generate_keys"
```

`generate_keys` stores the private key in the macOS keychain and prints the
matching public key. Copy that public key into `Picky/Info.plist` under
`SUPublicEDKey`.

### 2. Export the private key for CI

```bash
"${SPARKLE_BIN}/generate_keys" -x ~/picky-sparkle-private.txt
```

Add the exported file's contents to GitHub Secrets:

| Secret name                      | Value                                                                  |
| -------------------------------- | ---------------------------------------------------------------------- |
| `PICKY_SPARKLE_ED_PRIVATE_KEY`   | Contents of `~/picky-sparkle-private.txt` (EdDSA private key)          |
| `PICKY_SLACK_BOT_TOKEN`          | Slack Bot User OAuth Token with `chat:write` for release notifications |

The CI workflow imports this secret into a temporary file and passes it to
`sign_update -f <file> <zip>` per release.

After exporting, **shred the local copy**:

```bash
rm -P ~/picky-sparkle-private.txt
```

### 3. Configure Slack release notifications

The notarized release workflow posts a success message after the DMG is
notarized, uploaded to the GitHub Release, and release notes are updated. It
uses Slack Web API `chat.postMessage`, not the in-app feedback webhook/token.

1. Add a repository secret named `PICKY_SLACK_BOT_TOKEN` with a Slack Bot User
   OAuth token that has the `chat:write` scope.
2. Invite the bot to the release-notification channel.
3. The destination channel is configured in
   `.github/workflows/beta-notarized-release.yml` as
   `PICKY_RELEASE_SLACK_CHANNEL_ID` (`C0B41QL02SU`).

References:
- Slack `chat.postMessage`: <https://api.slack.com/methods/chat.postMessage>
- Slack message formatting: <https://api.slack.com/reference/surfaces/formatting>

### 4. Pre-create the `auto-update` tag

The appcast lives at a stable URL so we never need to update `SUFeedURL` in
`Info.plist`. Create a tag named `auto-update` once and the CI workflow attaches
`appcast.xml` to that tag's release on every notarized build.

```bash
git tag -a auto-update -m "Sparkle appcast asset anchor"
git push origin auto-update
gh release create auto-update --title "Picky appcast" --notes "Sparkle appcast asset anchor — do not delete."
```

`SUFeedURL` in `Info.plist`:

```text
https://github.com/Jonghakseo/picky/releases/download/auto-update/appcast.xml
```

## Release version policy

New releases use channel-canonical SemVer tags while keeping the bundle's
marketing version numeric:

| Channel | Tag | GitHub Release | `CFBundleShortVersionString` |
| --- | --- | --- | --- |
| stable | `X.Y.Z` | normal release, Latest | `X.Y.Z` |
| beta | `X.Y.Z-beta.N` | Pre-release, not Latest | `X.Y.Z` |
| alpha (when CI-published) | `X.Y.Z-alpha.N` | Pre-release, not Latest | `X.Y.Z` |

The tag has no `v` prefix. Existing plain-number beta and `*-stable` releases
remain untouched. Manual reruns of an existing historical GitHub Release must
set `allow_legacy_tag=true` and `create_release_if_missing=false`; new releases
must never use that escape hatch.
`scripts/release-version-policy.py` validates the tag, channel, GitHub
prerelease state, and numeric marketing version before packaging.

## Release flow

1. Push a canonical tag. Publish `X.Y.Z` as a normal GitHub Release to run
   `.github/workflows/beta-notarized-release.yml` as a **stable** build, or
   publish `X.Y.Z-beta.N` as a GitHub Pre-release for a **beta** build. A manual
   `workflow_dispatch` must provide matching `release_channel` and `prerelease`
   values.
2. The workflow:
   - Builds the signed app, notarizes the `.app`, staples it.
   - Builds the user-facing `.dmg` and notarizes/staples that.
   - Builds an additional **zip enclosure** (`Picky-<ver>-<label>-update.zip`).
   - Calls `sign_update` with the imported EdDSA private key on the zip.
   - Updates `appcast.xml` (downloaded from the `auto-update` release, same
     build/channel item replaced on rerun, new `<item>` prepended, then
     re-uploaded with `gh release upload --clobber`).
   - Uploads both the user `.dmg` and the update `.zip` to the version tag's
     release.
   - Sends a Slack notification to the release channel with direct links to the
     GitHub Release page, DMG asset, and GitHub Actions run.
3. When users running stable launch the app, Picky reads `appcast.xml` every
   4 hours, finds the newest item tagged `stable`, and shows the Hub card.
   Nothing is downloaded until the user presses Update.
4. Beta users do the same and get the newest item tagged `beta`.

## Why a separate zip enclosure (and not the DMG)?

Sparkle technically supports DMG enclosures, but DMGs require a mount step that
inflates install time and increases the chance of a partially-installed update.
Sparkle's own [code-signing guide](https://sparkle-project.github.io/documentation/code-signing/)
recommends zip for delta-friendly, fast installs. The DMG remains the
first-install acquisition path for users who download from the GitHub Release
page.

## Local validation

Without publishing a real release, run a smoke check by:

1. Building a `beta`-channel package:
   ```bash
   PICKY_RELEASE_CHANNEL=beta ./scripts/package-signed-app.sh
   ```
2. Pointing `SUFeedURL` at a local file via `defaults` for the running app:
   ```bash
   defaults write com.jonghakseo.picky SUFeedURL "file:///tmp/test-appcast.xml"
   ```
3. Hosting `/tmp/test-appcast.xml` and a higher-version zip locally, then using
   `Check for Updates…` from the menu.
4. To verify the stale-version fix, raise the version in the local appcast
   after the card appears, then press **Update**: the newly published version
   is the one that downloads.

## Troubleshooting

- **`SUNoUpdateError` when running an alpha build**: expected — alpha builds do
  not start `SPUUpdater`. Repackage with `PICKY_RELEASE_CHANNEL=beta` (or
  `stable`) to test the updater path.
- **`SUSignatureError`**: the `SUPublicEDKey` in `Info.plist` doesn't match the
  private key that signed the appcast item. Verify with
  `sign_update -p ~/picky-sparkle-private.txt`.
- **Daemon crashes on relaunch**: Sparkle relaunch handling flows through
  `PickyUpdaterController.updaterWillRelaunchApplication(_:)`; `PickyApp`
  wires that callback to terminate Pickle child daemons and stop the bundled
  `picky-agentd` before Sparkle replaces the bundle. If the daemon crashes
  during an update, check `~/Library/Application Support/Picky/Logs/agentd.stderr.log`
  around the relaunch timestamp.
