# Xcode 26.3 miscompiled implicit isolated deinit (resolved by moving to Xcode 27.1)

Status: resolved on 2026-10-26. The build toolchain is **Xcode 27.1 (27A9275,
Swift 6.4)**. Releases, the pre-push hook, and the GitHub UI gate pin it through
`scripts/lib/pinned-toolchain.sh`. Xcode 26.x (Swift 6.2 and 6.3) is still
refused: the two failures below were traced to Swift 6.2's implicit isolated
deinit and were never fixed on that line. Xcode 16.x is refused too, because the
sources now use explicit `isolated deinit` and unguarded `nonisolated deinit`.

The rest of this file is the 26.3 investigation, kept so the same hypotheses are
not retried. See "Resolution on Xcode 27.1" at the end for what changed.

## Why this happens

Swift 6.2 makes `deinit` of a global-actor-isolated class implicitly isolated.
The project compiles with `SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor`, so
*every* class without explicit isolation is `@MainActor` and gets a synthesized
isolated deinit. With `MACOSX_DEPLOYMENT_TARGET = 14.2` that deinit hops through
`swift_task_deinitOnExecutorMainActorBackDeploy`, emitted into our own binary.

Upstream: swiftlang/swift#87316, swiftlang/swift#88036.

## Failure 1 — Release compiler crash (fixed)

`swift-frontend` crashes while optimizing the synthesized deinit:

```
While running pass SILFunctionTransform "EarlyPerfInliner"
  on SILFunction "@$s5Picky0A26TerminalOverlayRecordStoreCfD"
  for 'deinit' (at Picky/Sessions/PickyTerminalOverlay.swift:121:13)
```

Minimal reproduction (14 lines, crashes with `-O -default-isolation MainActor`):

```swift
@MainActor
final class RecordStore<Record> {
    private struct ActiveRecord {
        let recordID: ObjectIdentifier
        let record: Record
    }
    private var active: [ActiveRecord] = []
    private var pending: [ObjectIdentifier: Record] = [:]
}
```

Trigger is the combination of **generic + `@MainActor` + `-O`**. Narrowing runs:

| Variant | Result |
| --- | --- |
| generic + `@MainActor` + `-O` | crash |
| non-generic | ok |
| no `@MainActor` | ok |
| `-Onone` (Debug) | ok |
| explicit `nonisolated deinit {}` | ok |

`PickyTerminalOverlayRecordStore` is the only generic class in the project, so
an explicit `nonisolated deinit {}` there is sufficient. Its generic parameter
is a real test seam (production uses `TerminalRecord`, tests use `RecordToken`),
so de-genericizing was not an option.

## Failure 2 — Debug runtime heap corruption (partly fixed)

The back-deployed deinit hop double-frees during task-local teardown:

```
___BUG_IN_CLIENT_OF_LIBMALLOC_POINTER_BEING_FREED_WAS_NOT_ALLOCATED
  swift::TaskLocal::StopLookupScope::~StopLookupScope()
  swift_task_deinitOnExecutorImpl
  swift_task_deinitOnExecutorMainActorBackDeploy
  PickySessionDockLayoutController.__deallocating_deinit
```

Adding `nonisolated deinit {}` to the `@MainActor` classes that XCTest suites
release inline removed these aborts. Applied to
`PickySessionDockLayoutController`, `PickySessionSlashCommandController`, and
`PickySessionComposerDraftController`.

### The guards are gone

`nonisolated deinit` is Swift 6.2 syntax, so while Xcode 16.3 was the toolchain
every occurrence sat inside `#if compiler(>=6.2)`. The move to 27.1 removed the
guards and kept the annotations: the opt-out still avoids the back-deployed hop.

## Former blocker: `PickyGitRepositoryStatus` refresh path

`PickyGitRepositoryStatusTests.refreshCacheReusesFreshValueUntilTTLExpires()`
kills the XCTest host on 26.3 and passes on 16.3. It is flaky: a full run needed
10–12 host restarts before completing.

```
swift_retain                                     <- SIGBUS, KERN_PROTECTION_FAILURE
ManualGitStatusLoader.load(cwd:)                 <- retaining the captured loader
closure #1 in closure #1 in PickyGitRepositoryStatusRefreshCache.refreshOnce
thunk for @escaping @isolated(any) @callee_guaranteed @async () -> (@out A)
completeTaskWithClosure
```

`swift_retain` writes a refcount into a read-only page, so the captured context
pointer is garbage rather than a freed heap object.

This is **not** test-only. A Debug app built with 26.3 died ~3.8s after launch
in the same path. `PickyGitRepositoryStatus.prefetchIfNeeded` runs for every
Pickle card, so 26.3 Debug builds are unusable until this is fixed.

### Hypotheses already falsified

Recording these so they are not retried:

1. **Binding `self.loader` to a local before the `Task`.** No effect.
2. **`nonisolated deinit {}` on `PickyGitRepositoryStatusRefreshCache` and the
   test's `ManualGitStatusLoader`.** No effect. This crash is not a deinit
   crash, unlike Failure 2.
3. **Hoisting the `Task` out of the `withCheckedContinuation` body** (splitting
   waiter registration from waiting). No effect; reverted.
4. **Raising `MACOSX_DEPLOYMENT_TARGET` to 15.0.** Verified applied
   (`-target arm64-apple-macos15.0`) and the crash persisted, so the
   back-deploy shim is not the cause of the compiler crash. macOS 14.2 support
   does not need to be dropped.
5. **Disabling the language feature.** `-disable-experimental-feature
   IsolatedDeinit` and `-disable-upcoming-feature IsolatedDeinit` are both
   ignored; isolated deinit is standard in 6.2.
6. **A standalone reproduction** of the cache plus a manual continuation-based
   loader, compiled with the project's exact frontend flags, survives 20,000
   rounds. The crash appears to need the XCTest host context.

`-Xllvm -sil-inline-caller-benefit-reduction-factor=0` does avoid Failure 1, but
it retunes the inliner globally and was rejected.

## Resolution on Xcode 27.1

Measured on 2026-10-26 with Xcode 27.1 (27A9275), macOS 27, deployment target 14.2:

- `PickyGitRepositoryStatusTests` and `PickyGitRepositoryStatusHostTests` (17
  tests) ran 300 times in a row (`-test-iterations 300`) without a single
  `Restarting after unexpected exit`. On 26.3 a full suite needed 10 to 12 host
  restarts. The refresh cache was not redesigned: the crash came from the 6.2
  compiler, and 6.4 runs the same code cleanly.
- The full `PickyTests` suite passes on 27.1 (3,786 Swift Testing tests in 345
  suites plus the XCTest suites) with no host restart and no Main Thread Checker
  report, and a Release build compiles without the `EarlyPerfInliner` crash.

Swift 6.4 needed source changes of its own:

- AppKit now declares `NSView`/`NSWindow` deinit main-actor isolated, so the
  three subclasses with a custom deinit (`PickyHUDPanel` and two click hosts in
  `PickyHUDDockClickHosts.swift`) mark it `isolated deinit`. Without it the
  build fails with "nonisolated deinitializer has different actor isolation".
- `await iterator.next()` on a main-actor stored iterator is an error
  (`#ActorIsolatedMutatingAsync`). The fake websockets in the tests read their
  frames through `FakeWebSocketInbox`, which keeps the iterator off the actor.
- `withPickyTestTimeout` lost the caller's isolation: a body written on the main
  actor ran on a cooperative thread, and AppKit layout in
  `PickyHUDDockInputSynchronizationTests` hung the whole suite. The helper now
  takes `isolation: isolated (any Actor)? = #isolation` and runs the body on it.
- SwiftUI on the macOS 27 SDK no longer backs `.textSelection(.enabled)` with an
  `NSTextField`, and it keeps the views of rows a filter removed (hidden). The Hub
  tests read selectable text through `pickySelectableTexts(in:)`, which copies it
  the way the user would (select all, then the Services pasteboard protocol, on
  a private pasteboard) and skips hidden views.
- Xcode 27 installs without the Metal toolchain. Run
  `xcodebuild -downloadComponent MetalToolchain` once per machine; the UI gate
  does it on its fresh VM.

After switching toolchains, clean the shared `~/Library/Caches/Picky/AgentDD`
with the new Xcode before building into it. Products from another Xcode fail
to link.
