# Picky Current Architecture

_Last updated: 2026-12-11_

## 1. Product shape

Picky helps people delegate work from the Mac app they are already using and keep going while longer tasks run. Voice or text requests can include the relevant screen context, reducing the effort needed to explain the work. Users can follow progress, inspect results, give direction, and stop work without managing the underlying sessions themselves.

The implementation is a local-first macOS command center for Pi sessions. It is not a generic chat app and it should not become a workflow router. The app captures neutral desktop context, sends it to local Pi through `picky-agentd`, and renders long-running Pickles in the Picky dock.

The Mac app and optional phone PWA are two control surfaces for the same local sessions. The Mac provides desktop context and local process lifecycle; the phone lets the user follow and direct work remotely. Neither the browser nor the gateway becomes an agent runtime, and remote access does not move execution to a Picky-operated backend.

Core principle:

```text
Picky captures context and manages session UX.
Pi interprets intent and chooses skills, extensions, MCPs, and tools.
```

## 2. Non-negotiable rules

- Do not hard-code task routing in Picky. Pi's main model decides whether to answer directly, run a Task, or ask before delegating to a Pickle (`docs/picky-task-routing-plan.md`); agentd only checks approval, target, scope, and duplicate runs. No URL/app-name or keyword rules such as "Sentry URL => Sentry flow". Matching a URL to pick an artifact badge is presentation, not routing.
- Reuse Pi's own skills, extension loading, and MCP client instead of reimplementing them. Tool behavior Picky does own (the built-in Task engine, service connectors, the MCP `pickyScope` key, Picky CLI tools) lives in agentd's runtime and feature slices with its policy documented there (`agentd/src/runtime/task/PROVENANCE.md`, `docs/connectors.md`, `agentd/src/runtime/picky-mcp.ts`). The Swift app adds no tool-selection logic.
- Keep local-first behavior. An optional Picky-operated account backend is allowed, but login and backend availability must not gate local use. Agent/tool execution and original session/file storage stay on the Mac. Settings backup, paid inference/billing, and managed remote access require separate implementation; the authentication foundation does not add them. No remote analytics or mandatory remote STT/TTS. Remote access stays opt-in and requires device authorization, not just a Google session. The current remote path still uses the user's network connection and locally paired devices. See `docs/remote-pwa-plan.md` and `picky-backend/README.md`.
- Long-running agents are first-class: multiple sessions, statuses, tool activity, logs, follow-up, abort, notifications, artifacts, persistence/reconnect.
- Do not restart the running Picky app unless the user explicitly asks.
- Do not change Xcode project defaults to always sign. Use `./scripts/package-signed-app.sh` when a signed local app bundle is needed.

## 3. Runtime architecture

```text
Picky.app (SwiftUI/AppKit)
  - menu bar app, push-to-talk, context capture, HUD, settings
  - WebSocket client + Host launcher (or attaches to a background Host)
        |
        | local WebSocket protocol, default 127.0.0.1:17631
        v
Host (agentd/src/host, Node/TypeScript, no Pi SDK)
  - starts, records, and adopts the daemons; relays them as one daemon
        |
        | one WebSocket link per daemon, random ports
        v
picky-agentd (Node/TypeScript): the primary and one child per manual Pickle
  - command/event transport, session supervision, Pi SDK runtime adapter
  - main-agent Tasks with Picky-owned RPC workers
  - metadata, artifacts, reports, extension UI bridge
        |
        | Pi SDK runtime
        v
local Pi environment
  - ~/.pi/agent settings, skills, extensions, MCP bridge, tools, memory
```

`picky-agentd` runs under the Host, which runs in one of two lifetimes ([Host background mode](docs/host-background-mode.md)). In `appChild` the Host is the app's child and ends with the app. In `background`, the default for an installed release build, the LaunchAgent `com.jonghakseo.picky.host` runs it and the app attaches to it; Pickles, the main agent, and Tasks keep running after the app quits. The Host owns the fixed port. The primary daemon owns the main agent and its Task service. Each Task runs in a Picky-owned RPC worker using the bundled Pi CLI; it is not a Pickle or a separate daemon. Each manual Pickle can additionally run in its own child daemon bound to the Pickle's cwd. The Host decides which daemon owns each session and sends every command to it (`agentd/src/host/session-directory.ts`, `command-routing.ts`); see `docs/per-pickle-daemon-topology.md`. The Host writes connection info with its own endpoint under Picky app support (`agentd/src/host/connection-file.ts`) so Pi extensions and the CLI can discover it; a primary no Host started writes it itself.

### Optional remote control surface

```text
Phone PWA
  -> user's Tailscale Serve or Cloudflare Tunnel
  -> local gateway
       -> Host session endpoint: session projections and session commands, relayed to the primary and child agentd
       -> Picky.app remote hub: app-owned actions and desktop metadata
```

The gateway runs only when remote access is enabled. With a background Host (the release default) the Host starts the gateway and the temporary Cloudflare tunnel, so Pickles and the main conversation stay reachable from the phone after the app quits; with an `appChild` Host the app starts them. Only app-owned actions such as dictation and pairing wait for the app. The gateway serves the PWA, authenticates paired devices, routes commands, and publishes session updates. It is the network-facing boundary, not the owner of agent execution. The Host owns daemon lifecycle and the app owns desktop integration; Pi still interprets requests and performs work.

Remote access is optional. Turning it off leaves local Picky use intact. The PWA and gateway ship with the Mac app rather than as an independently operated web service. Product decisions and detailed contracts live in [the remote plan](docs/remote-pwa-plan.md) and [implementation guide](docs/remote-pwa-implementation.md).

### Optional account backend foundation

`picky-backend/` is a separate pnpm project for a Cloudflare Workers API, Better Auth Google OAuth, and D1 authentication storage. It does not import the Pi runtime or own agent sessions. Its configuration and integration contract live in [the backend README](picky-backend/README.md).

The Worker runs at `https://api.picky.day` with Google sign-in and self-service account management (sessions per device, sign-out of other devices, account deletion). It is not connected to the Mac app or the PWA. Their login UI, native token handoff, and remote-device authorization remain outside this foundation. Backend authentication stores identity and login sessions only; settings backup, model billing, and a managed tunnel proxy are not implemented. The Google OAuth app is in production with verified branding, the `picky.day` privacy notice describes the account data, and a daily cron deletes expired auth rows. A billing-plan change needs a separate decision.

## 4. Main data flows

### New voice/text task

1. User invokes Picky by a configurable push-to-talk shortcut or quick-input shortcut. Defaults are `Control+Option` for voice and double-tap `Control` for text entry.
2. `Picky.app` captures transcript, active app/window, browser context, selected text, screenshots, cwd, and optional selected session.
3. App sends `routeTask`/`createTask` to `picky-agentd`.
4. Main-agent input reaches the always-on Picky runtime. Its [runtime contract](agentd/src/domain/picky-runtime-contract.ts) distinguishes direct answers, background Tasks, and Pickles. Everyday multi-step work runs as a Task. Before changing maintained product code, the main agent asks whether to hand it to a Pickle; declining runs it as an approved Task, while closing the question leaves it pending. An explicit Pickle request creates one without asking again.
5. `MainTaskService` owns Task workers, persisted records, delegation decisions, and stop/resume. A validated `task_report` for the active revision completes a Task; a normal worker reply or process exit does not. Results return to the main conversation through `MainTaskCompletionDelivery`.
6. Pickles run through the Pi SDK and expose their own conversation and lifecycle. Daemon events project Task and Pickle state into the Mac and phone UI. See [Task routing and implementation](docs/picky-task-routing-plan.md) and [Task engine provenance](agentd/src/runtime/task/PROVENANCE.md).

### Follow-up

- Text follow-up from a HUD card sends `followUp(sessionId, text)`.
- Voice follow-up uses an explicit target snapshot at hotkey press time: the armed input target if one is set, otherwise the main agent. The pointer position and card hover are ignored.
- Per-Pickle voice input is the composer microphone button (`PickyComposerDictationController`). It reuses the dictation engine but appends the transcript to that composer's draft instead of dispatching a turn.
- Follow-up context source is `voice-follow-up` or `text-follow-up` when a session target is known.

### Phone interaction

- The gateway reads session projections from the owning daemons and routes session commands back to them. The PWA renders that state rather than maintaining a second authoritative session store.
- While the app is connected, app-owned actions, including Pickle creation, main-agent input, archive, and dictation, pass through the remote hub. With the app closed, a gateway the background Host started sends main-agent input through the Host to the primary daemon, and dictation waits for the app. Unread is a session field the owning daemon keeps, so the phone reads and clears it there. Either way the Host creates the new Pickle's child daemon (`agentd/src/host/pickle-creator.ts`); see [the remote implementation guide](docs/remote-pwa-implementation.md) section 2.5.
- Remote input does not implicitly capture the Mac screen, select a Mac conversation, speak a reply, show a cursor bubble, or open a system permission prompt. These desktop effects are separate from controlling the session.
- The phone follows the same meaning for session status, questions, follow-up, steering, and stopping, with touch controls in place of desktop interactions. Screen capture and the embedded terminal remain Mac surfaces.

### Extension UI

Pi extension UI requests are surfaced as native HUD input. A session enters `waiting_for_input`, stores the pending request, and resumes after the app sends `answerExtensionUi`.

### Artifacts

Terminal/completed sessions materialize durable artifacts: final answer/report markdown, PR URLs, changed files, logs, screenshots, and opened artifact paths.

## 5. Picky.app responsibility map

Current Swift source is intentionally partially decomposed. Some large root files remain until a split clearly reduces complexity.

```text
Picky/
  PickyApp.swift                         app entry and lifecycle
  AppBundleConfiguration.swift           bundle/config helpers
  DesignSystem.swift                     DS tokens, styles, view helpers (deferred split)
  PickyAgentClient.swift                 client protocol + WebSocket/stub pieces (deferred split)
  PickyAgentClientRouter.swift           per-Pickle daemon client routing
  PickyAgentDaemonLauncher.swift         child-process daemon launch/stop
  PickyHostChildReleaser.swift           asks the Host to release a Pickle's child daemon
  PickyAdvancedContext.swift             browser/window/selection providers
  BuddyDictationManager.swift            audio capture + transcription lifecycle
  PickySessionViewModel.swift            HUD session state facade (deferred rename/split)
  PickyAskUserQuestionForm.swift         extension UI form rendering

  Protocol/                              Codable app-daemon protocol models and codecs
    PickyAgentProtocol.swift             core command/event envelope and version
    PickyAgentProtocolCodec.swift        shared encode/decode helpers
    Picky*Protocol.swift                 projection, async task, package, MCP, CLI, narration, settings

  App/
    PickyStatusItemController.swift      menu bar status item and menu (the Hub window replaced the old panel)
    PickyAnalytics.swift                 local logging/analytics shim
    PickyExtensionInstaller.swift        opt-in bundled Pi extension installer
    PickySkillInstaller.swift            opt-in bundled Picky skill installer
    WindowPositionManager.swift          accessibility/window positioning helpers
    Settings/                            settings model/store/view model/view

  Shortcuts/                             shortcut specs, capture recorder, settings rows
  QuickInput/                            quick text input panel and double-tap detector
  Interaction/                           interaction state/effects/reducer/runtime/journal
  MainAgent/                             main-agent identity, transcript, Task and delegation state
  Debug/                                 development-only app input/state diagnostics
  UsageLimits/                           provider usage-limit state and presentation
  Remote/                                gateway lifecycle, remote hub, app-owned action adapters
  Localization/                          locale manager and localized string helpers
  Feedback/                              feedback capture and HUD perf instrumentation
  Updates/                               Sparkle update controller and UI
  Watchdog/                              crash watchdog and its alert helper target
  Domain/                                notification routing and terminal attachment policies

  Context/
    PickyContextPacket.swift             context packet Codable model
    PickyContextPacketAssembler.swift    neutral context assembly
    PickyAppSupport.swift                app-support paths and screenshot storage
    PickyVoiceContextCaptureCoordinator.swift
    CompanionScreenCaptureUtility.swift

  Companion/                             voice pipeline only (settings UI moved to Hub/Settings)
    CompanionManager.swift               voice pipeline orchestration and event presentation
    CompanionManager+*.swift             voice/event lifecycle extensions (one folder; state owners split out)
    CompanionVoicePolicies.swift         pure voice routing/eligibility policy
    PickyVoice*.swift                    voice input target and transcript routing policy
    PickyPermissionMonitor.swift         mic/speech/accessibility permission observation
    Dictation/                           shortcut, transcription provider, permissions, audio conversion
    Input/                               IME-aware AppKit text view shared by composers
    AzureOpenAI/                         Azure STT/TTS provider and Keychain config
    ElevenLabs/                          ElevenLabs TTS provider
    OpenAI/                              OpenAI STT/TTS provider
    Speech/                              macOS speech playback abstractions

  Hub/
    PickyHubRootView.swift               Hub window shell and navigation
    Pages/                               dashboard, settings, plugins, conversation pages
    Components/                          shared Hub controls and modals
    Settings/                            settings/prerequisite/cron/main-agent settings UI
    Plugins/                             curated plugin catalog, MCP server admin
    Statistics/, Guides/                 supporting Hub surfaces

  HUD/
    PickyHUDOverlayManager.swift         NSPanel overlay lifecycle and sizing
    PickyHUDLayoutPolicy.swift           pure HUD layout/animation policy
    PickyHUDView.swift                   panel shell and session card composition
    PickyHUDPanel.swift, PickyHUDPlacement.swift, PickyHUDVisibilityStore.swift
                                         panel shell, placement, visibility
    Conversation/                        conversation card, composer, list, bubbles
    Dock/                                list dock rows, inline group sections, resize tab, drag-drop
    ToolHistory/                         tool activity rows, history viewer, result rendering
    Archive/                             archive action controller and undo toast
    Artifacts/                           report viewer, artifacts/changes views, diff preview
    Review/                              Git review window, file tree, syntax colors, comments
    Toast/                               toast and notice panels, including daemon health

  Overlay/
    OverlayWindow.swift                  overlay NSWindow
    OverlayWindowManager.swift           multi-display overlay lifecycle
    BlueCursorView.swift                 cursor/bubble SwiftUI rendering
    BubbleLayout.swift                   pure bubble layout calculations
    PickyCursorResponseBubbleView.swift  reply card that follows the cursor
    Pointer/                             pointer overlay coordinate validation/resolution

  Sessions/
    PickySessionSelectionStore.swift     selected/voice-target/archive stores
    PickySessionArchive.swift            archive helpers
    PickyTerminalOverlay.swift           shared SwiftTerm view/process adapters and resume command builder
    Dock/PickyDockLayout.swift           persisted dock layout model (groups, entries, colors)
    Projection/                          v2 session projection stores and bootstrap tracker
```

## 6. picky-agentd responsibility map

```text
agentd/src/
  index.ts                              Node version guard, PATH setup, and process entry
  main.ts                               startup, connection info, and signal shutdown
  bootstrap.ts                          runtime, main-agent Task service, and tool composition
  cli.ts, cli/                          Picky CLI commands and client helpers
  codegen/                              generated protocol contract tooling
  server.ts                             WebSocket transport + command dispatch
  protocol.ts                           zod protocol schemas and shared types
  auth.ts                               local auth/token helpers
  connection-info-store.ts              discovery file of a primary no Host started (host/connection-file.ts writes it otherwise)
  debug-cli.ts                          local input-state inspection and explicit debug controls
  session-supervisor.ts                 app-facing session facade
  session-store.ts                      persisted session metadata
  session-message-builder.ts            app-facing message journal/source mapping
  artifact-store.ts                     artifact persistence/opening
  session-log-append.ts                 bounded session-log appends
  prompt-builder.ts                     neutral task/follow-up/Picky/Pickle prompts
  task-router.ts                        mock conservative router for mock runtime
  local-log.ts                          daemon logging

  application/                          Pi-SDK-free orchestration (guard-enforced)
    internal-picky-cli.ts               Primary-only local CLI wrapper/PATH installation
    main-agent-coordinator.ts           always-on main agent lifecycle and reply guards
    main-task-service.ts                Task lifecycle, delegation decisions, retention, and controls
    main-task-completion-delivery.ts    Task result delivery into the main conversation
    usage-limits-service.ts             provider usage-limit query orchestration
    pointer-overlay-request.ts          validated Picky pointer overlay requests
    overlay-context-resolver.ts         overlay app/window context resolution
    pi-session-syncer.ts                Pi session JSONL/history sync helpers
    runtime-event-handler.ts            normalized runtime event state transitions
    artifact-materializer.ts            terminal artifacts/reports/PR extraction
    extension-ui-request-mapper.ts      pure request mapping
    pickle-terminal-waiter.ts           CLI --wait replies from projection commits

  host/                                 the Host process (no Pi SDK)
    main.ts, supervisor.ts, adoption.ts  starting, recording, and adopting the primary and Pickle children
    session-directory.ts, command-routing.ts  which daemon owns a session, and where each command goes
    child-lifecycle.ts, pickle-creator.ts  Pickle child lifecycle, creation, and idle release
    connection-file.ts                  agentd-connection.json with the Host's endpoint
    lifetime.ts, lifecycle-protocol.ts  app and background lifetimes, hostStatus/stopHost/retireHost
    picky-db.ts                         the Host's SQLite file: inbox, alarms, Vault, meetings
    inbox-*, alarm-*, vault-*, meeting-*  Host-owned services on picky.db
    dock-layout-*, pickle-folders-*     dock layout and Pickle folders, applied by the Host
    repository/                         git queries for the review window, HUD chip, and PR badge
    remote-access/                      gateway and tunnel a background Host starts

  features/                             schema/handler slices and narrow service ports (examples; more in AGENTS.md index)
    settings/, package/, pi-oauth/, hub/  original Hub-side pilot slices
    main-tasks/, usage-limits/           Task controls/settings and provider usage-limit requests
    core-settings/                       settings the primary daemon owns (docs/multi-platform-plan.md 5.3)
    debug/                               development-only app bridge

  gateway/                              separate remote server: pairing, transport, command routing
  platform/                             OS adapters: per-OS default folders (docs/multi-platform-plan.md)
  remote/                               phone/gateway and hub/gateway contracts

  domain/
    artifacts.ts                        artifact merge helpers
    changed-files.ts                    changed-file merge helpers
    pi-event-normalizer.ts              Pi event -> normalized event
    safe-truncate.ts                    bounded string truncation helpers
    session-status.ts                   terminal/status helpers
    session-summary.ts                  final answer/summary helpers
    session-title.ts                    title generation
    tool-activity.ts                    tool activity merge/summary helpers

  runtime/                              the only layer (with bootstrap.ts) that imports @earendil-works/*
    types.ts                            runtime handle interfaces and boundary types (RuntimeCustomTool)
    mock-runtime.ts                     UI/test mock runtime
    pi-sdk-runtime.ts                   Pi SDK adapter (deferred split)
    main-task-tools.ts                  main-agent Task and pickle_delegation tools
    task/                              built-in Task engine, RPC worker, tier model presets
    picky-runtime-contract-extension.ts  standing system-prompt rules on every main-agent turn
    ask-user-question-tool.ts           Pickle ask_user_question Pi tool
    user-guide-tool.ts                  read_picky_user_guide Pi tool
    extension-ui-bridge.ts              Pi ExtensionUIContext implementation
    pi-oauth-service.ts                 Pi model OAuth adapter
    package-operations.ts               Pi package manager adapter
    pi-extension-command-runner.ts      Pi RPC child runner
```

The development-only `picky-debug` uses the existing authenticated loopback protocol to inspect app state and trace audio/text input transitions. Its repository CLI and Pi skill are not installed onto the product runtime PATH or into bundled skills. Its `debugControl` app bridge routes explicit controls through production input paths; a bounded metadata-only daemon ring links input, context, and command IDs without exporting transcripts. See [debug CLI usage and measurement limits](docs/picky-debug.md).

The browser client lives in `web/phone/`. It renders the phone UI, reuses the TypeScript session projection reducer, and is bundled with the gateway in the app. Its presentation state is not a replacement for daemon session ownership.

`web/client-core/` is the Node process of the Windows client. It holds the one Host connection, folds the projection with the same reducer, and gives pages topics and commands (`src/page/protocol.ts`); a page never sees the Host's token.

`SessionSupervisor` remains the stable facade for app-visible operations: `load`, `list`, `get`, `route`, `create`, `followUp`, `steer`, `abort`, `answerExtensionUi`, and artifact/report materialization through the application-layer stores.

## 7. Protocol and state model

The app-daemon protocol is owned in both languages:

- Swift: `Picky/Protocol/PickyAgentProtocol.swift`
- TypeScript: `agentd/src/protocol.ts`
- Fixtures/contracts: `contracts/`

Protocol changes must update fixtures and both Swift/TypeScript tests in the same PR.

Remote access adds two boundaries without replacing the app-daemon protocol: PWA-to-gateway contracts in `agentd/src/remote/protocol.ts`, and hub-to-gateway contracts in `agentd/src/remote/hub-protocol.ts` with Swift models in `Picky/Remote/PickyRemoteProtocol.swift`. The gateway is a `core` daemon client. Keep transport-specific authentication and routing separate from the shared session model; see [remote contracts and data flow](docs/remote-pwa-implementation.md).

Each connection has a client profile, `core` or `desktop` (`agentd/src/domain/client-profile.ts`). Core is platform-neutral session control, which is all the `picky` CLI needs; desktop additionally owns overlay windows, cursor narration/TTS, and the embedded terminal. A client declares its profile in the optional `profile` field of `registerAppCapabilities`; a client that omits it is classified `desktop` when it registers an app bridge capability and `core` otherwise, and a client that never registers is `core`. The daemon drops events in `DESKTOP_ONLY_EVENT_TYPES` for core connections. Only `broadcast` is gated: unicast replies to a requesting socket always go through, so a CLI never loses the answer to its own command. A new event defaults to core until it is added to that set.

How a client folds a v2 projection stream into session state is pinned separately by `contracts/projection/conformance/`: ordered snapshot/transaction scenarios with the per-section state they must produce, including the `unavailable` vs loaded-but-empty distinction a flattened session card erases. The Swift storage reducer (`Picky/Sessions/PickyRegistrySessionProjectionStorage+V2.swift`) is normative; `agentd/src/domain/session-projection-reducer.ts` is the TypeScript reference a web client reuses instead of re-reading the protocol, and its test also asserts that `buildSessionProjectionMutations` round-trips through it. `PickyTests/ProjectionReducerConformanceTests.swift` runs the same scenarios through the production Swift decoder and storage reducer.

Session status values:

```text
queued -> running -> waiting_for_input -> running -> completed
                       |                 |-> failed
                       |-> blocked       |-> cancelled
```

`PickyAgentSession` includes id, title, status, cwd, timestamps, summary/final answer, logs, tool activity, artifacts, changed files, and pending extension UI request.

## 8. Prompting model

Picky prompts must be neutral. Include user request and captured context, then tell Pi to use available skills/extensions/MCPs/tools as appropriate. Do not name a workflow unless the user explicitly did.

Important prompt builders:

- `buildInitialTaskPrompt`: visible session without Picky routing.
- `buildMainAgentPrompt`: always-on Picky turn with neutral user input and context.
- `buildPicklePrompt`: delegated Pickle session.
- `buildFollowUpPrompt` and `buildSteerPrompt`: follow-up or steering with optional fresh context.
- `buildMainAgentPickleCompletionPrompt`: concise completion summary back to Picky.
- `buildMainAgentBootstrapPair`: one-time persona reference and previous-epoch memo, not standing runtime rules.

`agentd/src/domain/picky-runtime-contract.ts` owns the main agent's standing routing, CLI, visual-overlay, and reply rules. `runtime/picky-runtime-contract-extension.ts` supplies them on every turn as the `picky_main_agent` section of the system prompt. Picky adds to the prompt only as named sections (`runtime/picky-prompt-sections.ts`), never by returning a replaced prompt: Pi then keeps the head of every request unchanged and appends a changed section to the conversation, which keeps the provider's prompt cache. Keep these rules out of bootstrap transcript messages: compaction can remove those messages. Task input snapshots and worker instructions live under `agentd/src/runtime/task/`; the Task contract is maintained in Picky, not in the original extension package.

## 9. Persistence and file locations

Picky app support root stores daemon metadata, screenshots, artifacts, reports, logs, and session metadata under `~/Library/Application Support/Picky/`. The primary daemon's `main-tasks/` directory owns Task records across main-session compaction and replacement. Restart does not silently restart unfinished work; the user can explicitly resume a saved Task.

Pi session JSONL/history remains in normal Pi storage. Picky metadata points to Pi session files where available so the copied `pi --session ...` command, the card's Sync from Pi session action, or Pi itself can resume or inspect sessions.

## 10. Build, test, and packaging

Choose only the checks needed for the changed behavior. `AGENTS.md` (Validation) owns validation scope; [docs/build-and-test.md](docs/build-and-test.md) owns the pinned Xcode (27.1), shared DerivedData, test-launch failures, and desktop isolation. Before Xcode work, confirm no other agent build owns the shared path; do not run product suites for documentation-only changes.

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" build

# Full daemon validation when the change needs it; targeted tests come first.
pnpm --dir agentd run test:ci
pnpm --dir agentd run build
```

Targeted Swift test example:

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" \
  test -only-testing:PickyTests/PickyCompanionManagerTests
```

Signed local package:

```bash
./scripts/package-signed-app.sh
```

Runtime smoke for a packaged app requires explicit user permission to launch or restart Picky. Do not run this against an occupied default port or the user's active app/daemon. Prefer isolated daemon tests when permission has not been given.

```bash
PICKY_AGENTD_RUNTIME=mock PICKY_AGENTD_ROOT="$PWD/agentd" build/package/export/Picky.app/Contents/MacOS/Picky
```

Expected: `picky-host listening on 127.0.0.1:17631`, then the primary's `picky-agentd listening on 127.0.0.1:<random port>`; quitting the app closes the Host, its daemons, and the port. That holds because `PICKY_AGENTD_ROOT` makes this a development run, where the Host is the app's child. A release build in background mode (the default, [docs/host-background-mode.md](docs/host-background-mode.md)) leaves the Host, its daemons, and the port up after the app quits; **Quit and Stop Background Work** stops them.

## 11. Maintenance and refactoring rules

- Run `git status --short` before edits and protect unrelated user changes.
- Keep one responsibility per PR/change: do not mix UI restructuring, protocol changes, and runtime behavior changes.
- Add characterization tests immediately before the change that needs them, not broad speculative test suites.
- UI manual smoke requires user approval before launching/restarting Picky.
- Access-control widening (`private`/`fileprivate` to broader visibility) must be explicit and justified by the file boundary introduced.
- Do not promote nested Swift types to top-level without a separate API cleanup decision.
- Keep warning-only line-count checks non-blocking; urgent hotfixes should not be blocked by file-size policy.
- macOS coupling may shrink but not grow. `scripts/architecture-rules/platform-coupling.js` pins agentd's macOS assumptions, the ways the daemon asks Picky.app for state or work, and Swift-persisted product state. When it fails, follow `docs/multi-platform-plan.md` section 4.2.
- `Picky.xcodeproj` uses filesystem-synchronized root groups, so moves under `Picky/` usually do not need manual project file edits, but tests still must verify access-control/runtime behavior.

## 12. Deferred structural splits

These are intentionally deferred until they clearly reduce complexity:

- `DesignSystem.swift` token/style split.
- `PickyAgentClient.swift` protocol/WebSocket/stub split.
- `PickySessionViewModel.swift` rename/split into HUD-specific files.
- Separate `PickySessionCardView.swift` only if card ownership grows; keep `SessionCard` nested unless separately approved.
- Further `CompanionManager` collaborators beyond the current voice/context/event boundaries.
- `agentd/src/runtime/pi-sdk-runtime.ts` session/image-options split.
- Further splits of main-agent or Task orchestration beyond `MainAgentCoordinator` and `MainTaskService`, unless a concrete ownership problem requires them.

### 12.1 agentd feature slices (Phase 1-d pilot)

`agentd/src/server.ts` is no longer deferred as a whole. Instead of splitting it by
transport layer, the original four Hub-side features moved into
`agentd/src/features/<slice>/`, where each slice owns pieces that used to change
together across `protocol.ts`, `server.ts`, and a service file. Later additions
include `main-tasks`, `usage-limits`, and the development-only `debug` bridge.
The pilot measurements below describe the original four, not an exhaustive
inventory or a ban on the later slices.

A slice is:

- `schema.ts`: the feature's zod command and event schemas, built on
  `agentd/src/protocol-base.ts`. `protocol.ts` spreads them back into the single
  wire union, so message names and fields are unchanged.
- `handlers.ts`: a `(ctx) => CommandHandlersFor<...>` factory, following the
  existing `packageOperationHandlers` shape. `server.ts` merges the factories into
  one registry annotated with `CommandHandlerMap`, so a command without a handler
  is still a compile error.
- Services with no other owner (`settings-control-broker.ts`,
  `hub-statistics-broker.ts`). Anything that imports `@earendil-works/*` stays in
  `runtime/`; the slice declares a narrow port and the runtime adapter satisfies it
  structurally.

Decisions worth keeping:

- The initial pilot slices were `settings`, `package`, `pi-oauth`, and `hub`.
  They did not touch `session-supervisor.ts` in the 90-day baseline window.
  Current slice registration is in `server.ts`; `main-tasks` owns Task commands
  and model settings, and `usage-limits` owns usage-limit requests.
- `reloadPlugins` is **not** in the `hub` slice. It queues `/reload` follow-ups and
  appends session logs through the supervisor, so folding it in would mix session
  state into the measurement below. It stays in `server.ts`.
- `application/hub-statistics-service.ts` stays in `application/`: `bootstrap.ts`
  and `application/pickle-classifier.ts` own it too, and moving it would make
  application code depend on a feature slice.
- Envelope primitives live in `protocol-base.ts` rather than `protocol.ts` because
  a slice schema importing `protocol.ts` would be a module cycle.
- `scripts/check-architecture-rules.js` enforces two slice rules: the protocol
  parity guard resolves `...sliceSchemas` spreads so slice messages still need a
  Swift counterpart, and `checkFeatureSliceSupervisorBoundary` fails when anything
  under `features/` imports `session-supervisor.js` as a value. Supervisor
  capabilities must arrive through a narrow port on the slice context
  (`reloadPiAuthentication` is the only current case); `import type` stays allowed.

#### Measuring whether the slice holds

The pilot is worth continuing only if changing one of these features stops
spreading across the tree. Re-measure in 4-6 weeks with
`scripts/measure-slice-cochange.sh`. With no arguments its window starts at the
split commit, so the result covers post-split work only no matter when it runs
(a relative `SINCE` would drift with the run date). It walks the slice folders
plus the pre-slice service paths and judges each commit on its own:

- `slice`: which feature the commit belongs to. Two slices in one commit is not
  closed.
- `outside`: agentd files the commit touched that the slice does not own.
- `protocol` / `server` / `swift`: whether it touched `agentd/src/protocol.ts`,
  `agentd/src/server.ts`, or the Swift protocol models (`Picky/Protocol/`, or the
  pre-move `Picky/Picky*Protocol.swift`).
- `closed`: one slice, nothing outside it, and none of those three.

The script excludes commits that are the restructuring itself rather than a
feature change: the split (`4b4aed2e7`) and the Pi SDK import confinement
(`e357adf34`, 11 renames). `EXCLUDE="<sha> ..."` adds more. `avg_dirs` is kept
as a reference number only; it counts directories, not coupling. With fewer
than five measurable commits the script prints `verdict=inconclusive` instead of
a percentage, because one commit either way swings the rate by 20 points.

Baseline in the 90 days before the split (11 measurable commits, 2 excluded;
reproduce with `SINCE=2026-07-06 UNTIL=2026-10-04 scripts/measure-slice-cochange.sh`):
**1 of 11 closed (9%)**, **36%** (4 of 11) changed `protocol.ts` and `server.ts`
together, **64%** (7 of 11) also changed the Swift protocol models, and the
average commit touched 8.2 directories. The one closed commit (`ad0b408a0`) was a
one-file import fix, so in practice no Hub feature change stayed inside its
feature before the split.

The baseline is not a like-for-like population. It only counts commits that
touched the pre-slice service files, so a pre-split Hub change that edited only
`protocol.ts` and `server.ts` is missing from it. That makes the 9% closed rate an
upper bound and the 36% co-change rate a lower bound, and it includes one SDK
upgrade (`6a6a9789d`) that could not have been closed. Read the comparison
accordingly: the post-split closed rate on its own carries most of the signal.

Decision rule: if the post-split window has at least five measurable commits and
the closed rate clears 50% while `protocol.ts` + `server.ts` co-change drops
below the 36% baseline, extend slicing to the next feature. If commits keep
fanning out, stop slicing rather than adding more `features/` directories.

## 13. Pi integration references

Before changing Pi SDK/runtime/extension behavior, resolve the installed `@earendil-works/pi-coding-agent` package location and read the relevant official docs:

- `README.md`
- `<pi-package>/docs/sdk.md`
- `<pi-package>/docs/rpc.md`
- `<pi-package>/docs/extensions.md`
- `<pi-package>/docs/session-format.md`
- `examples/sdk/`
