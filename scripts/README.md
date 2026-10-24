# Picky Release / Package Scripts

## `run-dev-signed-app.sh` — stable permission-friendly dev relaunch

Builds a Debug `Picky.app` into a stable path, signs it with a real local Apple code-signing identity, quits any running Picky, then launches the packaged app:

```bash
./scripts/run-dev-signed-app.sh
```

This is the preferred way to relaunch Picky while debugging voice/screen permissions. Avoid launching the ad-hoc DerivedData app directly because macOS may treat each rebuild as a different app and ask for Microphone / Accessibility / Screen Recording permissions again.

The script auto-selects an `Apple Development` identity when available. If needed, pass one explicitly:

```bash
PICKY_CODE_SIGN_IDENTITY="Apple Development: Example (TEAMID)" \
PICKY_DEVELOPMENT_TEAM="TEAMID" \
./scripts/run-dev-signed-app.sh
```

Defaults:

- configuration: `Debug`
- output app: `build/dev-signed/export/Picky.app`
- runtime bundle ID: `com.jonghakseo.picky.dev`
- intermediate bundle ID: `com.jonghakseo.picky.dev.build`
- zip creation: disabled
- clean build: disabled, for faster repeated relaunches

Packaging gives the DerivedData app a separate `.build` identity. Only the exported app receives the final bundle and code-signing identifiers. This prevents notification clicks from also launching the incomplete intermediate app. The packager unregisters an existing intermediate bundle before rebuilding to retire registrations made by older scripts. The exported app's signing identity and TCC permissions stay unchanged.

Run the packaging identity regression with `python3 -m unittest scripts.tests.test_package_bundle_identity -v`. It packages a tiny fixture twice and checks the saved bundle IDs, actual signatures, and nested helper identity without launching Picky.

For trusted internal alpha sharing, see `docs/alpha-test-build.md`.

## `package-agentd-runtime.sh` — bundled daemon runtime

Builds `agentd` into a production runtime directory suitable for copying into `Picky.app/Contents/Resources/agentd`:

```bash
./scripts/package-agentd-runtime.sh
```

The runtime launches with `node dist/index.js`. It includes production `node_modules`, but excludes the launch-time need for `pnpm`, `tsx`, TypeScript, or the `agentd/src` tree. This script packages only the daemon JavaScript/runtime tree; the signed app packaging step separately bundles a pinned Node runtime unless `PICKY_SKIP_NODE_BUNDLE=1` is set. Pi 0.75+ requires Node.js 22.19.0 or newer when an external Node fallback is used.

Default output:

```text
build/package/agentd-runtime
```

## `package-signed-app.sh` — local signed package smoke

Builds `Picky.app`, embeds the bundled `agentd` runtime and pinned Node runtime, re-signs the final bundle, and verifies the result with:

```bash
codesign --verify --deep --strict
```

The full `xcodebuild` transcript is written to `<build dir>/xcodebuild.log`. The terminal shows each distinct warning once, and on failure the error lines (or the log tail). Set `PICKY_VERBOSE=1` to stream the full transcript as well.

This keeps the Xcode project defaults unchanged (`CODE_SIGNING_ALLOWED=NO` for fast normal build/test), so package signing does **not** slow down the regular Swift test workflow.

### Local ad-hoc package

```bash
./scripts/package-signed-app.sh
```

Defaults:

- scheme: `Picky`
- configuration: `Release`
- signing identity: `-` (`Sign to Run Locally` / ad-hoc)
- output app: `build/package/export/Picky.app`
- output zip: `build/package/Picky-<version>-alpha.<build>-<sha>-<timestamp>.zip`

### Developer ID package

```bash
PICKY_CODE_SIGN_IDENTITY="Developer ID Application: Example (TEAMID)" \
PICKY_DEVELOPMENT_TEAM="TEAMID" \
./scripts/package-signed-app.sh
```

### Useful environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PICKY_CONFIGURATION` | `Release` | Xcode configuration to build. |
| `PICKY_CODE_SIGN_IDENTITY` | `-` | Signing identity. Use Developer ID for distribution. |
| `PICKY_DEVELOPMENT_TEAM` | empty | Apple team id, required for Developer ID signing. Normal unsigned local build/test works without it. |
| `PICKY_SLACK_BOT_TOKEN` | empty | Slack Bot User OAuth Token for in-app feedback. Empty disables feedback. |
| `PICKY_SLACK_CHANNEL_ID` | empty | Slack destination channel for in-app feedback. Empty disables feedback. |
| `PICKY_PACKAGE_BUILD_DIR` | `build/package` | Package build output root. |
| `PICKY_MARKETING_VERSION` | Xcode `MARKETING_VERSION` | Override numeric `CFBundleShortVersionString` (`X.Y` or `X.Y.Z`). Channel suffixes are rejected. |
| `PICKY_ALLOW_LEGACY_MARKETING_VERSION` | `0` | Set to `1` only when CI explicitly reruns a historical non-numeric release tag. Never use for new packages. |
| `PICKY_BUILD_NUMBER` | git commit count | Override `CFBundleVersion`; never decrease it for later source revisions. The same commit may share a build number across explicit channels. |
| `PICKY_RELEASE_CHANNEL` | `alpha` | Build channel used in labels/zip names. |
| `PICKY_BUILD_LABEL` | `<channel>.<build>-<sha>-<timestamp>` | Human-readable build label. |
| `PICKY_ZIP_PATH` | versioned zip under `build/package` | Exact zip output path. |
| `PICKY_CREATE_ZIP` | `1` | Set `0` to skip zip creation. |
| `PICKY_PACKAGE_AGENTD` | `1` | Set `0` to skip embedding `Contents/Resources/agentd`. |
| `PICKY_SKIP_NODE_BUNDLE` | `0` | Set `1` to skip `Contents/Resources/agentd-runtime/bin/node`; Picky will require external Node via `PICKY_NODE_PATH` or PATH fallback. |
| `PICKY_AGENTD_RUNTIME_DIR` | `build/package/agentd-runtime` | Prebuilt/staging agentd runtime directory. |
| `PICKY_CLEAN` | `1` | Set `0` to reuse package DerivedData. |
| `PICKY_VERBOSE` | `0` | Set `1` to stream the full `xcodebuild` output in addition to `xcodebuild.log`. |

Each package writes `PickyBuildInfo.json` into app resources with version, build number, channel, git sha, timestamp, and build label. It also writes `PickyFeedbackSecrets.json` from `PICKY_SLACK_BOT_TOKEN` and `PICKY_SLACK_CHANNEL_ID`; leaving either value empty disables in-app feedback. The final app is re-signed after writing this metadata.

### Runtime resolution

At app launch Picky resolves the daemon entrypoint in this order:

1. `PICKY_AGENTD_ROOT` if set. Source overrides with `src/index.ts` run via `pnpm exec tsx`; compiled overrides with `dist/index.js` run via Node.
2. Bundled `Picky.app/Contents/Resources/agentd/dist/index.js`, run via Node.
3. Friendly startup failure. There is no implicit source-tree fallback.

When Node is needed, the launcher resolves it in this order:

1. `PICKY_NODE_PATH` if it points to an executable.
2. Bundled `Picky.app/Contents/Resources/agentd-runtime/bin/node`.
3. `/usr/bin/env node` from the inherited PATH, used for development and `PICKY_SKIP_NODE_BUNDLE=1` packages.

The bundled agentd validates `process.versions.node` at startup and exits with a clear unsupported-runtime token when the selected Node is older than Node.js 22.19.0, the minimum required by Pi 0.75+.

### Runtime smoke

After packaging, run the signed app against the bundled daemon in mock mode:

```bash
env PICKY_AGENTD_RUNTIME=mock build/package/export/Picky.app/Contents/MacOS/Picky
```

Expected daemon log (the Host holds 17631; the primary binds a random port):

```text
picky-host listening on 127.0.0.1:17631
picky-agentd listening on 127.0.0.1:<random port>
```

## `dmg/` — styled installer DMG

Produces the Picky-branded distributable DMG with a custom background, hidden
sidebar/toolbar, and `Picky.app -> Applications` icon layout.

- `generate-background.swift` — re-renders `background.png`,
  `background@2x.png`, and the multi-rep `background.tiff` from scratch using
  CoreGraphics. Run only when the design changes; the resulting images are
  committed.
- `create-styled-dmg.sh` — bundles an existing `Picky.app` into a compressed,
  styled DMG. Used by `release-local.sh`. Does not sign/notarize; the
  caller handles that on the resulting `.dmg`.

Regenerate the background:

```bash
swift scripts/dmg/generate-background.swift
```

Build a styled DMG locally:

```bash
./scripts/dmg/create-styled-dmg.sh \
  --app build/package/export/Picky.app \
  --output build/package/Picky-test.dmg \
  --volname Picky
```

## `prune-build-artifacts.sh` — reclaim abandoned DerivedData

Agent builds reuse `~/Library/Caches/Picky/AgentDD`, outside macOS temporary-file
cleanup. Only runs that cannot use that shared path create a throwaway
`-derivedDataPath` under `/private/tmp` (see AGENTS.md). Runs that skip teardown leave behind
roughly 1 GB of disk plus a permanent LaunchServices bundle record, and enough
of those records push `launchservicesd` into sustained high CPU. This script
unregisters the built bundle and then removes the directory:

```bash
./scripts/prune-build-artifacts.sh              # dry run
./scripts/prune-build-artifacts.sh --apply
```

The scan stays under `/private/tmp` by default. The persistent shared cache is
outside that root, and the legacy `PickyAgentDD` name is always excluded even
with `--root`. Retire the legacy directory manually only after checking its
ownership and unregistering its bundles. Do not move its absolute-path module
caches into the new location; build fresh instead.

Directories whose top-level mtime is within `--keep-hours` (default 24) are left
alone. Descendant writes do not necessarily update that timestamp, so `--apply`
refuses to run while any `xcodebuild` is active or its status cannot be checked.
Do not start a build during pruning. During `--apply`, an
`lsregister` command failure is treated as advisory because Spotlight can return
an error after the record is already gone. The script checks the LaunchServices
dump before deletion and retains any directory whose path is still registered.

## `release-version-policy.py` — canonical release tag validation

Validates the release tag, channel, GitHub Pre-release state, and bundle
marketing version before CI packages an app:

```bash
python3 scripts/release-version-policy.py resolve \
  --tag 0.8.5-beta.1 \
  --release-channel beta \
  --prerelease true
```

New stable tags use `X.Y.Z`; new beta tags use `X.Y.Z-beta.N`. Both produce a
numeric `CFBundleShortVersionString=X.Y.Z`. Existing plain-number beta and
`*-stable` tags can be rerun only with the explicit `--allow-legacy` escape
hatch. `release-local.sh` refuses legacy tags, so the escape hatch cannot create
a new legacy release.

Run release helper tests with:

```bash
python3 -m unittest discover -s scripts/tests -p 'test_*.py'
```

## `prune-r2-betas.sh`

Keeps only the newest `PICKY_R2_KEEP_BETAS` (default 3) beta releases on R2. `publish-r2-release.sh` runs it after every publish; run it by hand with the R2 environment and `--dry-run` to preview. It rewrites the R2 appcast before deleting files, and `prune-r2-betas.py drop` refuses to remove the newest item of any channel.

## `minify-agentd-dist.mjs`

Called by `package-agentd-runtime.sh` to minify the bundled agentd `dist` (esbuild, per file, `keepNames`). Set `PICKY_SKIP_AGENTD_MINIFY=1` to package readable code.

## `dl-stats.sh`

`scripts/dl-stats.sh [HOURS]` prints approximate active installs per app version (distinct IPs whose Sparkle update check hit `dl.picky.day/appcast.xml`) and per-release dmg/zip downloads from Cloudflare analytics. It needs `~/.config/picky/cf-analytics.env` (read-only zone Analytics token). The app sends nothing extra; this reads the CDN's aggregated request logs.

## `release.sh`

Currently delegates to `package-signed-app.sh` for local packaging smoke tests.

The notarized DMG, Sparkle update zip/appcast, GitHub Release and R2 upload, and Slack notification pipeline lives in `release-local.sh` (see `runbook/release.md`). Keep `release.sh` as a small local packaging delegate.
