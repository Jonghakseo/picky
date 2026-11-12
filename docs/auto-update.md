# Auto-update Guide

Picky uses [Sparkle 2](https://sparkle-project.org) for in-app updates. Updates
are signed with EdDSA, hosted on Cloudflare R2 behind `https://dl.picky.day`,
and delivered through a single appcast that splits stable and beta into
channels. Builds released before 0.17.0 read the GitHub `auto-update` feed.
The repository has been private since 2026-10-17, so that feed now answers
anonymous requests with 404; the release script still writes it as an
authenticated archive (`docs/private-distribution-migration.md`).

## Design summary

| Item              | Decision                                                                           |
| ----------------- | ---------------------------------------------------------------------------------- |
| Framework         | Sparkle 2 via SwiftPM (`https://github.com/sparkle-project/Sparkle`)               |
| Signature         | EdDSA (`SUPublicEDKey` in `Info.plist`, private key in the release Mac's login keychain, account `ed25519`) |
| Update payload    | Notarized `.zip` (separate from the user-facing `.dmg`)                            |
| Appcast hosting   | `https://dl.picky.day/appcast.xml` (R2 bucket `picky-releases`, never edge-cached); GitHub `auto-update` asset kept as a private archive |
| Channels          | Single `appcast.xml` with explicit `<sparkle:channel>` tags on every item          |
| stable on appcast | Items with `<sparkle:channel>stable</sparkle:channel>` only                        |
| beta on appcast   | Items with `<sparkle:channel>beta</sparkle:channel>` only                          |
| Auto check        | ON, every 4 hours — Picky's own timer calling `checkForUpdateInformation()`        |
| Auto download     | OFF, always. `automaticallyDownloadsUpdates` is forced to `false` on every launch  |
| UX                | Hub dashboard update card only; Picky implements `SPUUserDriver` and never shows Sparkle's windows |
| alpha builds      | `SPUUpdater` is **not** started — trusted sideload testers update manually via the next internal alpha zip/package |
| Settings entry    | Hub > Settings has an **Updates** card (`Picky/Hub/Pages/PickyHubSettingsPage.swift`): a channel menu that only stores the setting (the installed bundle decides which channel it follows), the automatic-check toggle, and the update button |
| Menu entry        | App menu item that runs the shared update button action; its title follows that action (`Check for Updates…`, `Install Update`, `Update and Restart`, `What's New`) |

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
  reply block and calls `confirmReadyUpdateInstall`. When the download the
  user started finishes, it always asks before relaunching. Pressing **Update
  and Restart** asks only when a Pickle is `running`, `queued`, or waiting on a
  question. Cancelling leaves the card on **Update and Restart**; the archive
  stays on disk and Sparkle still installs it on quit.
- The Hub sidebar, Settings, and app-menu update buttons share one action and
  label it by what a press does: **Check for updates** reads the feed only,
  **Install Update** appears once a newer version is known, then **Update and
  Restart**.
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

## Release credentials and tools

### 1. Keep the existing EdDSA key pair

Key generation is already complete. Shipped builds carry the matching
`SUPublicEDKey` in `Picky/Info.plist`; a new key pair would break their update
path. Do not run bare `generate_keys` on a clean checkout or a new release Mac:
when the keychain has no key, that command creates one. Moving release machines
means importing the existing key, not replacing the public key in the app.

Sparkle's resolved artifact supplies both `generate_keys` and `sign_update`.
Agent builds use the shared DerivedData path from [AGENTS.md](../AGENTS.md#build-test-package):

```bash
SPARKLE_BIN="$HOME/Library/Caches/Picky/AgentDD/SourcePackages/artifacts/sparkle/Sparkle/bin"
test -x "${SPARKLE_BIN}/sign_update"
```

If it is missing, resolve the pinned SwiftPM packages with Xcode 27.1 and the
same DerivedData path, following the build-ownership rules in `AGENTS.md`.
`SPARKLE_BIN` is reused below. `generate_keys -p` only prints the public half of
an existing key; it does not generate or export private key material. The
[official Sparkle setup guide](https://sparkle-project.org/documentation/)
describes first-time key generation for a new product, not key rotation for Picky.

### 2. Release machine inputs

Releases are signed on the release Mac by `scripts/release-local.sh`.
`sign_update` reads the private key straight from the login keychain (account
`ed25519`) whenever no `--ed-key-file` is passed; routine releases do not need
a private-key file. The keychain on the release Mac is the source of truth.
A copy was stored in the GitHub secret `PICKY_SPARKLE_ED_PRIVATE_KEY` for the
former CI pipeline; no workflow reads it now. Do not treat that historical
copy as a verified recovery source. Do not export the key from the keychain
or create a key file for routine diagnostics. Only when setting up another
release Mac, import a saved copy with `generate_keys -f <file>` and delete the
file afterwards.

### 3. Configure Slack release notifications

After a successful publish the release script posts to Slack with
`chat.postMessage`, using `PICKY_SLACK_BOT_TOKEN` (a bot token with
`chat:write`) and `PICKY_RELEASE_SLACK_CHANNEL_ID` (`C0B41QL02SU`) from
`~/.config/picky/release.env`. Invite the bot to that channel. The same token
and `PICKY_SLACK_CHANNEL_ID` are baked into the app for in-app feedback.

References:
- Slack `chat.postMessage`: <https://api.slack.com/methods/chat.postMessage>

### 4. Preserve the existing `auto-update` tag

The legacy appcast lived at a stable GitHub URL. The `auto-update` tag and
release already exist, and the release script still updates their private
archive. Do not recreate or delete them during routine releases. The commands
below record the original setup, not a pending step.

```bash
git tag -a auto-update -m "Sparkle appcast asset anchor"
git push origin auto-update
gh release create auto-update --title "Picky appcast" --notes "Sparkle appcast asset anchor — do not delete."
```

`SUFeedURL` in `Info.plist` (since 0.17.0):

```text
https://dl.picky.day/appcast.xml
```

The `auto-update` release asset was the feed for builds before 0.17.0. The
repository is private now, so it serves only as an authenticated archive.

## Release version policy

New releases use channel-canonical SemVer tags while keeping the bundle's
marketing version numeric:

| Channel | Tag | GitHub Release | `CFBundleShortVersionString` |
| --- | --- | --- | --- |
| stable | `X.Y.Z` | normal release, Latest | `X.Y.Z` |
| beta | `X.Y.Z-beta.N` | Pre-release, not Latest | `X.Y.Z` |
| alpha (when published) | `X.Y.Z-alpha.N` | Pre-release, not Latest | `X.Y.Z` |

The tag has no `v` prefix. Existing plain-number beta and `*-stable` releases
remain untouched; the local release script refuses to rebuild them.
`scripts/release-version-policy.py` validates the tag, channel, GitHub
prerelease state, and numeric marketing version before packaging.

## Release flow

1. Push a canonical tag (`X.Y.Z` stable, `X.Y.Z-beta.N` beta) and run
   `scripts/release-local.sh <tag> --notes-file <notes>` on the release Mac
   (`runbook/release.md`).
2. The script:
   - For stable tags, runs the WindowServer UI gate in a local VM after the build, or dispatches it on GitHub with `--github-ui-gate` (beta and alpha skip it).
   - Runs agentd typecheck/tests on the tag source, builds the signed app,
     re-signs nested Mach-O files, and verifies the channel and Node JIT
     entitlement.
   - Builds the user-facing `.dmg`, notarizes it, and staples the DMG and the
     app.
   - Builds an additional **zip enclosure** (`Picky-<ver>-<label>-update.zip`)
     and signs it with `sign_update` using the keychain EdDSA key.
   - Waits for the UI gate on stable; nothing below runs unless it succeeded.
   - Creates the GitHub Release, uploads the `.dmg` and update `.zip`, and
     updates the GitHub `auto-update` appcast (same build/channel item replaced
     on rerun, new `<item>` prepended).
   - Publishes the same files and an R2 appcast to `https://dl.picky.day` via
     `scripts/publish-r2-release.sh`, then re-reads the public feed.
   - Records build metadata in the release notes and notifies Slack.
3. When users running stable launch the app, Picky reads `appcast.xml` every
   4 hours, finds the newest item tagged `stable`, and shows the Hub card.
   Nothing is downloaded until the user presses Update.
4. Beta users do the same and get the newest item tagged `beta`.

## Why a separate zip enclosure (and not the DMG)?

Sparkle technically supports DMG enclosures, but DMGs require a mount step that
inflates install time and increases the chance of a partially-installed update.
Sparkle's own [code-signing guide](https://sparkle-project.github.io/documentation/code-signing/)
recommends zip for delta-friendly, fast installs. The DMG remains the
first-install acquisition path for users who download from
[picky.day](https://picky.day).

## Local validation

Do not change `SUFeedURL` or update defaults on the user's installed app for a
smoke test. The release pipeline's installation gate uses
[`scripts/sparkle-install-smoke.py`](../scripts/sparkle-install-smoke.py): it
installs a signed candidate zip over a temporary copy of an older app using
Sparkle's updater, without replacing or restarting the user's running app.
Use its `--help` and the `install_gate` invocation in `scripts/release-local.sh`
for the required signature, length, version, build, and baseline inputs. It may
build the cached Sparkle CLI and download the baseline; it restores the
`SULastCheckTime` preference that Sparkle touches.

That gate checks installation, not the Dashboard's interaction flow. Reuse
`PickyTests/PickyDashboardUpdateStateTests.swift` for state coverage. A manual
check that raises the feed version after the card appears requires an isolated
test account and explicit permission for the test app's update/restart. In that
check, **Update** must download the newly published version. Do not present the
installation gate as proof of that UI behavior.

## Troubleshooting

- **`SUNoUpdateError` when running an alpha build**: expected — alpha builds do
  not start `SPUUpdater`. Repackage with `PICKY_RELEASE_CHANNEL=beta` (or
  `stable`) to test the updater path.
- **`SUSignatureError`**: the `SUPublicEDKey` in `Info.plist` doesn't match the
  private key that signed the appcast item. Compare the plist value with the
  public half of the keychain key. Neither command below prints a private key:

  ```bash
  /usr/libexec/PlistBuddy -c 'Print :SUPublicEDKey' Picky/Info.plist
  "${SPARKLE_BIN}/generate_keys" -p
  ```

  `sign_update -p <file>` does not check keys. It signs `<file>` with the
  keychain key and prints only the signature, so pointing it at a private-key
  file signs that file instead. To check a published item, run
  `sign_update --verify <update.zip> <sparkle:edSignature>`; it resolves the key
  the same way as signing (keychain by default).
- **Daemon crashes on relaunch**: Sparkle relaunch handling flows through
  `PickyUpdaterController.updaterWillRelaunchApplication(_:)`; `PickyApp`
  wires that callback to terminate Pickle child daemons and stop the bundled
  `picky-agentd` before Sparkle replaces the bundle. If the daemon crashes
  during an update, check `~/Library/Application Support/Picky/Logs/agentd.stderr.log`
  around the relaunch timestamp.
