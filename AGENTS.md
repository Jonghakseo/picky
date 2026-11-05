# AGENTS.md - Picky Maintenance Guide

## Product intent

Picky helps people delegate work from the Mac app they are already using and keep going while longer tasks run. Product changes should reduce the effort needed to explain work, follow its progress, and intervene when needed. Keep questions, failures, and results visible without requiring users to understand session or daemon internals. Approved public wording and claim boundaries live in [design/UX_WRITING.md](design/UX_WRITING.md).

The implementation is a local-first macOS command center for Pi sessions. The app captures neutral desktop context, sends it to local Pi through `picky-agentd`, and shows long-running Pickles in the Picky dock. Keep the macOS app layer thin, focused on context capture, overlay/session UI, and session control. Pi remains responsible for interpreting intent, choosing skills/tools/MCPs, and doing the work.

The optional phone PWA is another control surface for the same local sessions, not a separate agent runtime. The Mac app owns desktop integration and local process lifecycle; the gateway authenticates paired devices and connects them to the app and session-owning daemons. Keep product structure in [ARCHITECTURE.md](ARCHITECTURE.md), with remote implementation details in [docs/remote-pwa-implementation.md](docs/remote-pwa-implementation.md).

## Response language

- Always answer the user in Korean.

## Autonomous execution

These defaults follow OpenAI's [GPT-6 Astra guidance](https://developers.openai.com/api/docs/guides/latest-model#initiative-and-follow-through) on initiative and [testing and verification](https://developers.openai.com/api/docs/guides/latest-model#testing-and-verification). They govern agent workflow, not the app's model selection or API configuration.

- Treat requests such as "I want to change..." or "can you fix..." as authorization to do the scoped work. Inspect, implement, validate, and finish without stopping at a proposal or asking whether to continue.
- Infer routine details from the code and conversation. Choose a reasonable, reversible approach and proceed. Ask only when missing information materially changes the product outcome, compatibility, data safety, or authorization and cannot be resolved from available evidence. Complete independent authorized work before asking.
- Keep autonomy within the requested scope. Do not restart the running app, change signing, perform destructive operations, push, create PRs, or publish without the required authorization. Do not add approval gates for routine local edits or focused validation.
- Use a short plan for multi-phase work; handle small, obvious changes directly. Report meaningful findings, blockers, and completion, not every tool call. Default to a concise final answer with changes, validation, and any actionable limitation.
- Read the relevant code path and nearest tests first; expand investigation only when evidence points elsewhere. Batch independent reads and searches. Delegate independent, bounded work when the time or quality benefit exceeds coordination cost; keep small, tightly coupled edits local and avoid overlapping file ownership.
- When repository guidance conflicts, prefer the most recent relevant decision or implementation change, verified with `git log`/`git blame` and the current code/tests. A file's latest edit does not make all its older sections current. Keep proposals and archived instructions separate from shipped behavior; neither grants permission to implement a new scope or restart the app.
- For parallel reviews in Picky, designate one owner for CPU- or memory-intensive build/test execution. Other reviewers investigate read-only and send validation requests to that owner; the main agent must not start duplicate validation concurrently. If resource pressure is observed, run only the needed scope with the existing `test:serial` command or `--maxWorkers=1`. This resource-safety exception does not make serial execution the default for all Vitest runs.
- Run long commands asynchronously when supported and continue independent work. Await the actual result before claiming completion; do not busy-poll, duplicate in-flight checks, or run concurrent Xcode jobs against the same DerivedData path.
- Apply skills to the task rather than turning every task into their largest workflow. For routine test scope and permission, the policy below supersedes blanket repository guidance to always add tests or to wait for an explicit test-writing request. Keep domain-specific safety gates and higher-priority instructions. If another instruction genuinely blocks progress, cite its exact file and rule rather than silently stopping.

## Behavior-focused validation

- Before adding a test, identify the observable contract and the realistic failure it would catch. Test user-visible outcomes, public input/output, persisted state, protocol compatibility, or externally meaningful effects. A test should survive a behavior-preserving refactor.
- Do not add tests that mirror implementation, inspect source text for a particular helper, freeze private structure or SwiftUI modifier order, or recompute the expected result with the same algorithm. Call counts and ordering are valid assertions only when they are the contract, such as duplicate suppression, exactly-once dispatch, or cancellation preventing an external effect. Keep existing architecture/static guards; do not substitute them for behavior evidence.
- A code-change request authorizes necessary regression/contract tests without a separate permission round. Prefer an existing test or extend its cases; add a new test only for a meaningful coverage gap. For a bug, reproduce the reported condition and assert the corrected outcome, with a before/after check when practical. Do not create tests merely because a file changed.
- For documentation-only edits, inspect the rendered content or diff and check relevant links/commands; do not build the app or run product suites. For low-impact copy, style, or mechanical changes, use an existing focused check or direct inspection when sufficient. A small diff is not automatically low risk: routing, persistence, concurrency, permissions, and protocol changes need relevant behavioral evidence.
- Choose the smallest reliable test boundary that proves the contract. Exercise real policy/orchestration code and fake external dependencies only. Routing/state changes must reach the final persisted/rendered outcome through the production event path; an isolated helper assertion is insufficient. Protocol changes still require Swift/TypeScript compatibility checks; performance claims still require measurements.
- Before a structural refactor, establish behavior coverage for the affected invariants. Reuse existing characterization tests; add only missing cases before moving code. Do not duplicate coverage at every layer or introduce a test harness/production abstraction solely to test a trivial change.
- Start with the affected test file/suite and required domain checks. Once they pass and cover the changed behavior, stop testing and finish. Broaden or repeat only for a relevant code change, failure, uncovered risk, explicit user request, or required hook/release gate. Do not run a full suite, package build, or repeated review by habit. These limits do not bypass required checks.
- Keep validation planning proportional. For an obvious change, one sentence naming the contract and check is enough; no full Test Plan Card or approval pause is required. Report what actually executed and what it proved. A build proves compilation, a mock smoke proves the exercised mock path, and zero selected tests or a blocked launch is not a pass.

## Non-negotiable architecture rules

- Keep local-first behavior. Picky may operate an optional account backend in `picky-backend/`; login and backend availability must not become prerequisites for local use. Agent/tool execution and original session/file storage stay on the Mac. Settings backup, paid inference/billing, and a Picky-managed remote relay are separate features, not implied by the authentication foundation. Do not add remote analytics or require remote STT/TTS. Remote access remains opt-in and requires device authorization; a Google session alone grants no Mac access. The current remote path still uses the user's Tailscale or Cloudflare connection and locally paired devices. Opt-in Web Push may use the platform push service. See `docs/remote-pwa-plan.md` and `picky-backend/README.md`.

- Preserve long-running Pickle UX: multiple sessions, states, tool activity, logs, follow-up, abort, completion notification, artifacts, persistence/reconnect.

- Do not restart the running Picky app unless the user explicitly asks.

- Do not change Xcode defaults to always sign. Use `./scripts/package-signed-app.sh` only when a signed app bundle is needed. `Signing.xcconfig` keeps those defaults (ad-hoc, `CODE_SIGNING_ALLOWED = NO`); a developer may opt in locally by creating the git-ignored `Signing.local.xcconfig` so every Debug build shares one Apple Development identity and macOS TCC grants survive rebuilds.

## Current architecture

```text
Picky.app (SwiftUI/AppKit)
  -> launches the Host (agentd/src/host, Node, no Pi SDK), which starts the daemons
  -> one WebSocket connection to the Host's session endpoint, which relays every daemon
picky-agentd (Node/TypeScript): primary + one child per manual Pickle
  -> Pi SDK runtime
local ~/.pi/agent skills/extensions/MCP/tools
```

The optional remote path is `phone PWA -> user-managed Tailscale/Cloudflare -> local gateway`. The gateway connects to the Host's session endpoint, which relays to the session-owning daemons, for session state and commands, and to the app's remote hub for app-owned actions. It does not host Pi sessions. Remote actions must not implicitly capture the Mac screen, change its selected conversation, or trigger desktop voice, cursor presentation, or permission prompts. Mac and phone share session semantics while adapting input and presentation to their platform.

The Host listens on `127.0.0.1:17631`, the port the app has always used. The primary and the Pickle children bind random ports. The Host writes `agentd-connection.json` with its own endpoint (and the primary's HTTP base for Edge Read Aloud, since the Host answers plain HTTP with 426), which the CLI, `picky-debug`, the Pi handoff extension, and Edge TTS read. A primary no Host started writes the file itself. Mock runtime is available via `PICKY_AGENTD_RUNTIME=mock`.

Packaged Picky.app bundles an arm64 Node runtime under `Contents/Resources/agentd-runtime/bin/node` and its npm CLI under `Contents/Resources/agentd-runtime/lib/node_modules/npm`; only Node is signed separately with `Picky/NodeRuntime.entitlements` for V8 JIT. The exact bundled version is pinned by `agentd/package.json#engines.node`. The launcher (`Picky/PickyAgentDaemonLauncher.swift`) resolves Node in this order:

1. `PICKY_NODE_PATH` env override (dev/debug).
2. Bundled `Resources/agentd-runtime/bin/node`.
3. `/usr/bin/env node` from inherited PATH (dev builds, `PICKY_SKIP_NODE_BUNDLE=1` packages).

Node version is single-sourced from `agentd/package.json#engines.node` (exact pin, no range). `scripts/fetch-node-runtime.sh` downloads + SHA256-verifies + caches under `build/cache/node/`. `agentd.node-preflight.json` records which source the launcher chose.

## Distribution identity

Picky is proprietary and the repository is private. Builds update from `https://dl.picky.day/appcast.xml` (Cloudflare R2) and are downloaded from `https://picky.day`. The bundle identifier, logging subsystem, and keychain service use the maintainer's namespace (`com.jonghakseo.picky`); changing any of them, the Sparkle key, or `SUFeedURL` breaks updates for installed builds.

## Optional Pi handoff command

Picky's Host writes a local capability file for Pi extensions while it runs, and removes it when it stops:

```text
~/Library/Application Support/Picky/agentd-connection.json
```

For local development, enable the bundled handoff command by symlinking it into the local Pi extensions directory:

```bash
mkdir -p ~/.pi/agent/extensions
ln -sfn "$PWD/pi-extensions/picky-handoff" ~/.pi/agent/extensions/picky-handoff
```

After restarting Pi or running `/reload`, use:

```text
/handoff-to-picky continue this investigation in Picky and produce a final report
```

If Pi is mid-turn, the command first aborts the current turn and waits for it to settle. It then creates a new visible Pickle in Picky seeded with the current Pi session file, cwd, and recent branch excerpt as neutral context, and sends the kickoff instruction (defaults to `continue` when no argument is given) as the first user message so the Pickle resumes the work automatically. If Pi is idle, nothing new runs: the command pins the finished task to the Picky dock as a completed Pickle card.

## Code navigation index

When the user asks about a feature, start here before broad searching:

- UX writing / labels / errors / localization: `design/UX_WRITING.md`, `.agents/skills/picky-ux-writing/SKILL.md`, `docs/i18n.md`, `Picky/Resources/Localizable.xcstrings`. Use the local `picky-ux-writing` skill when adding, changing, or auditing user-facing copy, including copy in new UI.
- SwiftUI 1:1 mockups / state renders / visual galleries: `runbook/swift-ui-mockup.md`, `.agents/skills/picky-swift-ui-mockup/SKILL.md`. The runbook owns the workflow; the skill's `scripts/` and `references/` hold reusable tools and examples. `docs/render-gallery.md` lists production gallery targets and limits. Keep proposal mockups distinct from production validation.
- App lifecycle / menu bar / permissions: `Picky/PickyApp.swift`, `Picky/App/`, `Picky/Companion/PickyPermissionMonitor.swift`
- Hub guides feed (bundled GIF/screenshot guides rendered from production components): `runbook/hub-guides.md` (propose → render → user review → commit), `tools/hub-guides/README.md`, `Picky/Hub/Guides/`, `Picky/Resources/hub-guides.json` (generated)
- Hub settings / prerequisites / plugin + main-agent settings UI: `Picky/Hub/Settings/`, `Picky/Hub/Plugins/`, `Picky/Hub/Pages/PickyHubSettingsPage.swift`
- Always-on main-agent transcript state: `Picky/MainAgent/PickyMainAgentConversationStore.swift`
- Settings / default cwd / local paths: `Picky/App/Settings/`, `Picky/App/Settings/PickySettingsStore.swift`
- Voice / push-to-talk / dictation: `Picky/Companion/CompanionManager.swift`, `Picky/BuddyDictationManager.swift`, `Picky/Companion/Dictation/`
- Global shortcut semantics/settings: `Picky/Shortcuts/`, `Picky/Companion/Dictation/GlobalPushToTalkShortcutMonitor.swift`, `Picky/Companion/Dictation/BuddyPushToTalkShortcut.swift`, `Picky/QuickInput/QuickInputDoubleTapDetector.swift`
- Quick text input: `Picky/QuickInput/`
- Speech transcription/playback providers: `Picky/Companion/Dictation/AppleSpeechTranscriptionProvider.swift`, `Picky/Companion/Dictation/BuddyTranscriptionProvider.swift`, `Picky/Companion/AzureOpenAI/`, `Picky/Companion/ElevenLabs/`, `Picky/Companion/Speech/`
- Screen/context capture: `Picky/Context/`, `Picky/PickyAdvancedContext.swift`, `Picky/Context/PickyContextPacketAssembler.swift`
- HUD shell / panel placement / visibility: `Picky/HUD/`, `Picky/HUD/PickyHUDView.swift`, `Picky/PickySessionViewModel.swift`
- HUD dock (list rows, group headers, resize tab) / recent-folder picker / dock render projection: `Picky/HUD/Dock/`, in particular `PickyHUDDockRailView.swift`, `PickyHUDDockListViews.swift`, `PickyHUDDockListChrome.swift`, `PickyHUDDockClickHosts.swift`, `PickyRecentPickleFolderPicker.swift`, `PickyDockGrouping.swift`. S/M/L list dimensions live in `PickyHUDDockMetrics` (`Picky/HUD/PickyHUDLayoutPolicy.swift`). HUD size reporting stays at `Picky/HUD/PickyHUDSizeReporting.swift`
- Dock layout (groups, entries, colors) and recent/pinned Pickle folders: the Host keeps them and applies every change (`agentd/src/host/dock-layout-*.ts`, `agentd/src/host/pickle-folders-*.ts`, step 2e in `docs/multi-platform-plan.md`); the app sends intents and draws the Host's snapshots (`Picky/Sessions/Dock/PickyDockLayout.swift` for the model, `PickyDockLayoutHostCoordinator.swift`, `Picky/Sessions/PickyPickleFoldersHostCoordinator.swift`). Moves are anchored to a neighbor id; `contracts/dock-layout/moves/` keeps the HUD's drag preview equal to the Host's result
- Tool history / tool activity rendering: `Picky/HUD/ToolHistory/`
- Hub calendar (meetings, every Google Calendar event, and scheduled jobs in one view; events are read live through the Host's `listCalendarEvents` and never stored): `Picky/Hub/Pages/PickyHubCalendarPage.swift`, `Picky/Hub/PickyHubCronCalendarView.swift` (toolbar, day/week/month, side panel), `Picky/Hub/PickyCalendarItems.swift` (which item stands for which event), `Picky/Hub/PickyCalendarTimeline.swift` (grid placement, back-to-back titles, responses, link suggestions), `Picky/Hub/PickyCronCalendarLane.swift` with `PickyHubCronCalendarLaneView.swift` (the jobs lane), `Picky/Hub/PickyHubCalendarWeekGrid.swift`, `Picky/Hub/PickyHubCalendarDayView.swift`, `Picky/Hub/PickyHubCalendarItemViews.swift`, `listEvents` in `agentd/src/host/meeting-planning.ts`, CLI `picky meeting-calendar`
- Cron as a required package (the primary daemon installs it and sets up its LaunchAgent after startup, retries while it fails, and refuses removal or turning it off; the Host port waits for stage A2 of `docs/harness-upgrade-plan.md`): `agentd/src/application/required-package-scheduler.ts`, `ensureRequiredCron` in `agentd/src/runtime/package-operations.ts`, `agentd/src/application/cron-package-lifecycle.ts`
- Session archive UI: `Picky/HUD/Archive/`
- Review window (continuous diff for uncommitted work, the whole branch, or one commit; file tree and file viewer; line comments sent as one follow-up; opened from the git chip, the branch label, and the icon beside the context line's details chevron): `Picky/HUD/Review/`. Every read (diffs, commits, branches, files, the base-ref lookup shared with the HUD chip) is a Host repository query (below); the app runs no git of its own, and a guard in `scripts/check-architecture-rules.js` fails when Swift code under `Picky/` starts `git` or `gh`. Syntax colors: `Packages/PickySyntax` (tree-sitter grammars and vendored queries, see its `PROVENANCE.md`) and `Picky/HUD/Review/PickyReviewSyntax.swift`
- Repository queries in the Host (step 3a of `docs/multi-platform-plan.md`, section 7: git review work moved out of the app; the review window, the HUD chip, push/pull, and the PR badge all read through them): pure parsers in `agentd/src/domain/repository/`; the service, process runner, and worker thread in `agentd/src/host/repository/`; the protocol in `agentd/src/host/repository-protocol.ts` and per-connection pacing in `agentd/src/host/repository-queries.ts`. The app's side is `Picky/Protocol/PickyRepositoryProtocol.swift` (wire models), `Picky/Sessions/PickyRepositoryQueryBroker.swift` (the request broker, owned by `PickyAgentClientRouter.repositoryQueries`), `Picky/HUD/Review/PickyReviewHostLoader.swift` with `PickyReviewHostDocuments.swift` (the review window's loader and its document conversion), `Picky/Sessions/PickyGitRepositoryStatusHostLoader.swift` and `PickyGitHubPullRequestHostLoader.swift` (the chip, push/pull, and the PR badge). `contracts/repository/` holds scenarios recorded from the Swift answers the app had until step 3a-3c; they are the spec now, and the TypeScript runner replays them (the app's conversion tests read the same answers back through `PickyTests/PickyRepositoryOracleDocuments.swift`), `contracts/repository-protocol/` the message fixtures
- HUD presentation policies (status tone, artifact badges, slash-command autocomplete): `Picky/HUD/PickySessionStatusPresentation.swift`, `Picky/HUD/Artifacts/PickyArtifactPresentation.swift`, `Picky/HUD/PickySlashCommandAutocompletePolicy.swift`
- Conversation card UI: `Picky/HUD/Conversation/`, particularly `PickyConversationCardView`, `PickyConversationListView`, `PickyConversationComposerView`, `PickyConversationMenu`
- Conversation bubble components: `Picky/HUD/Conversation/Bubbles/`
- Session selection/archive state: `Picky/Sessions/PickySessionSelectionStore.swift`, `Picky/Sessions/`
- Shared SwiftTerm plumbing / resume command / Pi session sync: `Picky/Sessions/PickyTerminalOverlay.swift`, `Picky/HUD/Conversation/PickySessionExtendedTerminalView.swift`, `Picky/PickySessionViewModel.swift`, search `copyTerminalResumeCommand` or `syncTerminalSessionOnce`
- Interaction state/effects: `Picky/Interaction/`
- Per-Pickle daemon topology and session ownership rules: `docs/per-pickle-daemon-topology.md`, `agentd/src/host/session-directory.ts` and `agentd/src/host/command-routing.ts` (ownership and routing live in the Host), `agentd/src/host/child-lifecycle.ts` and `agentd/src/host/pickle-creator.ts` (the Host creates every new Pickle in its own child), `Picky/PickyHostChildReleaser.swift` (the app only asks the Host to release one)
- Idle children sleep and wake (a quiet Pickle's child asks the Host to release it, `warmSession` hints start it early; policy, handshake, and limits in `docs/per-pickle-daemon-topology.md` "Idle children sleep"): `agentd/src/application/child-idle-release.ts` (idle clock and commit), `agentd/src/application/child-idle-eligibility.ts` (what keeps a child up), the Host's decision in `agentd/src/host/child-lifecycle.ts` (`decideIdleRelease`), the link in `agentd/src/host/completion-links.ts`, the cron session lease the Host holds while a child sleeps in `agentd/src/host/cron-session-delegates.ts`, and the app's hints in `Picky/Sessions/PickySessionWarmHintController.swift`
- Host process (step 2 of `docs/multi-platform-plan.md`: starts the primary and Pickle children, records and adopts them, Host protocol): `agentd/src/host/`, `contracts/host/`, `Picky/PickyHostClient.swift`, `Picky/PickyHostChildReleaser.swift`; the primary asks the Host to create Pickles through `agentd/src/host/primary-client-link.ts` (`pickleCreation`); every daemon sends a finished Pickle's completion to the Host's own link to it (`agentd/src/host/completion-links.ts`, `pickleCompletion`), and `agentd/src/host/completion-router.ts` decides the main-agent and macOS-banner channels and de-duplicates (fixtures in `contracts/pickle-completion/`); scenario fixtures for session routing in `contracts/session-routing/`
- Pointer overlay validation/resolution: `Picky/Overlay/Pointer/`, `agentd/src/application/pointer-overlay-request.ts`, `agentd/src/application/overlay-context-resolver.ts`, `agentd/src/domain/pointer-validation.ts`
- Session fields / v2 metaPatch (adding a persisted `PickyAgentSession` field): `agentd/src/protocol-session-fields.ts` is the single field table. Run `pnpm --dir agentd run gen:contracts` to regenerate `contracts/projection/session-field-ownership.json` and `Picky/Protocol/Generated/PickySessionMetaPatch.generated.swift`; never edit those by hand. Add the field to the `meta-*-every-field` conformance scenarios, then the Swift `PickyAgentSession`, `PickySessionMetadata` (the generated apply fails to compile without it), and the card mapping.
- App-daemon protocol/client: `Picky/Protocol/` (all Codable protocol models; `Picky/Protocol/PickyAgentProtocol.swift` holds the envelope and version), `Picky/PickyAgentClient.swift`, `Picky/PickyAgentClientRouter.swift`, `Picky/PickyAgentDaemonLauncher.swift`
- agentd entry/lifecycle/composition: `agentd/src/index.ts` (Node guard and PATH), `agentd/src/main.ts` (startup, connection info, signal shutdown), `agentd/src/bootstrap.ts` (service and tool composition)
- agentd WebSocket protocol handling: `agentd/src/server.ts`, `agentd/src/protocol.ts`, `agentd/src/protocol-base.ts` (envelope base shared with feature slices)
- Client profiles / which events a connection may receive: `agentd/src/domain/client-profile.ts` (core vs desktop, desktop-only broadcast list); the daemon applies it in `AgentdServer.broadcast`
- agentd feature slices (settings, package, pi-oauth, hub, core-settings): `agentd/src/features/<slice>/{schema,handlers}.ts` plus the services that slice owns; `core-settings` is the primary daemon's store for settings it owns (docs/multi-platform-plan.md section 5.3); `agentd/src/features/slice-contract.ts` holds the registry types. Each slice's schemas are spread back into `protocol.ts`, so the wire protocol is unchanged. Conventions and the co-change measurement are in `ARCHITECTURE.md` §12.1; `reloadPlugins` deliberately stays in `server.ts`
- agentd session lifecycle/orchestration: `agentd/src/session-supervisor.ts` (Pickle sessions), `agentd/src/application/main-agent-coordinator.ts` (always-on main agent: handle lifecycle, turn/interrupt guards, idle compaction, Pickle completion delivery), `agentd/src/session-store.ts`
- Main-agent conversation memory (main compaction with the bundled vcc-ko summarizer whatever the user installed, the memo a new main session starts with after a restart or tool switch, and the `conversation_history` tool that searches every main session file): `agentd/src/runtime/vcc/main-compaction.ts` (see `agentd/src/runtime/vcc/PROVENANCE.md`), `agentd/src/runtime/main-conversation-history-tool.ts`, `agentd/src/domain/main-conversation-text.ts`, `buildMainAgentRolloverSummary` in `agentd/src/domain/main-agent-policy.ts`, `rolloverMainAgentForRestart` in `agentd/src/application/main-agent-coordinator.ts`
- Backend message journal / source mapping: `agentd/src/session-message-builder.ts`, `agentd/src/domain/log-prefixes.ts`
- Tool categorizer/activity counts: `agentd/src/domain/tool-categorizer.ts`, `agentd/src/domain/tool-activity.ts`
- Session policy helpers (user bash format, slash commands, pi session files, handoff pin, main-agent limits): `agentd/src/domain/user-bash-format.ts`, `agentd/src/domain/slash-commands.ts`, `agentd/src/domain/pi-session-files.ts`, `agentd/src/domain/pickle-handoff-context.ts`, `agentd/src/domain/main-agent-policy.ts`, `agentd/src/domain/queue-policy.ts`
- agentd prompt/context construction: `agentd/src/prompt-builder.ts`, `contracts/prompts/`, `contracts/context/`
- Main-agent standing rules (Picky CLI, visual overlay DSL, TTS reply style): `agentd/src/domain/picky-runtime-contract.ts`, attached to Pi's system prompt every turn by `agentd/src/runtime/picky-runtime-contract-extension.ts` and wired in `agentd/src/bootstrap.ts`. Never move these back into `buildMainAgentBootstrapPair`: anything in a transcript message is dropped the first time Pi compacts the session.
- Pi SDK runtime adapter: `agentd/src/runtime/pi-sdk-runtime.ts`, `agentd/src/runtime/types.ts`, `agentd/src/runtime/mock-runtime.ts`
- Picky CLI / main-agent delegation: `agentd/src/cli.ts`, `agentd/src/application/internal-picky-cli.ts`, `agentd/src/server.ts`
- Memory cleanup ("dreaming": while Picky is quiet, the primary daemon rereads recent conversations with the Memory Layer memories, applies verified secret redactions and exact-duplicate merges, and leaves other changes for review on the Hub Memory page): `docs/memory-dreaming.md` (archived-Pickle source decisions: `docs/memory-dreaming-archive-plan.md`), `agentd/src/features/memory-dreaming/` (review principles and auto-apply checks in `principles.ts`, archived Pickles in `archive-sources.ts`), `agentd/src/runtime/vcc/` (bundled vcc-ko summarizer, see its `PROVENANCE.md`), `Picky/Hub/Pages/PickyHubMemoryPage.swift`, `Picky/Hub/Plugins/Memory/PickyHubMemoryDreaming*.swift`
- Service connections (Hub > Integrations, above the MCP servers: Notion through Pi's MCP sign-in, Google Workspace through Picky's own OAuth broker and REST tools; tokens in the macOS Keychain; Gmail tools ask first only when the user turns on Hub's Gmail confirmation, off by default): `docs/connectors.md`, `agentd/src/features/connectors/`, `agentd/src/runtime/picky-connectors-extension.ts`, `agentd/src/platform/keychain.ts`, `contracts/protocol/*connector*`, `Picky/Hub/Plugins/PickyHubConnectors*.swift`, `Picky/Hub/Pages/PickyHubIntegrationsPage.swift`, `Picky/Protocol/PickyAgentConnectorProtocol.swift`
- Alarms (`picky alarm-*`, rung on the Host's clock without a model turn and kept in the Host's `picky.db`; the primary's old `Core/alarms.json` is taken over once; shown inside the dock until dismissed, or as a corner card while every dock is hidden or minimized): `agentd/src/features/alarms/` (service and wire schema), `agentd/src/host/alarm-storage.ts`, `agentd/src/host/session-relay-alarms.ts`, `agentd/src/cli/alarm-time.ts`, `Picky/Alarms/`, `Picky/HUD/Dock/PickyHUDDockAlarmViews.swift`, `Picky/HUD/Toast/PickyHUDAlarmPanel.swift`, `Picky/HUD/Toast/PickyHUDNoticePanelsController.swift`
- Mailbox (우편함, Inbox; `inbox_post` and `inbox` agent tools, `picky inbox-*`; items Picky and Pickles leave for the user, usually scheduled to arrive later, delivered on the Host's clock with no model turn): plan and decisions in `docs/inbox-plan.md`. Host side: `agentd/src/host/picky-db.ts` (the Host's SQLite file, versioned migrations), `agentd/src/host/inbox-*.ts` (store, policy, service, protocol, agent requests), `agentd/src/host/session-relay-inbox.ts`; shared shapes in `agentd/src/domain/inbox.ts`; agent tools in `agentd/src/runtime/picky-inbox-extension.ts` reaching the Host through `agentd/src/application/inbox-access.ts` and `agentd/src/features/inbox-requests/`; CLI in `agentd/src/cli/inbox-cli.ts`
- Meeting mode (회의 기록: the Mac records a meeting's system sound and microphone, transcribes it, and the primary writes notes and action items the user can hand to Pickles; the Host keeps the meetings and its rules, the app is the Host's worker): plan in `docs/meeting-mode-plan.md`, units and engine contract in `docs/meeting-mode-implementation.md`. Host side: `agentd/src/domain/meeting.ts` and `agentd/src/host/meeting-protocol.ts` (shared contract), `agentd/src/domain/meeting-reference.ts` (the `picky://meeting/<id>[?t=mm:ss]` link every meeting command accepts; the app side is `PickyDeepLink.meetingURL`), `agentd/src/host/meeting-*.ts` (store, folders, policy, service, summary link), `agentd/src/host/session-relay-meetings.ts`, tables in `agentd/src/host/picky-db.ts`; CLI `agentd/src/cli/meeting-cli.ts` (`picky meeting-*`); the primary's summary turn in `agentd/src/features/meeting-notes/`. App side: `Picky/Protocol/PickyMeetingProtocol.swift`, `Picky/Meetings/Store/` (store, worker handler protocol), `Picky/Meetings/Capture/` and `Picky/Meetings/Transcription/` (engines), `Picky/Meetings/PickyMeetingCoordinator.swift` (carries out the Host's capture, transcription, and recovery requests and reports back), `Picky/Meetings/PickyMeetingPresentationBuilder.swift` and `PickyMeetingHUDController.swift` (what the dock and card show, and their commands), `Picky/HUD/Meetings/` and `Picky/HUD/Dock/PickyHUDDockMeetingViews.swift` (card, hand-off window, dock row), `Picky/Hub/Meetings/` (Hub page). `contracts/meetings/` holds the message fixtures
- Pickle interactive input bridge: `agentd/src/runtime/ask-user-question-tool.ts`, `agentd/src/runtime/extension-ui-bridge.ts`
- Main-agent Tasks and Pickle delegation decisions (direct answer / Task / Pickle routing, built-in Task engine and RPC workers, app and remote control): `docs/picky-task-routing-plan.md` (section 13 records the implementation), `agentd/src/runtime/task/` (ported engine, see its `PROVENANCE.md`), `agentd/src/application/main-task-service.ts`, `agentd/src/application/main-task-completion-delivery.ts`, `agentd/src/runtime/main-task-tools.ts`, `agentd/src/features/main-tasks/`
- Pi SDK adapters (tools, extension UI, OAuth, package manager, RPC runner): `agentd/src/runtime/`. Only `runtime/` and `bootstrap.ts` may import `@earendil-works/*`; application code depends on `agentd/src/runtime/types.ts` (guard-enforced)
- Pi session sync: `agentd/src/application/pi-session-syncer.ts`
- MCP servers (Pi built-in MCP, per-server `pickyScope`, Hub management on the Integrations page; the add dialog asks the main agent, whose `manage_mcp_servers` tool proposes an entry the user reviews, fills secrets into, and applies, and the edit dialog replaces one entry with secrets masked): `agentd/src/runtime/picky-mcp.ts`, `agentd/src/runtime/mcp-server-admin.ts`, `agentd/src/application/mcp-server-proposals.ts`, `agentd/src/domain/mcp-server-config.ts` (masking), `agentd/src/runtime/mcp-server-config-tool.ts`, `agentd/src/features/hub/mcp-server-hub.ts`, `Picky/Hub/Plugins/PickyHubMcpServers*.swift`, `Picky/Hub/Plugins/PickyHubMcpServerDialogs.swift`, `Picky/Hub/Plugins/PickyMcpServerEditorDraft.swift`, `Picky/Hub/Plugins/PickyMcpServerClient.swift`
- Artifacts/reports/changed files: `agentd/src/artifact-store.ts`, `agentd/src/domain/`, `Picky/HUD/Artifacts/` (`PickyArtifactReporter.swift`, `PickyReportViewer.swift`)
- Pi extension handoff command: `pi-extensions/picky-handoff/`
- picky.day blog posts (persona, first-person voice, claim limits, competitor captures): `.agents/skills/picky-blog/SKILL.md`, then `picky-day/README.md` "Writing a blog post"
- Official website `https://picky.day` (Astro + Starlight static site on an assets-only Cloudflare Worker, own pnpm root; production with `cf deploy`; Cloudflare previews stay disabled because their `*.picky.day` wildcard captures `dl.picky.day`): `picky-day/`, `picky-day/README.md`, and `runbook/picky-day.md` for content edits, deploys, and SEO upkeep (run `pnpm check` after a build). Its user manual and guides are generated at build time from `docs/user-manual.md` and `Picky/Resources/hub-guides.json`, so edits there are published on the next deploy. Download files live on `dl.picky.day` (R2), not in this site; distribution state is in `docs/private-distribution-migration.md`
- Optional account backend (Google sign-in and self-service account management, deployed at `https://api.picky.day`, not yet connected to the Mac app or PWA): `picky-backend/`, an independent pnpm root with Workers, Better Auth, and D1. Start with `picky-backend/README.md`, which holds the redeploy procedure (personal Cloudflare account only). The Google OAuth app is in production with verified branding; changing its name, domains, or privacy link requires re-verification, and `picky-day/src/content/docs/privacy.md` (plus `ko/`) must stay in sync with what the backend stores. Do not enable billing or wire clients without an explicit request. The planned (not built) opt-in in-app analytics, Google-sign-in AI usage tiers, and Picky-managed phone relay, with the policy lines each one changes when it ships, are in `docs/account-services-plan.md`.
- Remote phone access through a PWA: `docs/remote-pwa-plan.md` holds the decisions, security layers, UX parity rules, phase pass criteria, and open device checks; `docs/remote-pwa-implementation.md` describes the gateway (`agentd/src/gateway/`), the PWA (`agentd/web/`), and the Swift hub (`Picky/Remote/`, Hub page `Picky/Hub/Pages/PickyHubRemotePage.swift`)
- Developer-only live input/state debugging: `.agents/skills/picky-debug/SKILL.md`, `docs/picky-debug.md`, `scripts/picky-debug`, `Picky/Debug/`, `agentd/src/features/debug/`. This CLI is for development diagnostics, not product workflows; do not add it to the bundled skills, automatic CLI installation, or main-agent PATH.
- HUD perf instrumentation / profiling playbook: `Picky/Feedback/PickyPerf.swift`, `docs/perf-profiling.md` (use this before guessing at HUD lag root causes)
- Swift Concurrency guidelines (MainActor-first, measure before optimizing, GCD migration): `docs/swift-concurrency.md` (follow this when adding/refactoring async Swift code)
- Third-party dependencies, vendored copies, ports, bundled binaries, and studied reference projects (what each is used for, where it is pinned, what upstream changes to watch for): `third-party/watchlist.json` and `third-party/README.md`, kept in sync by `scripts/check-third-party-watchlist.js` (a pre-push step). Update the entry in the same change that adds, vendors, ports, or bumps something. Licenses stay in `THIRD_PARTY_NOTICES.md`
- Refactoring principles and safety gates: `docs/refactoring-principles.md` (follow this before structural splits; establish characterization coverage first, reusing existing tests where sufficient, extract pure policies before splitting facades, keep line-count checks warning-first, and preserve the Picky neutral-context / Pi-intent boundary)
- Multi-platform readiness (hexagonal core target, staged plan and its status, macOS coupling ratchets, Linux agentd check): `docs/multi-platform-plan.md`, `scripts/architecture-rules/platform-coupling.js`, `agentd/src/platform/`, `scripts/check-agentd-linux.sh`. Steps 0 to 2 are done (section 5 records step 1's sub-steps; section 6 holds the step 2 design, its decisions, its progress, and the extra-hop latency measurement). Each later step starts only when the user asks for it
- Tests for Swift UI/session/voice: `PickyTests/PickySessionViewModelTests.swift`, `PickyTests/PickyCompanionManagerTests.swift`, `PickyTests/PickyAgentClientTests.swift`
- Tests for agentd/session/runtime: `agentd/src/*.test.ts`, especially `session-supervisor.test.ts`, `runtime/pi-sdk-runtime.test.ts`
- Bulk test audit / removing unnecessary tests (searcher -> reviewer -> worker pipeline): `.agents/skills/picky-test-audit/SKILL.md`; the per-case judgment criteria live in `.agents/skills/test-writing-guidelines/references/unnecessary-test-audit.md`

## Fast investigation workflow

1. Use the code navigation index above to pick likely files.
2. Run `rg -n "exact term|symbol|UI label" <likely paths>` before opening large files.
3. For Swift UI behavior, check both the View and `PickySessionViewModel`/store that backs it.
4. For voice behavior, check the hotkey snapshot moment in `CompanionManager` and the routing method that sends `followUp` vs `submit`.
5. For daemon behavior, trace `server.ts -> session-supervisor.ts -> runtime/* -> prompt-builder.ts`.
6. Before editing, run `git status --short` and protect unrelated user changes.
7. For daemon debugging, check `~/Library/Application Support/Picky/Logs/agentd.stdout.log` and `agentd.stderr.log`; launcher lifecycle messages are printed to the app console with `Picky agentd launcher`.
8. When an issue matches a known operational procedure, follow the runbooks under `runbook/` first: `runbook/log-debugging.md` (session hang/crash log investigation). When the user asks to release ("release" / "릴리즈"), follow `runbook/release.md` end-to-end without extra confirmation. New release tags use `X.Y.Z-beta.N` for beta and plain `X.Y.Z` for stable; historical plain-number beta and `*-stable` tags remain untouched. Pick the next version by the bump rule in `runbook/release.md` section 2: compatibility impact bumps minor, any `feat:` bumps patch, otherwise bump only `beta.N`.
9. Releases are built, notarized, and published locally by `scripts/release-local.sh` (see `runbook/release.md`). For stable tags the script runs the UI gate in a local VM after the build and publishes nothing until it passes (beta and alpha tags skip it); `--github-ui-gate` runs the on-demand `isolated-ui-tests.yml` on GitHub instead, only when the user asks for GitHub. When editing the script, keep its split: build/package source comes from the release tag in the dedicated release worktree, while release-policy helpers and their tests come from the current checkout.
10. For routing/state bugs, trace the value through every boundary to the persisted and rendered result; do not stop at the first plausible UI cause. Verify the exact production event path (for example, v1 vs v2) and test the final invariant, not only intermediate callbacks.

## Build, test, package

Choose commands for the affected surface; this is a reference, not a checklist. Install dependencies only when missing or changed. Apply the Xcode toolchain and shared DerivedData settings below to every agent-driven Xcode command.

```bash
xcodebuild -project Picky.xcodeproj -scheme Picky -destination "platform=macOS,arch=$(uname -m)" build
xcodebuild -project Picky.xcodeproj -scheme Picky -destination "platform=macOS,arch=$(uname -m)" test
cd agentd && pnpm install
cd agentd && pnpm run test:ci
cd agentd && pnpm run build
./scripts/package-signed-app.sh
```

Use targeted tests while iterating, for example:

```bash
xcodebuild -project Picky.xcodeproj -scheme Picky -destination "platform=macOS,arch=$(uname -m)" test -only-testing:PickyTests/PickyCompanionManagerTests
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

Build with **Xcode 27.1** (`/Applications/Xcode.app`, build 27A9275, Swift 6.4). Releases and the GitHub UI gate require that exact build; local scripts accept Swift 6.4 or newer. `scripts/lib/pinned-toolchain.sh` holds the pin. Xcode 26.x miscompiles the implicit isolated `deinit` that `SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor` produces (Release crashes `swift-frontend`, Debug builds die with `SIGBUS`), and Xcode 16.x cannot parse the explicit `isolated deinit`/`nonisolated deinit` the sources use. If `xcode-select -p` points elsewhere, prefix commands with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` rather than changing the global setting. Xcode 27 needs its Metal toolchain once (`xcodebuild -downloadComponent MetalToolchain`). History is in `docs/known-issues/xcode-26-3-isolated-deinit.md`. Use a toolchain-specific `-derivedDataPath` when comparing Xcode versions; reusing one across versions fails to link, so clean the shared path with the new Xcode after a toolchain change.

Agent-driven `xcodebuild` runs use `-derivedDataPath "$HOME/Library/Caches/Picky/AgentDD"` and **reuse that one path across runs**. Staying out of Xcode's default DerivedData avoids build-DB lock collisions with a developer's GUI builds, and reusing a single path keeps rebuilds incremental. A fresh `mktemp` directory per run costs a full cold build instead (roughly 10 minutes and 2 GB every time), which is why per-run isolation is not the default.

The shared cache must stay outside `/tmp` (including its `/private/tmp` alias). macOS `tmp_cleaner(8)` runs daily; this machine's `/usr/libexec/tmp_cleaner` deletes individual files whose access, modification, and change times are all older than three days. This can leave build records referring to missing `.pcm` files. On 2026-10-16, shared-cache builds failed with missing Foundation modules and recovered only after DerivedData regeneration; the exact deleting process was not captured. Keep `PICKY_DERIVED_DATA_PATH` overrides consistent across build and render scripts. Do not copy or move old DerivedData into the new path: module caches contain absolute paths. Build fresh there. The legacy `/private/tmp/PickyAgentDD` is not used by default and must only be unregistered and removed manually after checking that no build owns it.

Switch to a unique path (`mktemp -d /private/tmp/Picky<purpose>DD.XXXXXX`) only when the shared agent path is actually unavailable. Inspect active `xcodebuild` commands and their DerivedData paths first; a positive `pgrep -x xcodebuild` result alone does not establish contention on `~/Library/Caches/Picky/AgentDD`. If that shared path is busy, prefer a bounded wait when practical; use a unique path when waiting would block the requested work or after a confirmed build-DB lock collision. Never run concurrent jobs against the same DerivedData path. Keep the `Picky` prefix and `/private/tmp` root so `scripts/prune-build-artifacts.sh` can recover the path later.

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

Expected: `picky-host listening on 127.0.0.1:17631`, then the primary's `picky-agentd listening on 127.0.0.1:<random port>`; quitting the app closes the Host, its daemons, and the port.

## Implementation guidance

- Prefer small, focused changes. Add/update nearby tests only when they protect a meaningful behavior gap, following Behavior-focused validation above.
- When moving Pi features into Picky's bundled runtime, compare the original documentation and implementation for execution triggers, process ownership, behavior after app/session exit, and restart/resume conditions. Record which contracts are preserved, changed, or excluded; do not silently reduce agreed behavior. Separate unverified lifecycle behavior from completed work in the final report. This comparison does not authorize quitting or restarting the user's running app.
- Do not use `@AppStorage` in `Picky/` (guard-enforced) and do not persist keystroke-rate state per keystroke. Typing must re-render only the composer; see "Contract: typing re-renders only the composer" in `docs/perf-profiling.md`.
- Do not install a global `NSEvent` monitor whose mask includes `.mouseMoved` in `Picky/` (guard-enforced). While Picky is inactive it delays or drops `NSTrackingArea` hover for every Picky window; observe pointer movement with `PickyHUDPointerMovementTap`. Verify pointer-routing changes with Picky inactive as well as frontmost; see the 2026-10 dock hover case in `docs/perf-profiling.md`.
- Do not use the system time field or stepper in `Picky/` (guard-enforced): no `DatePicker` with `.hourAndMinute`, no `.stepperField`/`.field`/`.compact` style, no `NSDatePicker`, and no `DatePicker` left on its default style. It draws a bare box and a loose stepper beside Picky's controls. Offer times as a menu of choices drawn with Picky's own controls (`PickyHubMeetingTimeEditor`, `PickyCustomSendTimeView`); a `DatePicker` may only show `.graphical` for a day.
- Do not call `repeatForever` outside `Picky/PickyRepeatingPulse.swift` (guard-enforced). It replays layout shifts forever; use `.pickyRepeatingPulse` for looping fades and a `TimelineView(.animation)` clock for looping motion.
- Do not add cursor rects (`addCursorRect`, `resetCursorRects`) outside `Picky/App/PickyCursorOwningView.swift` (guard-enforced). Inside SwiftUI, `NSHostingView` answers `cursorUpdate` with the arrow, so a cursor rect alone shows its cursor for a moment and then loses it; subclass `PickyCursorOwningView` and set `defaultCursor` or `cursorOverride`.
- End every dashed `.stroke`/`.strokeBorder` modifier chain with `.allowsHitTesting(false)` (guard-enforced). Each dash otherwise becomes a piece of the hit shape, and windows with a full-size content view (Hub, report and tool-history viewers) union those pieces into their drag region on every scroll frame; the Hub calendar's dashed chips stalled scrolling (2026-11 case in `docs/perf-profiling.md`).
- Do not assert on OCR of rendered images in `PickyTests` (`VNRecognizeTextRequest`, `import Vision`; guard-enforced). Vision reads the same offscreen render differently between runs, so such tests fail at random. Assert on presentation values, real view geometry, or localization keys; keep render galleries for human review.
- Keep context packets neutral: transcript, app/window, browser URL/title/selection, screenshots, cwd, selected session.
- Follow-up routing must be explicit and predictable; avoid surprising session capture.
- Extension UI and confirmation flows should remain visible in the HUD, not hidden in logs.
- Before any commit, read `.agents/skills/picky-commit/SKILL.md`. It is the single source for commit scope, message format (including the required origin paragraph), hooks, and temp-worktree commits; do not restate those rules elsewhere.
