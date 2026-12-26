# Building and testing Picky

Loaded on demand from `AGENTS.md`. These are traps learned the hard way; the commands themselves live in `scripts/` and `agentd/package.json`.


Choose commands for the affected surface; this is a reference, not a checklist. Install dependencies only when missing or changed. Apply the Xcode toolchain and shared DerivedData settings below to every agent-driven Xcode command.

```bash
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" build
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" test
cd agentd && pnpm install
cd agentd && pnpm run test:ci
cd agentd && pnpm run build
./scripts/package-signed-app.sh
```

A push does not run every test. The pre-push hook always runs the guards, typecheck, lint, SwiftLint and the script tests, and then only the tests the outgoing commits affect (`scripts/select-push-tests.py`; its header lists the rules). It prints what it chose and what it left to GitHub, and it says so when no test could be chosen (a lock file, test settings, the Xcode project): that is not a pass of the tests. The two render galleries never run on a push. A test the rules cannot connect to a change (one that depends on it only through other code) is caught by the full checks on main, not by the push, so a red main after a merge is fixed forward. To run everything locally, run `./scripts/pre-push-checks.sh` by hand or push with `PICKY_PRE_PUSH_FULL=1 git push`.

Local pre-push runs `check:web-taps`, `check:web-keyboard` and `check:web-flows` together on one demo build for web, gateway, remote or shared input changes, and when no range is known. Install `/Applications/Google Chrome.app` or set `PICKY_CHROME_PATH` to the executable; a missing browser fails the check. Rerun one with e.g. `pnpm --dir agentd run check:web-flows` (builds its own demo). The check tab reports a Korean Mac (language, platform, time zone) on every machine, because the checks press ⌘K and read Korean labels.

`.github/workflows/full-checks.yml` runs every check on each push to main and on demand (`workflow_dispatch`), on GitHub-hosted runners without secrets. It calls the modes of `scripts/pre-push-checks.sh`: `--guards`, `--agentd-checks` and `--web-checks` on Ubuntu, `--macos-checks` and `--swift-tests` on `xcode-27`. A new guard goes into that script, not into the workflow; an agentd test that runs only on macOS goes into the file list of `--macos-checks`. GitHub sometimes assigns no runner to the macOS job, which is then cancelled after 15 minutes without a step having run; `.github/workflows/full-checks-rerun.yml` starts such a job again, at most twice per run. It never retries a job that ran and failed.

SwiftTerm 1.19.0 and later run a SwiftPM build-tool plugin, `SwiftTermBuildInfoPlugin`, that generates one Swift file holding SwiftTerm's git version. We trust it: every scripted `xcodebuild` that builds `Picky.xcodeproj` passes `-skipPackagePluginValidation` (without it the build stops at `Validate plug-in`; `scripts/tests/test_xcodebuild_plugin_trust.py` checks scripts and docs), and in the Xcode app you trust the plugin once when Xcode asks.

Use targeted tests while iterating, for example:

```bash
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation -destination "platform=macOS,arch=$(uname -m)" test -only-testing:PickyTests/PickyCompanionManagerTests
```

For a targeted `xcodebuild test` run, treat exit 0 or `** TEST SUCCEEDED **` as validation only when the output or `.xcresult` confirms that the intended test or tests executed. If a method-level selector is uncertain or selects no tests, enumerate the containing suite and copy the exact returned identifier, including `()` when present, or rerun the containing suite. When chaining `test` and `build` in one shell, capture the `xcodebuild test` exit status immediately and propagate it as the final status; a later successful build must not mask `** TEST FAILED **`.

If `xcodebuild test` fails with `IDELaunchErrorDomain` Code 20 (`Could not launch “PickyTests”`), the selected tests did not execute. Report that failure as-is; do not retry with changed signing settings, and never present supplementary checks as a test pass. Verified fallbacks, each labeled explicitly as partial validation only: (a) `xcodebuild ... build` with the same `-derivedDataPath` proves compilation only; (b) `build-for-testing` plus a temporary `@testable import Picky` Swift harness linked against the built `Picky.debug.dylib`, with rpaths for the app executable directory and `Picky.app/Contents/Frameworks`, validates pure policy/model contracts only.

When piping `xcodebuild` through `tee`, preserve the primary command status before running log extraction. `set -o pipefail` alone is insufficient when a later `rg` or `tail` becomes the shell's final command. Use this shape so a failed build/test remains a failed tool call while bounded evidence is still printed:

```bash
set -o pipefail
set +e
xcodebuild ... 2>&1 | tee "$LOG"
xcode_status=${PIPESTATUS[0]}
set -e
rg -n "TEST SUCCEEDED|TEST FAILED|intended-test-name" "$LOG" || true
exit "$xcode_status"
```

WindowServer-dependent tests are disabled during ordinary local Xcode and pre-push runs. They run exactly once per fresh test host only inside an isolated VM: by default a disposable local Tart VM through `scripts/vm-ui-gate/run.sh` (one-time setup: `scripts/vm-ui-gate/provision-golden.sh`), or the GitHub-hosted `.github/workflows/isolated-ui-tests.yml` when the user asks for GitHub/GHA. Do not set the `TEST_RUNNER_` opt-in or invoke UI-effect/performance modes on the developer desktop. See `docs/test-desktop-isolation.md`.

Offscreen Swift tests still need an awake display. While every display sleeps, scroll positions and animations do not advance, and four scroll tests of `PickyConversationCardViewTests` fail (2026-12-04); a locked screen with the display on is fine. `scripts/pre-push-checks.sh` wakes sleeping displays for its Swift step. When you run `xcodebuild test` yourself and the user may be away, check first (`system_profiler SPDisplaysDataType | grep "Display Asleep"`) and prefix the run with `caffeinate -d -u` if a display is asleep.

The Swift test host does not inherit the shell's PATH. `PickyAgentDaemonLauncherTests` and the gateway integration test find `node` only on the host's default PATH plus `~/Library/pnpm`, `/opt/homebrew/bin`, and `/usr/local/bin`, so a Mac whose only Node is the one bundled in Picky.app (which a Pickle's shell has on its PATH) fails about twenty launcher tests with "node not found in PATH". Install the pinned Node in one of those places, for example `pnpm env use --global <engines.node>`.

Build with **Xcode 27.1** (`/Applications/Xcode.app`, build 27A9275, Swift 6.4). Releases and the GitHub UI gate require that exact build; local scripts accept Swift 6.4 or newer. `scripts/lib/pinned-toolchain.sh` holds the pin. Xcode 26.x miscompiles the implicit isolated `deinit` that `SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor` produces (Release crashes `swift-frontend`, Debug builds die with `SIGBUS`), and Xcode 16.x cannot parse the explicit `isolated deinit`/`nonisolated deinit` the sources use. If `xcode-select -p` points elsewhere, prefix commands with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` rather than changing the global setting. Xcode 27 needs its Metal toolchain once (`xcodebuild -downloadComponent MetalToolchain`). History is in `docs/known-issues/xcode-26-3-isolated-deinit.md`. Use a toolchain-specific `-derivedDataPath` when comparing Xcode versions; reusing one across versions fails to link, so clean the shared path with the new Xcode after a toolchain change.

Agent-driven `xcodebuild` runs use `-derivedDataPath "$HOME/Library/Caches/Picky/AgentDD"` and **reuse that one path across runs**. Staying out of Xcode's default DerivedData avoids build-DB lock collisions with a developer's GUI builds, and reusing a single path keeps rebuilds incremental. A fresh `mktemp` directory per run costs a full cold build instead (roughly 10 minutes and 2 GB every time), which is why per-run isolation is not the default.

The shared cache must stay outside `/tmp` (including its `/private/tmp` alias). macOS `tmp_cleaner(8)` runs daily; this machine's `/usr/libexec/tmp_cleaner` deletes individual files whose access, modification, and change times are all older than three days. This can leave build records referring to missing `.pcm` files. On 2026-10-16, shared-cache builds failed with missing Foundation modules and recovered only after DerivedData regeneration; the exact deleting process was not captured. Keep `PICKY_DERIVED_DATA_PATH` overrides consistent across build and render scripts. Do not copy or move old DerivedData into the new path: module caches contain absolute paths. Build fresh there. The legacy `/private/tmp/PickyAgentDD` is not used by default and must only be unregistered and removed manually after checking that no build owns it.

Switch to a unique path (`mktemp -d /private/tmp/Picky<purpose>DD.XXXXXX`) only when the shared agent path is actually unavailable. Inspect active `xcodebuild` commands and their DerivedData paths first; a positive `pgrep -x xcodebuild` result alone does not establish contention on `~/Library/Caches/Picky/AgentDD`. If that shared path is busy, prefer a bounded wait when practical; use a unique path when waiting would block the requested work or after a confirmed build-DB lock collision. Never run concurrent jobs against the same DerivedData path. `scripts/pre-push-checks.sh` enforces this for its own Swift build and tests: they run one at a time per DerivedData path across all worktrees, and a waiting push prints the holder's worktree, PID and start time, and the command that stops a stuck one. The lock frees itself when the holder dies. Other scripts and a bare `xcodebuild` do not take it yet; put `scripts/derived-data-lock.py --derived-data "$HOME/Library/Caches/Picky/AgentDD" --` in front of a direct `xcodebuild` to line up with the pushes. Keep the `Picky` prefix and `/private/tmp` root so `scripts/prune-build-artifacts.sh` can recover the path later.

A *unique* path is owned by the run that created it and must be torn down when that run finishes; `~/Library/Caches/Picky/AgentDD` is meant to persist and must be left in place. Recursively unregister a directory **before** deleting it. Picky.app embeds Sparkle's Updater.app, which LaunchServices registers separately, and `lsregister -u -R` can only walk a directory that still exists. After deletion, each leftover record must be found in `lsregister -dump` and removed one at a time with `lsregister -f -u <recorded path>`; `scripts/prune-build-artifacts.sh` does not do that cleanup:

```bash
DD="$(mktemp -d /private/tmp/PickyVerifyDD.XXXXXX)"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
  -u -R "$DD"
rm -rf "$DD"
```

Skipping this is not cosmetic. Each abandoned DerivedData directory keeps roughly 1 GB on disk and leaves a permanent LaunchServices bundle record; accumulated records drive `launchservicesd` into sustained high CPU and starve the Picky main thread, which surfaces as HUD lag with no matching hot path in the app itself. Reusing the shared path also helps here: it keeps a single bundle record that gets overwritten rather than one record per run. Use `./scripts/prune-build-artifacts.sh` to reclaim directories that earlier runs abandoned; it scans `/private/tmp` for abandoned temporary paths, never the persistent shared cache, and excludes the legacy `PickyAgentDD` name. Its `--keep-hours` (default 24) filter checks the top-level directory mtime, not recent writes to descendants, so it is not a build lock. Do not apply pruning while any `xcodebuild` is running; the script refuses that case.

When an agentd vitest run fails, inspect the failure and its connection to the changed behavior before editing code. If it appears intermittent, rerun the failing file once in isolation. Escalate to `--no-file-parallelism` only to investigate suspected cross-file interference; compare the same failing case against the pre-change baseline in a temporary worktree only when attribution remains unresolved. A failure reproduced on the baseline is evidence of a pre-existing issue, not proof that the change caused it. Do not automatically repeat full suites or baseline runs three times. Report unresolved flakiness without calling it a pass, do not fix unrelated failures, and remove any temporary worktree afterwards.

Daemon protocol changes (event ordering, bootstrap sequences) can be smoke-tested without touching the running Picky.app: launch a throwaway agentd on a non-default port with `PICKY_AGENTD_PORT=<port> PICKY_AGENTD_RUNTIME=mock PICKY_APP_SUPPORT_DIR=<tmp-dir>`, connect a scripted WebSocket client (register capabilities, assert frame order), then tear it down. A primary started without a Host cannot create Pickles any more (it waits for the Host's `pickleCreation` link and fails after the bound), so a creation smoke test needs the Host (`agentd/src/host/__tests__/real-host.ts` starts one). Never attach to or restart the user's live daemon for this.

Runtime smoke for packaged app:

```bash
PICKY_AGENTD_RUNTIME=mock PICKY_AGENTD_ROOT="$PWD/agentd" build/package/export/Picky.app/Contents/MacOS/Picky
```

Expected: `picky-host listening on 127.0.0.1:17631`, then the primary's `picky-agentd listening on 127.0.0.1:<random port>`; quitting the app closes the Host, its daemons, and the port. That holds because `PICKY_AGENTD_ROOT` makes this a development run, where the Host is the app's child. A release build in background mode (the default, `docs/host-background-mode.md`) leaves the Host, its daemons, and the port up after the app quits; **Quit and Stop Background Work** stops them.

