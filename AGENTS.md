# AGENTS.md - Picky router

Picky is a local-first macOS command center for Pi sessions: the app captures neutral desktop context, the Host and `picky-agentd` run Pi, and long-running Pickles show in the dock. Keep the Swift app thin (capture, HUD, session control); Pi decides intent, skills, and tools. Approved product wording and claim limits: `design/UX_WRITING.md`.

This file is a router loaded into every session. It names rules, owners, and pitfalls; code, tests, and the linked docs own the details. `python3 scripts/check-agent-docs.py` keeps it under its byte budget and every linked doc existing.

## Working rules

- Always answer the user in Korean.
- A request to change or fix something authorizes the scoped work: inspect, implement, validate, commit, then report. Ask only when the answer changes product outcome, compatibility, data safety, or authorization.
- Commit finished, validated work in the same turn without being asked (`.agents/skills/picky-commit/SKILL.md` owns scope, message format, hooks). Unchecked parts go in the commit message and final answer; they are not a reason to hold the commit.
- Never without explicit request: restart the running Picky app, change signing defaults, push, open PRs, publish, or run destructive operations. `release`/`릴리즈` means follow `runbook/release.md` end to end.
- Before editing, `git status --short`; protect other sessions' changes.
- Resolve conflicting guidance by the most recent decision verified with `git log`/`git blame` and current code. Proposals are not shipped behavior.
- Unfinished work goes to a GitHub issue (`Jonghakseo/picky`), decisions to the commit message. Do not add plan, PRD, archive, or prototype files, and do not append feature summaries to this file or other docs (`scripts/check-agent-docs.py` fails on them).
- Parallel reviews: one owner runs heavy builds/tests; others stay read-only. Run long commands in the background and await the real result.

## Validation

- Test observable contracts (user-visible outcome, public I/O, persisted state, protocol compatibility), not implementation structure. A bug fix reproduces the reported condition and asserts the fix. Do not add tests just because a file changed. Skill: `.agents/skills/test-writing-guidelines/SKILL.md`.
- Start with the affected test file plus required domain checks; stop when they cover the change. Routing/state changes must reach the persisted/rendered outcome through the production event path. Protocol changes need Swift/TypeScript compatibility checks.
- Docs-only edits: check the diff and links, no product suites.
- Report only what actually ran. A build proves compilation; zero selected tests or a blocked launch is not a pass.
- Xcode, DerivedData, display-sleep, Node-on-PATH, and flaky-vitest traps: `docs/build-and-test.md` (read it before any `xcodebuild`). Short form: Xcode 27.1 via `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`, `-derivedDataPath "$HOME/Library/Caches/Picky/AgentDD"` reused across runs, never under `/tmp`, never two jobs on one path.
- WindowServer UI tests run only in an isolated VM (`scripts/vm-ui-gate/run.sh`, `docs/test-desktop-isolation.md`).

## Architecture invariants

- Local-first: agent/tool execution and session files stay on the Mac. Login (`picky-backend/`) and any backend are never prerequisites. No remote analytics, no required remote STT/TTS. Remote access is opt-in with device pairing (`docs/remote-pwa-plan.md`).
- Topology: `Picky.app -> Host (agentd/src/host, 127.0.0.1:17631, no Pi SDK) -> primary daemon + one child per Pickle (agentd, Pi SDK)`. The Host owns session routing and Pickle creation (`docs/per-pickle-daemon-topology.md`). Background lifetime keeps the Host up after the app quits (`docs/host-background-mode.md`).
- Only `agentd/src/runtime/` and `agentd/src/bootstrap.ts` import `@earendil-works/*`.
- Context packets stay neutral (transcript, app/window, URL/title/selection, screenshots, cwd, selected session). Follow-up routing is explicit; no surprising session capture. Extension UI and confirmations stay visible in the HUD.
- Remote actions (phone PWA, Telegram) never capture the Mac screen, change its selected conversation, or trigger desktop voice, cursor, or permission prompts.
- Porting a Pi feature into the bundled runtime: compare the original's triggers, process ownership, behavior after exit, and resume; report preserved, changed, and dropped contracts.
- Preserve long-running Pickle UX: multiple sessions, states, tool activity, follow-up, abort, completion notice, artifacts, reconnect.
- Distribution identity (`com.jonghakseo.picky`, Sparkle key, `SUFeedURL` `https://dl.picky.day/appcast.xml`) never changes; changing it breaks updates.
- Signing: `Signing.xcconfig` stays ad-hoc (`CODE_SIGNING_ALLOWED = NO`); use `./scripts/package-signed-app.sh` for a signed bundle.
- Session fields: edit `agentd/src/protocol-session-fields.ts`, run `pnpm --dir agentd run gen:contracts`, never hand-edit `contracts/projection/session-field-ownership.json` or `Picky/Protocol/Generated/*`.
- Third-party code/ports/bumps update `third-party/watchlist.json` in the same change (`scripts/check-third-party-watchlist.js`).

## Pitfalls the guards enforce

`node scripts/check-architecture-rules.js` fails on these; its message names the fix. Write the replacement from the start:

| Do not | Use |
| --- | --- |
| `@AppStorage`; per-keystroke persistence | `@State` + explicit save; typing re-renders only the composer (`docs/perf-profiling.md`) |
| return `systemPrompt` from `before_agent_start` | `setPromptSection` (`agentd/src/runtime/picky-prompt-sections.ts`); fast-changing text as a message |
| `pi.on("context")` | `context_with_system`; never drop or move system messages |
| `TextField(axis: .vertical)` | `PickyGrowingTextEditor` / `PickyHubTextArea` |
| global `NSEvent` monitor with `.mouseMoved` | `PickyHUDPointerMovementTap` |
| `DatePicker` time/stepper styles, `NSDatePicker` | menu of choices (`PickyHubMeetingTimeEditor`); `.graphical` for a day only |
| `repeatForever` | `.pickyRepeatingPulse`, `TimelineView(.animation)` |
| `addCursorRect` / `resetCursorRects` | subclass `PickyCursorOwningView` |
| first/last recorded rect for drawn clicks | `PickyDrawnHitRegions` + enum regions + `PickyDrawnHitRegionsTests` |
| `.toggleStyle(.switch/.checkbox)` | `.pickySwitch` / `.pickyCheckbox` (`Picky/PickyToggleStyles.swift`) |
| dashed stroke without `.allowsHitTesting(false)` | end the chain with it |
| `value = nextValue()` in `PreferenceKey.reduce` | `value = nextValue() ?? value` |
| theme color in `static let` (Color/CGColor/alpha NSColor) | computed `static var`; AppKit layers adopt `PickyThemeRefreshing` |
| OCR (`Vision`) in `PickyTests` | assert presentation values, geometry, localization keys |
| `git`/`gh` processes from Swift | Host repository queries (`agentd/src/host/repository/`) |
| tool names starting with `mcp_` | another name |

Also enforced elsewhere: UI design tokens (`scripts/lint-ui-design-tokens.py`), localization completeness (`scripts/check-localizations.sh`), agentd `oxlint` + anti-slop rules, commit messages (`commitlint.config.cjs`). All run in `scripts/pre-push-checks.sh`.

## Where things live

Start with `rg -n "<symbol|UI label>" <paths below>`. For Swift UI, check the View and its store/view model; for daemon behavior trace `server.ts -> session-supervisor.ts -> runtime/* -> prompt-builder.ts`. Logs: `~/Library/Application Support/Picky/Logs/agentd.*.log`; procedure `runbook/log-debugging.md`.

- App lifecycle, menu bar, permissions: `Picky/PickyApp.swift`, `Picky/App/`, `Picky/Companion/PickyPermissionMonitor.swift`
- Settings: `Picky/App/Settings/`, Hub UI `Picky/Hub/Settings/`, `Picky/Hub/Pages/`; daemon-owned settings `agentd/src/features/core-settings/`
- Voice, PTT, dictation, TTS: `Picky/Companion/CompanionManager.swift`, `Picky/Companion/Dictation/`, `Picky/Companion/Speech/`; shortcuts `Picky/Shortcuts/`
- Context capture: `Picky/Context/`, `Picky/PickyAdvancedContext.swift`
- HUD, dock, conversation card, bubbles: `Picky/HUD/` (`Dock/`, `Conversation/`, `Conversation/Bubbles/`, `ToolHistory/`, `Archive/`, `Artifacts/`), `Picky/PickySessionViewModel.swift`, `Picky/Sessions/`
- Dock layout and Pickle folders (Host-owned): `agentd/src/host/dock-layout-*.ts`, `agentd/src/host/pickle-folders-*.ts`, `Picky/Sessions/Dock/`, fixtures `contracts/dock-layout/`
- Review window and repository queries: `Picky/HUD/Review/`, `agentd/src/host/repository/`, `agentd/src/domain/repository/`, `contracts/repository/`
- Themes: `Picky/Theme/`, `agentd/src/cli/ui-theme-cli.ts`, `scripts/verify-ui-theme.sh`; `docs/ui-customization-plan.md`
- Protocol (app <-> Host/daemon): `Picky/Protocol/`, `Picky/PickyAgentClient*.swift`, `agentd/src/protocol*.ts`, `agentd/src/server.ts`, `contracts/`
- Host process, lifetime, handover: `agentd/src/host/`, `Picky/PickyHostClient.swift`, `Picky/BackgroundHost/`, `Picky/HostHandover/`; `docs/host-background-mode.md`, `docs/host-version-handover.md`
- Idle child sleep/wake: `agentd/src/application/child-idle-*.ts`, `agentd/src/host/child-lifecycle.ts`
- agentd composition: `agentd/src/main.ts`, `agentd/src/bootstrap.ts`; feature slices `agentd/src/features/<slice>/` (`ARCHITECTURE.md` 12.1)
- Sessions and main agent: `agentd/src/session-supervisor.ts`, `agentd/src/application/main-agent-coordinator.ts`, `agentd/src/session-store.ts`; standing main-agent rules `agentd/src/domain/picky-runtime-contract.ts` (never move them into transcript messages)
- Main-agent Tasks and Pickle delegation: `agentd/src/runtime/task/`, `agentd/src/application/main-task-service.ts`, `agentd/src/runtime/main-task-tools.ts`; `docs/picky-task-routing-plan.md`
- Prompt construction and cache: `agentd/src/prompt-builder.ts`, `agentd/src/runtime/picky-prompt-sections.ts`, `agentd/src/runtime/prompt-cache-diagnostics.ts`, `node scripts/prompt-cache-report.mjs`
- Pi SDK adapters: `agentd/src/runtime/` (`pi-sdk-runtime.ts`, `types.ts`, `mock-runtime.ts`); Pi coupling notes `agentd/docs/pi-coupling.md`
- Picky CLI: `agentd/src/cli.ts`, families in `agentd/src/cli/*-cli.ts`; app control `agentd/src/features/app-control/`; CLI-exposed settings `agentd/src/features/core-settings/cli-exposure.ts`, `Picky/App/Settings/PickySettingsCLIExposure.swift`
- Scheduled jobs (Cron) and their Task runs: `agentd/src/application/cron-package-lifecycle.ts`, `agentd/src/features/scheduled-runs/`, `agentd/src/application/scheduled-tasks.ts`
- Memory and memory cleanup: `agentd/src/features/memory/`, `agentd/src/features/memory-dreaming/`, `agentd/src/runtime/picky-memory-extension.ts`; `docs/memory-dreaming.md`
- Inbox: `agentd/src/host/inbox-*.ts`, `agentd/src/runtime/picky-inbox-extension.ts`; `docs/inbox-plan.md`
- Alarms: `agentd/src/features/alarms/`, `Picky/Alarms/`
- Vault: `agentd/src/host/vault-*.ts`, `agentd/src/runtime/picky-vault-extension.ts`, `Picky/Vault/`, `Picky/Hub/Vault/`; `docs/vault-plan.md`, `docs/vault-implementation.md`; TLA+ in `tools/vault/tla/` (change transitions together)
- Meetings and virtual meetings: `agentd/src/host/meeting-*.ts`, `agentd/src/features/meeting-notes/`, `agentd/src/features/virtual-meeting/`, `Picky/Meetings/`, `Picky/Hub/Meetings/`; `docs/meeting-mode-plan.md`, `docs/virtual-meeting-plan.md`; TLA+ `tools/virtual-meeting/tla/`
- Connectors (Google, Notion) and MCP servers: `agentd/src/features/connectors/`, `agentd/src/runtime/picky-mcp.ts`, `Picky/Hub/Plugins/`; `docs/connectors.md`, `docs/google-workspace-mcp-migration.md`
- Provider accounts: `agentd/src/domain/provider-accounts.ts`, `agentd/src/runtime/provider-account-store.ts`; `docs/provider-accounts.md`
- Pickle names, auto delivery, subagent roles: `agentd/src/features/pickle-titles/`, `agentd/src/application/pickle-input-router.ts` (`docs/pickle-input-routing.md`, TLA+ `tools/pickle-input-routing/tla/`), `agentd/src/features/subagents/` (`docs/subagent-roles.md`)
- Plugin catalog: `Picky/Hub/Plugins/`, `agentd/src/domain/curated-package-resources.ts`
- Calendar: `Picky/Hub/PickyHubCronCalendarView.swift`, `Picky/Hub/PickyCalendar*.swift`, `agentd/src/host/meeting-planning.ts`
- Remote PWA and messengers: `agentd/src/gateway/`, `agentd/web/`, `Picky/Remote/`; `docs/remote-pwa-plan.md`, `docs/remote-pwa-implementation.md`, `docs/remote-messenger-plan.md`
- Device and Chrome control: `Picky/DeviceControl/`, `agentd/src/features/chrome/`; `docs/device-control-design.md`
- Pi handoff command: `pi-extensions/picky-handoff/`; bundled user skills `pi-skills/`
- Hub guides: `runbook/hub-guides.md`, `tools/hub-guides/`; render galleries `docs/render-gallery.md`; SwiftUI mockups `runbook/swift-ui-mockup.md`
- Multi-platform plan and coupling ratchets: `docs/multi-platform-plan.md`, `scripts/architecture-rules/platform-coupling.js`
- Website `picky.day`: `picky-day/`, `runbook/picky-day.md` (manual generated from `docs/user-manual.md`); account backend `picky-backend/README.md`; distribution `docs/private-distribution-migration.md`
- Debugging live input/state (dev only, never bundled): `.agents/skills/picky-debug/SKILL.md`; HUD perf: `docs/perf-profiling.md`; Swift concurrency: `docs/swift-concurrency.md`; refactors: `docs/refactoring-principles.md`
- Copy and localization: `design/UX_WRITING.md`, `.agents/skills/picky-ux-writing/SKILL.md`, `docs/i18n.md`, `Picky/Resources/Localizable.xcstrings`; visual design: `.agents/skills/picky-design-guide/SKILL.md`, `design/PRINCIPLES.md`
- Release and rollback: `runbook/release.md`, `runbook/rollback.md`, `scripts/release-local.sh`
- Planned, not started: Docky rename `docs/docky-rename-plan.md`; account services `docs/account-services-plan.md`
