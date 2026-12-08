# Swift Concurrency Guidelines

This is the canonical guidance for using Swift Concurrency in Picky's Swift/SwiftUI code. The goal is simple, predictable concurrency: start on the main actor, measure before optimizing, and move only proven-heavy work off the main actor.

One-liner: **Start UI on MainActor and keep it simple; only split off the bottlenecks that Instruments actually proves.**

## When to use

- Adding or refactoring async code in `Picky/` (HUD, session view models, context capture, voice).
- Deciding whether to introduce an `actor`, a `Task`, `Task.detached`, or a custom executor.
- Migrating existing GCD code to Swift Concurrency.

## Core principles

1. **Start UI/ViewModels on `@MainActor`.** SwiftUI/AppKit views, observable state, and state mutations begin on the main actor. Don't reach for background concurrency by default.

2. **Don't guess at lag — confirm with Instruments.** If something feels slow (HUD rendering, session list, log/message rendering, context capture), profile first. See `docs/perf-profiling.md`.

3. **Only split off proven bottlenecks.** Move just the genuinely heavy pure work off the main actor (JSON parsing, diffing, log processing, file IO, image processing) using the repository's current structured-concurrency/background-helper patterns. Leave everything else where it is, and re-check toolchain-specific attributes such as `@concurrent` before introducing them.

4. **Keep actors few.** Introduce an `actor` only where there is a clear domain boundary with shared mutable state (session store, daemon client, artifact store). Don't actor-ify everything.

5. **Don't create Tasks en masse.** Avoid `Task {}` per row/message/view. Prefer batching, debounce, a single worker, and structured concurrency.

6. **`Task.detached` is not the default background tool.** Use it only when you have a concrete reason to break out of the current actor context. It is not a general-purpose "run in background" helper.

7. **Never block async with a semaphore.** Blocking async flow with a semaphore risks deadlock, priority inversion, and MainActor stalls. Keep async flows async all the way through.

8. **Turn on strict concurrency checking in Swift 5 first.** Clean up incrementally on warnings before any large Swift 6 migration.

9. **Custom executors are a last resort.** Almost never needed in app/UI code. Only consider one for a special bottleneck that Instruments has proven.

10. **Don't rewrite GCD wholesale for "performance".** Migrate incrementally around real problem spots, not in one sweeping rewrite.

## Clearing concurrency warnings without moving work (2026-12)

A clean Debug build of the app target printed 453 warnings; after the 2026-12 cleanup it prints 2. The cleanup had one rule: no code may change the thread it runs on. What it taught:

- **A sync call to a main-actor function is not always inline.** In synchronous nonisolated code it is a plain call on the caller's thread. Inside an `async` body the compiler inserts a hop to the main actor around it, even without `await`. Adding `nonisolated` to such a callee moves the work off the main thread. To keep it where it runs, write the `await` at the call site.
- **`IsolatedDefaultValues` is on.** A closure in a stored-property initializer or a default argument is main-actor isolated only if it says so. Write `{ @MainActor in ... }` (or `Task { @MainActor in }`) when the closure must start on the main actor. It also makes the memberwise initializer of a main-actor type main-actor isolated when a stored property's default calls main-actor code (a `@State` wrapper, or a main-actor initializer such as `PickySelectedTextTruncator()` in `ClipboardSelectedTextProvider`), so nonisolated test code that calls it gets a hop and a missing-`await` warning in async code (`PickyAdvancedContextTests.swift:297`) and an actor-isolated-call warning in sync code (`PickyHubRenderGalleryTests.swift:591`).
- **`@preconcurrency Animatable` is not a no-op**, whatever the compiler says. Deleting it makes the conformance main-actor isolated. Use `nonisolated Animatable`.
- **Tests do not see threads.** Check a change like this by emitting whole-module SIL before and after (`swiftc -emit-sil -wmo` with the target's flags) and comparing, per function, the `// Isolation:` line and the number of `hop_to_executor` instructions.

Twenty-one warnings could not be fixed without changing behavior. Nineteen are silenced where they occur, with a comment at each place; two still print:

- 15 `NSSpeechSynthesizer` deprecations, silenced with `@diagnose(DeprecatedDeclaration, as: ignored)` on the declarations that use it. Moving to `AVSpeechSynthesizer` was tried and reverted on 2026-05-17 (`906269fa`): it read Korean with an English voice.
- 3 `onChange(of:perform:)` in `QuickInputPanelView.swift`, silenced the same way on the private helper `scrollToAnchorOnChange(_:proxy:)`, which holds only those three calls. The new form reads the new view state, so the scroll would go to the new anchor instead of the previous one. A behavior change to decide on, not a cleanup.
- 1 "will never be executed" in `PickyReviewContextExpansion.swift`, a false positive of the per-file Debug compile (the path runs and is tested; a Release build does not report it). It has no diagnostic group, so the flag is read through a local function, which the compiler does not fold.
- 2 `appendAudioBuffer` calls in `PickyConversationListener.swift` still print. They are real: the transcription sessions are main-actor types touched from audio threads. `@diagnose` cannot ignore this warning (it is an error in Swift 6 mode), and `@preconcurrency` on the protocol does not silence it either. It goes away when the sessions are made safe to feed from an audio thread.

`@diagnose` silences every warning of that group inside the declaration it is on, so keep it on the smallest declaration that holds the deprecated use, and say why next to it.

Work whose comments say "off the main actor" but which runs on it today (found by the SIL comparison, left as is): the generated-report pruner at launch (`PickyApp.swift`), `lsof`/`ps` in `PickyPortOwnerLookup`, the attachment copy in `PickyFeedbackOutboxStore.enqueue`, the annotation scene comparison, the attachment thumbnail decode, and `PickyFeedbackSender` reading attachment files. Each is a main-thread stall to fix on its own, with its own check.
