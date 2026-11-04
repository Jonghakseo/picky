# Refactoring Principles

_Last updated: 2026-08-30_

Use this document before structural refactors in Picky. It complements `ARCHITECTURE.md`, `docs/swift-concurrency.md`, and `docs/perf-profiling.md`.

## One-line rule

> Preserve invariants first, then extract pure policies; never split a facade just to reduce line count.

## 1. Scope and safety gates

Before changing structure, write down:

- the invariant or ownership boundary being improved;
- the characterization tests that currently prove behavior;
- the validation command that must pass after the change;
- the user-visible failure mode the change is meant to reduce.

If none of these can be stated, do not refactor yet.

## 2. Core mental models

### 2.1 Reducers decide; managers execute effects

State transitions should live in pure reducers/policies. Managers and view models may orchestrate effects, but they should not hide business rules inside network, file, UI, or audio side-effect code.

Good pattern in this repo:

- `Picky/Interaction/PickyInteractionReducer.swift`

Target direction:

```text
Event/Input -> pure reducer/policy -> state + explicit effects -> effect runner/adapter
```

### 2.2 Adapters translate; domain owns invariants

Adapters exist to translate external APIs into Picky's internal model:

- WebSocket server/client
- Pi SDK runtime
- AppKit/SwiftUI views
- filesystem/keychain stores

Adapters should not become owners of durable rules such as:

- session status transitions;
- queue ordering and queue item identity;
- duplicate quick-reply/TTS suppression;
- archive/unread notification policy;
- dock projection and grouping rules;
- protocol compatibility assumptions.

Those belong in domain/application policies with tests.

### 2.3 Split by invariant, not by line count

Large files are a signal, not a root cause. A split is useful only when it creates a clearer owner for a coherent invariant.

Bad split:

```text
PickyHUDViewPart1.swift
PickyHUDViewPart2.swift
PickyHUDViewHelpers.swift
```

Better split:

```text
PickyHUDKeyboardShortcutPolicy.swift
PickyHUDOpenClosePolicy.swift
PickyHUDResizeInteractionPolicy.swift
```

### 2.4 One mutable state owner per cluster

Every state cluster should have one owner. Other code should ask that owner to mutate state rather than duplicating mutation rules.

Important clusters:

- session projection;
- dock layout and grouping;
- composer drafts and attachment paths;
- inline/shell terminal attachment state;
- voice input lifecycle;
- pointer overlay presentation;
- settings preferences;
- secrets.

If two objects can both mutate the same cluster, introduce an owner or a pure policy.

### 2.5 Every async user action must fail visibly or observably

Avoid silently dropping failures from user-visible actions.

High-risk pattern:

```swift
Task { try? await viewModel.abort(sessionID: sessionID) }
```

Preferred outcomes:

- surface a UI error;
- write a structured log;
- update test-observable error state;
- provide a retry path;
- explicitly document that the failure is safe to ignore.

`try? await Task.sleep(...)` for cancellation-friendly timing can be acceptable, but side-effecting commands should not disappear silently.

### 2.6 Protocol changes are product changes

Any app-daemon protocol change must update the whole contract set:

- Swift model in `Picky/Protocol/PickyAgentProtocol.swift`;
- TypeScript schema in `agentd/src/protocol.ts`;
- fixtures under `contracts/protocol`;
- Swift tests in `PickyTests/ProtocolContractTests.swift`;
- TypeScript tests in `agentd/src/protocol.test.ts`.

Do not rely on one side's tests alone.

### 2.7 HUD optimization requires measurement

SwiftUI/AppKit hybrid UI can regress through identity, body fan-out, and layout reentry even when the code looks cleaner.

Before and after HUD refactors that affect rendering or view identity:

1. read `docs/perf-profiling.md`;
2. use existing `PickyPerf` signposts or add focused temporary signposts;
3. compare signpost count/duration;
4. avoid broad structural changes unless the profile supports them.

### 2.8 Swift concurrency stays MainActor-first

Follow `docs/swift-concurrency.md`.

- UI/view models start on `@MainActor`.
- Move only proven-heavy pure work off the main actor.
- Avoid unbounded `Task {}` creation in rows/views.
- `Task.detached` is an escape hatch, not a default.
- Do not block async code with semaphores.

### 2.9 Picky captures neutral context; Pi interprets intent

Picky should not duplicate Pi's skill/tool/workflow policy.

Allowed in Picky:

- neutral context capture;
- session UI and long-running Pickle UX;
- local app/daemon protocol;
- visible extension UI bridge;
- user settings and local runtime orchestration.

Not allowed in Picky:

- hard-coded URL/app-name task routing;
- reimplementing Pi skills/MCP policy;
- hidden SaaS/backend assumptions;
- changing prompt semantics to force a workflow unless the user explicitly asked.

## 3. Static-rule mapping

These mental models should gradually become static checks.

| Mental model | Static guard |
|---|---|
| Split by invariant, not line count | file-size ratchet in `scripts/check-architecture-rules.js` (an error: pinned files and Swift type groups may only shrink, new files stop at 1500 lines) + SwiftLint length thresholds (3.1) + reviewer checklist |
| Reducers decide | domain import rules; view-side `Task { try? await ... }` warnings |
| Adapters translate | boundary import script for `domain/` and adapter modules |
| Protocol changes are product changes | protocol version parity + fixture coverage checks |
| Async failures are observable | SwiftLint custom rule for side-effecting `try? await` |
| Secrets are not preferences | secret-field lint on settings persistence |
| HUD requires measurement | checklist + signpost comparison for HUD PRs |

### 3.1 SwiftLint error thresholds are recorded debt

`.swiftlint.yml` keeps every size and complexity rule warning-first, with the `error`
value pinned just above the current worst offender. The error line is not a quality
target: it is a ratchet that fails immediately when the worst case regresses, while
2.3 still forbids splitting a facade only to satisfy a line count.

A threshold may only be raised with an explicit decision recorded here.

#### 2026-08-25 re-pin

The pre-push hook downgraded every error-severity violation to a warning because
`printf ... | grep -q` returns SIGPIPE under `set -o pipefail`, so the escalation
branch never ran. With the gate silent, four thresholds drifted:

| Rule | Old error pin | Pin claimed | Actual worst | New pin |
|---|---:|---:|---:|---:|
| `file_length` | 3900 | 3806 | 4883 | 5000 |
| `type_body_length` | 3400 | 3308 | 4251 | 4350 |
| `function_body_length` | 150 | 122 | 196 | 210 |
| `cyclomatic_complexity` | 35 | 30 | 45 | 50 |

Offenders: `PickyTests/PickySessionViewModelTests.swift` (file/type length) and
`Picky/Interaction/PickyInteractionEvent.swift` plus
`Picky/Interaction/PickyInteractionReducer.swift` (complexity, body length).

Decision: re-pin to the measured worst case rather than refactor under a gate
repair. The three files are exactly the kind of large facade 2.3 says not to split
for a line-count gate, and doing so while fixing the hook would mix an unrelated
structural change into a tooling fix. The debt is now visible and enforced instead
of silently growing.

Follow-up: `PickyInteractionEvent`/`PickyInteractionReducer` complexity is
dispatch-switch shaped, so it should shrink through 2.1 (reducers decide) rather
than mechanical extraction. Tighten each pin to the new worst case when it does.

#### 2026-08-29 test length exception

Test suites accumulate independent regression cases, so file and suite body length
do not measure production ownership or facade complexity. `PickyTests` therefore
inherits the app lint configuration through `.swiftlint-tests.yml` but disables
only `file_length` and `type_body_length`. All other SwiftLint rules still apply.

Removing tests from the production length ratchets lowered both app-only error pins
to 2450. A 2026-08-30 SwiftLint run measured app maxima of 2376 lines for
`file_length` and 2367 lines for `type_body_length`, both in `PickySessionViewModel`.

#### 2026-08-31 runtime model-scope exceptions

Global model-scope support added wire-contract fields to `PickyAgentProtocol.swift`
and Pi settings/session orchestration to `pi-sdk-runtime.ts`. The architecture guard
measured 1509 and 1539 lines respectively, just above its 1500-line production-file
threshold.

Decision: pin both files to those exact measured counts. The protocol file remains
the single app-daemon contract decoder, and `PiSdkRuntime` remains the adapter that
owns Pi session creation and runtime mutations. Splitting either only to cross the
line-count threshold would not create a clearer invariant owner. Protocol contract,
Pi runtime, model-resolution, and global settings CAS tests characterize the added
behavior. These pins may only stay level or shrink; a future extraction must move a
coherent contract or runtime responsibility with its tests.

#### 2026-09-03 dock manual order extraction

The `PickySessionViewModel.swift` ratchet blocked a push at 2884 lines against a
2879 pin. Rather than reformat the growth away, the dock ordering rules moved to
`Picky/Sessions/PickyDockManualOrderPolicy.swift`: universe reconciliation,
drop-index translation over interleaved archived slots, and unarchive promotion
to the newest slot.

This satisfies 2.3 because it creates an owner for a real invariant. The visible
space (`sessions.reversed()`) and underlying space conversion previously appeared
as open-coded `(N - 1) - index` arithmetic at three call sites, and the reason a
drop index cannot index `manualOrder` directly (archived ids keep their slots)
lived only in a comment.

The file measured 2853 lines afterwards, so the pin drops to 2860. The 278
existing `PickySessionViewModelTests` characterize the facade and
`PickyDockManualOrderPolicyTests` now pins the extracted rules directly.

## 4. Review checklist

For each structural PR, reviewers should ask:

1. What invariant became clearer or better owned?
2. Which characterization test would fail if behavior changed?
3. Did the change reduce side-effect coupling or just move code?
4. Are user-visible async failures observable?
5. Did protocol changes update both languages and fixtures?
6. Did HUD changes preserve identity/performance evidence?
7. Are static-rule warnings intentionally accepted or being reduced?

## 5. Recommended first extraction pattern

Use this sequence for safe refactors:

1. Add focused characterization tests.
2. Extract a pure function/policy with no side effects.
3. Keep the old facade method signature stable.
4. Route the facade through the extracted policy.
5. Run targeted tests.
6. Ask `verifier`/`reviewer`/`challenger` to stress the result.
7. Commit as one small checkpoint, following `.agents/skills/picky-commit/SKILL.md`.

## 6. References

- Current architecture: `ARCHITECTURE.md`
- Swift concurrency guide: `docs/swift-concurrency.md`
- HUD performance playbook: `docs/perf-profiling.md`
- SwiftLint rules: https://realm.github.io/SwiftLint/rule-directory.html
- Oxlint rules (agentd lint, `agentd/.oxlintrc.json`): https://oxc.rs/docs/guide/usage/linter/rules
- GitHub Actions workflow syntax: https://docs.github.com/actions/reference/workflows-and-actions/workflow-syntax

#### 2026-09-06 type-group ratchet

The file-size ratchet counted each `Foo+Role.swift` extension file separately, so a
facade could keep growing by adding extension files while its primary file stayed
under its pin. `CompanionManager` had reached 12 files / 4157 lines and
`PickySessionViewModel` 8 files / 3667 lines with both primary files "passing".

`checkSwiftTypeGroupRatchet` now sums `Foo.swift` plus every `Foo+*.swift`
(directory-independent) into one group and applies the same 1500-line limit to the
total. Groups already above the limit are pinned at their measured size with no
headroom, lower-only:

| Group | Files | Pin |
|---|---:|---:|
| `CompanionManager` | 12 | 4014 (re-pinned after permission monitor, onboarding overrides, and main conversation store extraction) |
| `PickySessionViewModel` | 8 | 3667 |
| `PickyHUDOverlayManager` | 2 | 2449 |
| `PickyHUDDockRailView` | 2 | 1771 |
| `PickyAgentClientRouter` | 1 | 999 (re-pinned after step 2c-2a moved child respawn and the booting-command queue into the Host) |

Per-file pins remain. A group pin may only drop; the intended way to satisfy it is
2.4 (move a state cluster to its own owner), not another extension file. See
`docs/architecture-maintainability-review.md` F1 for the extraction order.

Since the 2026-09-06 self-healing pass, top-level `extension <Stem> { ... }` blocks
in any other production file also count toward the stem's group, so renaming an
extension file cannot move lines out of a facade. `checkRatchetPinsDidNotIncrease`
compares every file and group pin against `origin/main` (or
`PICKY_ARCH_GUARD_BASE_REF`) and fails on a raised pin or on a removed pin whose
target is still above threshold.

#### 2026-09-06 main-agent coordinator extraction

`SessionSupervisor` owned both Pickle session orchestration and the always-on main
agent: 34 `main*` fields and 43 methods covering handle prewarm/resume/interrupt,
turn generation with interrupted-input suppression, quick-reply duplicate guards,
idle compaction with input buffering, live activity/extension UI state, and Pickle
completion delivery. Those moved verbatim to
`agentd/src/application/main-agent-coordinator.ts` (`MainAgentCoordinator`), with
the supervisor keeping one-line delegations and a six-field dependency object
(`options`, `store`, `emit`, `sessions`, `getSession`, `pickleSessionIds`).

This satisfies 2.3 and 2.4: the coordinator is the single mutable owner of the
main-agent turn state, and the supervisor now owns only Pickle sessions. The
335-case `session-supervisor.test.ts` suite characterizes the public surface and
passed unchanged except for two tests that reached into private fields and the
`settle()` tracking hook, which now also wraps
`MainAgentCoordinator.prototype.applyMainRuntimeEvent` (without that hook the
main-turn tests become timing-dependent).

`session-supervisor.ts` measured 1991 lines afterwards, so its pin drops from
3000 to 1992. `main-agent-coordinator.ts` is 1021 lines and sits under the
1500-line limit without a pin.

#### 2026-09-06 protocol message-set parity

The app-daemon protocol is hand-mirrored (`agentd/src/protocol.ts` zod unions and
`Picky/PickyAgentProtocol.swift`), and the only automated parity check was the
version string. `checkProtocolMessageSetParity` now compares the discriminator
sets directly: every `PickyCommandType` raw value and every `case "..."` the
`PickyEvent` decoder matches must exist in the TypeScript union, and every
TypeScript member must exist in Swift unless it is pinned in the external-only
allowlist (CLI-facing commands such as `submitMainFromExternal` and ack events
such as `pickySettingsAck`). An allowlist entry that Swift later adopts, or that
TypeScript drops, is itself an error so the list cannot rot.

The check is text-based on purpose: it keeps the guard dependency-free and runs
in the pre-push hook without loading zod. Self-test fixtures cover referenced
schema identifiers inside a union, `case a, b` lists, explicit raw values, and
grouped `case "a", "b":` decoder arms. Fixture coverage in `contracts/protocol`
(83 of 139 message types) is a separate follow-up.

#### 2026-09-06 v1 session projection dialect removal (daemon side)

Two session projection dialects coexisted on the wire: v1 whole-session
broadcasts (`sessionSnapshot`, `sessionUpdated`, per-collection `session*Updated`
events, 16 types) and v2 revisioned projections. The CLI and the `picky-handoff`
extension were the only remaining v1 consumers, and they used the v1 event names
merely as request/response envelopes for app-bridge commands.

Changes:

- CLI/handoff replies are dedicated, requester-addressed events
  (`pickleSessionsSnapshot`, `pickleSessionUpdated`). `--wait` flows send
  `awaitPickleSessionTerminal`, answered from supervisor projection commits
  (`application/pickle-terminal-waiter.ts`), so external waiters never depend on
  the app's projection dialect. `pickle-create --wait` had been silently broken
  (a negotiating socket never received v1 broadcasts) and is now covered by the
  real-daemon CLI e2e test.
- `application/socket-dialect.ts` is gone. Projection frames go only to sockets
  that registered `sessionProjectionV2`; re-registering without it is an error.
  `listSessions`/`getSession` and the app snapshot compaction/hydration policies
  were deleted with the v1 broadcasts.
- The supervisor's internal EventEmitter events (`session`, `messageAppended`,
  ...) stay: they are the daemon's domain event bus and are consumed by tests
  and by the terminal waiter, not wire events.

Completed in P1-2c (`faa9851d5`, 2026-10-04): the 15 wire-dead TypeScript
schemas, the Swift `PickyEvent` cases and decoders, the view model v1 apply
path, and the router `sessionCache` were deleted in one change. Swift tests now
build v2 snapshots and transactions through `PickyProjectionEventFixtures`; the
remaining `events.sessionUpdated(...)` test helpers emit v2 frames, not v1 JSON.

#### 2026-09-06 typed `lastRequest` replaces log-prefix parsing

The app reconstructed "what the user last asked" by matching daemon log copy
(`steer: `, `follow-up: `, `Picky handoff: `, `extension ui answer: `, `source
transcript:`), with the prefix table duplicated in `Picky/Domain/PickyLogPrefixes.swift`
and `agentd/src/domain/log-prefixes.ts`. The daemon already knows the source at
write time, so `PickyAgentSession.lastRequest { source, text }` is now a persisted,
meta-patched field (`contracts/projection/session-field-ownership.json`), produced
by `sessionWithAppendedLog`, pinned-session creation, and terminal session sync.

Swift reads only the typed field: `SessionCard.init(session:)`, the v2 meta patch
(`applyProjectionLastRequest` keeps the optimistic `lastRequestAt` stamp), and the
v1 meta path. The Swift prefix table and `requestText(fromLogLine:)` are deleted.
Two derived flags that were parsed from logs but never rendered
(`hasRuntimeDetachedFollowUpRejection`, `isMainAgentHandoff`) were removed rather
than typed. `isDisplayableLogPreview` and `isRuntimeReattachLogLine` remain as
presentation-only filters over the human-readable journal.

#### 2026-09-06 Pi SDK import boundary

Six `application/` modules imported `@earendil-works/*` directly, and
`runtime/types.ts` leaked `ToolDefinition` and `AutocompleteItem` into the
adapter interface, so an SDK upgrade could touch orchestration code. The modules
are Pi adapters by 2.2 (they implement Pi's tool, extension UI, OAuth, package
manager, and RPC surfaces), so they moved to `runtime/` unchanged. `runtime/types.ts`
now exposes `RuntimeCustomTool` (opaque alias) and reuses the protocol's
`PickyAutocompleteItem`, which is structurally identical to Pi's item type.

`checkPiSdkImportBoundary` fails any non-test file outside `agentd/src/runtime/`
and `agentd/src/bootstrap.ts` that imports, dynamically imports, or
`import.meta.resolve`s an `@earendil-works/*` package.

#### 2026-09-06 projection ownership ledger

`PickyAgentClientRouter` decided cross-daemon session ownership (owner
assignment, bootstrap generation/epoch correlation, prune scope, released-child
guards) inside seven private dictionaries next to socket and drain state. Those
are durable rules by 2.2 and previously proved only through router integration
tests. They moved verbatim into `Picky/Sessions/Projection/PickyProjectionOwnershipLedger.swift`,
a value type with `recordSnapshot` / `acceptCompletion` / `releaseChildToPrimary`
/ `assignChildOwnership` entry points; the router passes in the one transport
fact the rules need (`childIsLive`) and applies the returned decision.

`PickyProjectionOwnershipLedgerTests` pins each historical race from
`docs/archive/cross-daemon-session-ownership.md` directly, and
`PickyAgentClientRouterTests` (2.6k lines) passed unchanged, which is the
characterization gate 2.3 asks for. The topology itself is now documented in
`docs/per-pickle-daemon-topology.md`.

Step 2d-2b-2 of `docs/multi-platform-plan.md` (2026-10-21) deleted the ledger: the
app now has one connection, to the Host, and the Host's
`agentd/src/host/session-directory.ts` applies these rules for every client. The
historical races are played against the Host by `contracts/session-routing/`.

#### 2026-10-02 session field table and generated meta patch

A persisted session field that rides v2 `metaPatch` was listed by hand in eight
places: the TS patch schema, the daemon diff in `changedMetaPatch`, four
functions of the TS reference reducer, the Swift decoder, and the Swift apply.
Two of them failed silently when a field was missing. The daemon diff dropped
the change without an error, and a strict-schema mismatch discarded the whole
projection transaction, freezing the HUD.

`agentd/src/protocol-session-fields.ts` is now the single field table. It
`satisfies Record<keyof PickyAgentSessionSchema.shape, ...>`, so a schema field
without a row fails `tsc`. Everything else derives from it:

- `PickySessionMetaPatchSchema` picks the metaPatch fields from the session
  schema. Each metaPatch row declares `clearable` explicitly (whether `null`
  clears it, i.e. zod `nullable` and Swift `allowsClear`) instead of inferring
  it from `snapshotSemantics`, which only describes P0 snapshot omission. The
  derivation refuses `.default`/`.catch`/`.nullable` session schemas, which
  would loosen the patch. A one-time zod 4 JSON Schema comparison showed the
  derived schema equal to the former literal.
- `changedMetaPatch` never encodes a missing required field as `null`, which
  clients would reject together with the whole transaction.
- `changedMetaPatch` and the TS reducer iterate the derived lists. A field owned
  by another section (`messageJournalAvailable`) goes through a handler record
  typed over the custom-field union, so a new custom field fails to compile.
- `pnpm --dir agentd run gen:contracts` renders
  `contracts/projection/session-field-ownership.json` (semantically identical
  to the hand-written manifest; only five rows changed key order) and
  `Picky/Protocol/Generated/PickySessionMetaPatch.generated.swift`. The
  generated Swift apply assigns `PickySessionMetadata.<field>` directly, so a
  missing metadata property fails to compile, and custom fields become protocol
  requirements. A vitest case fails when a committed artifact is stale, so no
  Xcode build phase runs the generator (it takes about 0.2 s).
- Literal tests in `protocol.test.ts` pin which fields accept `null` and the
  notification tri-state without reading the field table, so a table edit that
  changes the wire contract fails there.
- Four conformance scenarios (`meta-snapshot-every-field`,
  `meta-patch-every-field-set`, `meta-patch-every-field-clear`,
  `meta-patch-notification-toggles`) went in before the change and passed
  unchanged against the old code on both reducers. A vitest case requires every
  metaPatch field in the three every-field scenarios.

Intentionally unchanged: the Swift `PickyAgentSession`, card mapping, and
`PickySessionProjectionSnapshot.persistedSessionFields`; the minimal app-snapshot
fallback in `app-session-snapshot-policy.ts`, which is a different tier from the
P0 manifest semantics (it drops `lastRequest` without listing it in
`omittedFields`, a pre-existing behavior left for a separate change).
