# pi-coding-agent coupling map

This doc is the running inventory of every place picky-agentd reaches into
`@earendil-works/pi-coding-agent`. It exists because pi is a fast-moving
runtime and a silent behavioural change there has bitten Picky before — the
`runtime.session.sessionFile` timing race that hid the Messages tab's "Open in
Pi" / "Copy resume command" buttons after the pi 0.74 bump. Treat this doc as
the **pre-upgrade checklist for every pi version bump**.

## Stability tiers

| Tier | Examples | What breaking means | Where it's enforced |
|------|----------|---------------------|---------------------|
| **T1 — Public API** | `defineTool`, `createAgentSessionServices`, `ModelRuntime` provider auth/status/login, `SettingsManager`, `DefaultPackageManager`, `AgentSession.prompt`, `AgentSession.subscribe`, `AgentSession.bindExtensions`, `AgentSession.messages`, `AgentSession.setScopedModels` | Daemon cannot boot or pi cannot answer at all | `src/__tests__/pi-contract.test.ts` (hard fail), TypeScript types |
| **T2 — Capability sniffs** | `setThinkingLevel`, `cycleThinkingLevel`, `cycleModel`, `getContextUsage`, `compact`, `reload`, `executeBash`, `recordBashResult`, `isCompacting`, `extensionRunner.emitUserBash` | One pi runtime feature silently no-ops (e.g. `/compact` becomes "not supported", thinking level cycling does nothing) | `src/runtime/pi-capabilities.ts` wraps each sniff, logs `pi capability absent` per session; `pi-contract.test.ts` warns (not fails) on absence so back-compat builds keep passing |
| **T3 — Internal shapes** | `session.state.messages` array layout, `PromptOptions.preflightResult` (`started` / `queued` / `handled` are accepted; rejection throws), `assistantMessage.content[]` blocks (`{type:"text"}` / `{type:"toolCall"}` / `{type:"toolResult"}`), `session.model.{api,provider,id}` with `state.model` fallback, pi `subscribe()` event types (`agent_start`, `message_update`, `turn_end`, `agent_end`, ...) and field names (`stopReason`, `toolCallId`, `toolName`), `resolveCliModel` reading only `getModels` / `hasConfiguredAuth` of its model runtime, Pi's default thinking level `medium` | Subtle, hard-to-detect regressions (lost session file path, stale live credentials, dropped status events, malformed bootstrap, stale tool-call repair) | Centralised in `pi-event-normalizer.ts` + `pi-capabilities.ts`; live credential pickup (offline `ModelRuntime.refresh` re-reads a changed `auth.json`) and state shape are hard-gated in `pi-contract.test.ts` |
| **T4 — Lifecycle assumptions** | `runtime.session.sessionFile` exposed synchronously after `createHandle()`, `reportDiagnostics()` scheduled via `setTimeout(0)`, `setRebindSession` invoked when pi swaps the inner session | Race conditions that drop events between handle creation and subscription | Documented inline in `pi-sdk-runtime.ts` (`bindCurrentSession` race guard, `createPrewarmedMainHandle` early-attach comment); fragile, no automated guard |

## File-by-file inventory

### Hot path: `agentd/src/runtime/pi-sdk-runtime.ts`

Single largest pi consumer. All `as unknown as` capability sniffs have been
moved to `pi-capabilities.ts`; only **typed** pi surfaces remain inline:

- `this.runtime.session.prompt`, `abort`, `subscribe`, `bindExtensions`,
  `clearQueue`, `getSteeringMessages`, `getFollowUpMessages`, `steeringMode`,
  `followUpMode`, `isStreaming`, `sessionFile`, `setSessionName`
- `this.runtime.session.extensionRunner.getRegisteredCommands()` (slash
  command catalog)
- `this.runtime.session.resourceLoader.getSkills().skills`
- `this.runtime.session.promptTemplates`
- `this.runtime.session.messages` (T1 — typed read for bootstrap injection)
- `this.runtime.session.state.messages` (T3 — typed direct mutation in
  `injectInitialBootstrap`; defensive structural repair in `repairDanglingToolCalls`)
- `this.runtime.session.sessionManager.appendMessage` (T3)
- `this.runtime.setRebindSession(...)` (T4)
- `this.runtime.session` subscribe/unsubscribe race guard (T4) — see the
  `bindCurrentSession()` reentry comment for the long-form explanation.

### Capability wrappers: `agentd/src/runtime/pi-capabilities.ts`

Single chokepoint for optional `AgentSession` capabilities. Since Pi 0.84 these
surfaces are read directly from the public type; runtime `typeof` guards remain so
older or reshuffled builds still fail soft. Each wrapper:

1. Uses Pi's public method signature without a structural type assertion.
2. Returns `undefined` / a discriminated `{ supported: false }` when the
   underlying pi method is missing at runtime.
3. Logs `pi capability absent` once per (sessionId, capability) pair so a
   silent pi regression shows up in `agentd.stdout.log`.

Wrappers (T2):
`trySetThinkingLevel`, `tryCycleThinkingLevel`, `tryCycleModel`,
`tryGetContextUsage`, `tryCompact`, `tryReload`, `isCompacting`,
`tryGetBashSurface` (executeBash + recordBashResult + emitUserBash),
`tryRefreshSystemPromptFromActiveTools` (getActiveToolNames + setActiveToolsByName),
`readModelMetadata`, `readThinkingLevel`.

Adding a new sniff? Add it here AND in `pi-contract.test.ts`'s
`SOFT_SESSION_MEMBERS` list AND update the T2 row above.

### Event normalizer: `agentd/src/domain/pi-event-normalizer.ts`

Pure-function translator from pi's raw `subscribe()` event payloads to
Picky's `RuntimeEvent`. String-keyed switch on pi event `type` values:

```
agent_start | message_update | tool_execution_start | tool_execution_update
| tool_execution_end | extension_ui_request | session_info
| session_info_changed | turn_end | agent_end | extension_error
| auto_retry_end
```

Sub-discriminators inside `assistantMessageEvent`:

```
text_delta | thinking_delta | error
```

Stop-reason values inspected at terminal events:

```
error | aborted | toolUse | end_turn (plus pass-through for unknown values)
```

This file uses `asRecord` / `stringValue` / `requiredString` defensively.
If pi adds a new event type we care about, extend the switch and the
`NormalizedPiEvent` discriminated union here; no compile-time gate exists.

### Strict UI bridge: `agentd/src/runtime/extension-ui-bridge.ts`

Implements `ExtensionUIContext` directly (T1). Object literal is typed as
`ExtensionUIContext` so a future pi version that adds an interface method
fails the build with TS2741, and removed methods surface as TS2353.

Picky-side extras (`askUserQuestion`, snake_case `ask_user_question`) are
layered onto the result via `Object.assign` AFTER the strict object so they
cannot mask a missing pi method.

`addAutocompleteProvider` is host-neutral and is composed in agentd over Pi's
`CombinedAutocompleteProvider`; query/apply results cross the app protocol as
UTF-16 cursor metadata. `setEditorComponent` / `getEditorComponent` remain
unsupported because their factories consume raw terminal input and render ANSI
components. The native HUD editor only projects the active completion prefix
with temporary AppKit attributes.

### Provider authentication: `agentd/src/runtime/pi-oauth-service.ts`

Picky Settings OAuth uses the public async `ModelRuntime` facade (`getProvider`,
`getProviderAuthStatus`, `login`) through an owner-bound interactive coordinator.
The Swift app never imports Pi files or discovers a global `pi` executable. Active
runtime handles call public `ModelRuntime.refresh({ allowNetwork: false })`: Pi's
file-backed credential store reads `auth.json` again when its revision changed, so
the refresh sees a sign-in, switch, or sign-out written elsewhere. The private
`credentials.store.reload` sniff was removed in the 1.11.0 bump.

### Tool definitions: `agentd/src/runtime/*-tool.ts`

`ask-user-question-tool.ts` and `user-guide-tool.ts` use `defineTool` +
`ToolDefinition` from Pi (T1). Low risk; Pi rarely changes tool schema. The
Picky handoff command is a Pi extension under `pi-extensions/picky-handoff/`,
not an agentd tool definition.

### Package operations: `agentd/src/runtime/package-operations.ts`

Uses `SettingsManager`, `DefaultPackageManager`, and `getAgentDir` (T1) for
package listing, install/update/remove operations, and installed-extension
resolution. Track these imports and constructor calls in the audit-on-bump
checklist.

### Scheduled job models: `agentd/src/runtime/task/picky-task-runtime.ts`

A Cron job's `--model` runs in a Task worker on that model (`MainTaskEvaluationContext.selectionForModel`).
It is read with the public `resolveCliModel` (T1), so it means what `pi --model` means for the headless run.
Two T3 assumptions, both gated in `pi-contract.test.ts`:

- `cliModelCatalog` passes `resolveCliModel` a model runtime made from the main agent's `ModelRegistry`
  with only `getModels` and `hasConfiguredAuth`. The test fails when the function reads another member
  or resolves differently than on a real `ModelRuntime`.
- `PI_DEFAULT_THINKING_LEVEL` copies Pi's unexported `DEFAULT_THINKING_LEVEL` (`medium`) for a job
  model without a `:<thinking>` suffix. The test fails when a new session's default changes.

## Per-bump upgrade checklist

When bumping pi (`agentd/package.json` `@earendil-works/pi-coding-agent`):

1. **Run the contract tests first**: `cd agentd && pnpm exec vitest run src/__tests__/pi-contract.test.ts src/runtime/pi-oauth-service.test.ts`.
   - Hard-tier failures: investigate immediately. The bump is unsafe.
   - Soft-tier warnings: capture in the upgrade notes; verify the affected
     `pi-capabilities.ts` wrapper still has a sensible fallback. If the
     fallback drops user-visible functionality, surface that in the bump
     PR description.
2. **Read pi CHANGELOG.md** for the version range you're crossing. Anything
   under "Breaking" or "Changed" near `AgentSession`, `SessionManager`,
   `ExtensionUIContext`, or `extensions` deserves a re-read of T3 / T4
   touch points (`pi-event-normalizer.ts`, `pi-sdk-runtime.ts`
   `injectInitialBootstrap`, `repairDanglingToolCalls`,
   `bindCurrentSession`).
3. **Run the full agentd suite**: `cd agentd && pnpm test`. The supervisor
   regression at `session-supervisor.test.ts` "captures pi session file
   emitted via setTimeout(0) inside prewarm before patchMainState resolves"
   guards the most recent race; new pi-related regressions should land
   alongside an equivalent guard.
4. **Build the app** with the pinned Xcode 16.3 toolchain and the shared agent
   DerivedData path (see `docs/build-and-test.md`):
   `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild
   -project Picky.xcodeproj -scheme Picky
   -destination "platform=macOS,arch=$(uname -m)"
   -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" build`. Picky's Swift
   side does not directly import pi but it consumes events the daemon
   forwards. New pi event types may need new normalizer branches.
5. **Manual smoke, only with explicit permission to restart the app**:
   `./scripts/run-dev-signed-app.sh` quits the running Picky (including a
   `killall Picky` fallback) before it relaunches, so never run it on the
   strength of a bump task alone. With permission: relaunch, send
   one main-agent turn, confirm Messages tab shows "Open in Pi" /
   "Copy resume command", trigger a Pickle handoff, confirm the Pickle
   reports back. Check `~/Library/Application Support/Picky/Logs/agentd.stdout.log`
   for `pi capability absent` entries — each one is a soft regression
   surface to triage before merging. Without permission, rely on steps 1-4
   and isolated SDK/provider tests. Any daemon smoke must use temporary app
   support and a non-default port, not the running app or daemon. Report the
   manual app smoke as not run.

## Bump notes

### 0.74.0 -> 0.75.1

- Pi 0.75.0 raises the minimum Node.js runtime to 22.19.0. Picky packages that
  are built through `scripts/package-signed-app.sh` now bundle a pinned Node
  runtime under `Contents/Resources/agentd-runtime/bin/node`; source/dev builds
  and `PICKY_SKIP_NODE_BUNDLE=1` packages still fall back to `PICKY_NODE_PATH`
  or `/usr/bin/env node`.
- No CHANGELOG entry in this range calls out a breaking `AgentSession`,
  `ExtensionUIContext`, tool schema, or extension registration API change. Keep
  the normal contract test + full agentd suite as the upgrade gate because
  Picky still depends on T3/T4 internal session/event shapes.

### 0.75.1 -> 0.78.0

- This bump pinned Pi packages to `0.78.0` at the time. Treat the older bump
  notes above as historical context, not the current dependency version.
- `pi-capabilities.ts` also sniffs active-tool refresh support via
  `tryRefreshSystemPromptFromActiveTools`, backed by `getActiveToolNames` /
  `setActiveToolsByName` when present. Keep this T2 capability non-fatal and
  update warn-only contract coverage if the upstream surface changes.

### 0.80.3 -> 0.80.6

- Pi 0.80.6 adds the opt-in `max` thinking level across the SDK and model
  selection. Picky now preserves `max` through daemon schemas, session event
  normalization, Swift protocol decoding, and Pi/Pickle settings.
- No changelog entry in 0.80.4-0.80.6 removes or changes Picky's T1-T4
  `AgentSession`, extension UI, tool definition, or event surfaces.

### 0.80.6 -> 0.80.7

- Pi 0.80.7 adds cache-friendly dynamic extension tool loading. Picky supplies
  its SDK tools up front and does not dynamically activate tools during a run,
  so no runtime code change is required.
- The release removes the `openai-responses` `compat.sendSessionIdHeader`
  models setting in favor of `compat.sessionAffinityFormat`. Picky does not
  define either setting, so the breaking configuration change does not affect
  the daemon or bundled handoff extension.
- No changelog entry removes or changes Picky's T1-T4 `AgentSession`, extension
  UI, tool definition, command registration, or event surfaces.

### 0.80.7 -> 0.81.1

- Pi 0.80.8 replaces `AgentSessionServices.modelRegistry` with the async
  `modelRuntime` facade. Picky now resolves available models through
  `modelRuntime.getAvailable()` and checks provider-scoped authentication with
  `modelRuntime.hasConfiguredAuth(model.provider)`.
- Pi 0.81.0 adds full provider extension registration, model refresh, filtering,
  authentication, and custom streaming. Picky creates sessions through Pi's
  public service/runtime factories, so loaded user extensions inherit the new
  provider support after the `modelRuntime` migration.
- Tool, compaction, and branch-summary usage is now persisted in Pi sessions and
  included in Pi's session totals. Picky's HUD context meter intentionally keeps
  using `AgentSession.getContextUsage()` because it represents the active context
  window rather than cumulative session cost.
- Pi 0.81.1 adds summarization retry lifecycle events. Picky's existing
  `compaction_start`/`compaction_end` handling keeps the HUD in a running state
  while Pi retries internally; the finer-grained events are currently ignored
  fail-closed and can be surfaced later if retry-attempt UI is desired.
- Pi 0.81.1 restores the default stream fallback for extensions built against
  the pre-0.81 agent-core API, improving compatibility for user-installed
  extensions without requiring another daemon adapter.
- The SDK bump also removed OAuth orchestration from `AuthStorage`. Picky's
  Settings helper previously deep-imported `dist/core/auth-storage.js`, so both
  provider cards failed at runtime on `getOAuthProviders()`. OAuth now runs in
  typed agentd code through public `ModelRuntime`; app-daemon contract tests and
  a real pinned-SDK status smoke guard this path.
- Existing sessions still need credential snapshot refresh after another
  `ModelRuntime` writes `auth.json`. Pi 0.81.1 has no public reload method, so
  Picky temporarily hard-gates the centralized
  `ModelRuntime.credentials.store.reload` compatibility bridge.

### 0.81.1 -> 0.82.0

- Pi 0.82.0 adds constrained tool sampling through an optional inherited
  `Tool.constrainedSampling` field. Picky's `defineTool` definitions continue to use
  the default sampling contract, so no tool schema or execution change is required.
- Built-in and factory-created bash tools now expose Pi session/model metadata through
  environment variables. Picky delegates direct bash execution to `AgentSession.executeBash`,
  so the metadata is inherited without changing the `PiBashSurface` adapter.
- Direct RPC bash commands now emit correlated `bash_execution_update` events. Picky uses
  the SDK `AgentSession` surface rather than Pi's RPC command transport, so no protocol or
  event-normalizer change is required.
- The release contains no breaking `AgentSession`, `ExtensionUIContext`, tool definition,
  command registration, model runtime, or session event changes. The pinned `pi-ai`,
  `pi-coding-agent`, and `pi-tui` packages are kept on the same `0.82.0` release line.

### 0.82.0 -> 0.83.0

- Pi 0.83.0 upgrades its bundled TypeBox aliases to 1.3.7 and removes `Type.Base`,
  `Type.Awaited`, `Type.Promise`, `Type.AsyncIterator`, `Type.Iterator`,
  `Type.Options`, and `Value.Mutate`. Picky's tool schemas only use
  `Type.Any/Boolean/Literal/Number/Object/String/Union`, so no schema migration was
  required. `agentd/package.json` moved its direct `typebox` dependency from
  `^1.1.37` to `^1.3.7` so the daemon and Pi share one resolved TypeBox instance
  instead of loading 1.1.37 alongside Pi's 1.3.7.
- Pi adds the non-terminal `"pending"` stop reason for partial streaming messages.
  It only appears on in-flight provider partials, which reach Picky through
  `message_update` deltas; `turn_end` / `agent_end` still carry terminal reasons
  only. `terminalStatusFromStopReason` therefore needs no new branch. If a future
  Pi ever emits `turn_end` with `"pending"`, the normalizer would misread it as a
  completed turn — that is the branch to revisit.
- Unmapped provider terminal reasons now surface as provider errors instead of
  successful stops. Picky inherits this as `stopReason: "error"` -> `failed`, which
  is the intended fail-closed direction for Pickle status.
- Pi fixes session replacement during an active response to abort and persist the
  outgoing turn instead of leaving dangling tool calls. Picky's
  `repairDanglingToolCalls` stays as a defensive T3 guard; it is now expected to
  find fewer dangling calls, not none.
- Pi fixes skills, prompts, and themes losing package source metadata after a
  resource reload. Picky reads only name/description off
  `resourceLoader.getSkills().skills` and `promptTemplates`, so this is an upstream
  improvement with no host change.
- `ctx.scopedModels` is newly exposed to extensions. Picky already passes
  `scopedModels` at session creation for fixed-model overrides and does not consume
  the extension-side read.
- The release contains no breaking `AgentSession`, `ExtensionUIContext`, tool
  definition, command registration, or model runtime changes. `pi-ai`,
  `pi-coding-agent`, and `pi-tui` are kept on the same `0.83.0` release line.

### 0.83.0 -> 0.84.0

Official source: [Pi coding-agent CHANGELOG 0.84.0](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md#0840---2026-08-06).

- JSON/RPC `message_update` now carries only `assistantMessageEvent` deltas. Picky's
  SDK event normalizer already consumes only that field and assembles streamed text
  in the supervisor, so no event adapter migration is required.
- `ModelRegistry.refresh()` and `ModelRuntime.setRuntimeApiKey()` changed option and
  result contracts. Picky uses `ModelRuntime.refresh({ allowNetwork: false })` for
  local credential synchronization and does not call `ModelRegistry.refresh()` or
  `setRuntimeApiKey()`, so the existing public path remains valid.
- Provider refresh publication and OAuth `refreshToken` contracts changed. Picky
  does not register a handwritten provider or OAuth refresh callback; user-loaded
  extensions are composed by Pi's own service factory and inherit the new behavior.
- Pi agent-core replaced its legacy harness session APIs with v4 lane-based APIs.
  Picky does not import agent-core or removed experimental paths, so this remains a
  transitive runtime change.
- `AgentSession.messages`, `AgentSession.setScopedModels`, and
  `ExtensionRunner.emitUserBash` are public typed surfaces in the pinned SDK. Picky
  now uses those declarations directly, removing structural casts while retaining
  runtime guards only for genuinely optional capabilities.
- Synthetic bootstrap messages now use exported `UserMessage` / `AssistantMessage`
  types and assign the typed `AgentState.messages` array without `as never`. The
  private `ModelRuntime.credentials.store.reload` bridge remains the necessary
  credential-related structural cast because Pi exposes no public live reload.
- `pi-ai`, `pi-coding-agent`, and `pi-tui` are pinned together on `0.84.0`.

### 0.84.0 -> 0.84.1

Official source: [Pi coding-agent CHANGELOG 0.84.1](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md#0841---2026-08-07).

- Blocked extension `tool_call` handlers can now terminate an all-terminating batch
  without another model call. Picky's bundled handoff extension registers only a
  slash command, and agentd registers no `tool_call` event hook, so no adapter
  change is required; user-installed extensions inherit the upstream behavior.
- Pi fixes recursive extension TUI method wrappers. Picky supplies its own strict
  `ExtensionUIContext` bridge rather than wrapping the interactive TUI context, so
  this is an upstream robustness improvement with no host code migration.
- `Agent.reset()` now rejects while an inherited agent run is active. Picky drives
  the public `AgentSession` lifecycle and does not call `Agent.reset()`, so session
  orchestration remains unchanged.
- Qwen Token Plan Individual, `pi auth check`, fullscreen selection/scrolling, bash
  environment guidance, and terminal theme detection do not change Picky's SDK
  contracts or native HUD behavior.
- `pi-ai`, `pi-coding-agent`, and `pi-tui` are pinned together on `0.84.1`.

### 0.84.1 -> 0.84.2

Official source: [Pi coding-agent CHANGELOG 0.84.2](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md#0842---2026-08-14).

- `pi.sendUserMessage()` can now explicitly expand commands, skills, and prompt
  templates through `expandPromptTemplates`. Picky's bundled handoff extension
  registers a slash command but does not call `sendUserMessage()`, so no extension
  migration is required.
- `pi.sendMessage(..., { triggerTurn: false })` now records custom messages without
  steering an active run. Picky does not call this extension API; agentd drives
  turns through `AgentSession.prompt()`, so routing behavior remains unchanged.
- Fallback rendering for extension tool results now collapses long output and honors
  expansion. Picky renders tool activity in its native HUD and does not consume the
  interactive TUI fallback renderer, so this is an upstream robustness improvement.
- JSON/RPC `message_update` events now retain cumulative usage while streaming.
  Picky embeds the SDK and derives context usage from `AgentSession.getContextUsage()`
  through its capability wrapper rather than consuming JSON/RPC cumulative usage.
- Configurable default tools preserve extension and SDK custom tools. Picky supplies
  custom tools through `createAgentSessionServices()` and benefits from this fix
  without a host-side contract change.
- Fullscreen search, exit-output settings, theme selection, provider transport fixes,
  and the `nanoid` development dependency security update do not alter Picky's native
  HUD or the SDK surfaces in the T1-T4 coupling map.
- `pi-ai`, `pi-coding-agent`, and `pi-tui` are pinned together on `0.84.2`.

### 0.84.2 -> 0.84.3

Official source: [Pi coding-agent CHANGELOG 0.84.3](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md#0843---2026-08-24).

- Pi renames the inherited `GoogleThinkingLevel` type to
  `GoogleApiThinkingLevel` and adds `ResolvedGoogleThinkingLevel`. Picky imports
  neither type, so no provider adapter migration is required.
- Pi adds `session_compact_failed` extension events. Picky consumes SDK
  `compaction_start` / `compaction_end` events and already maps `willRetry`,
  `aborted`, and `errorMessage` into its compaction lifecycle, so the new
  extension-only notification does not require another normalizer branch.
- Failed extension factories now clean up subscriptions and provider/default
  registrations. User-installed extensions loaded through Picky inherit the fix
  without a host-side change.
- JSON/RPC `toolcall_start` correlation fixes, installer changes, and the bundled
  CLI runtime split do not affect Picky's direct SDK event path or packaged Node
  launcher.

### 0.84.3 -> 0.84.4

Official source: [Pi coding-agent CHANGELOG 0.84.4](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md#0844---2026-08-28).

- Pi adds `ui_prompt_start` and `ui_prompt_end` extension events. Picky's strict
  `ExtensionUIContext` bridge already emits native `extension_ui_request` state
  and marks blocking prompts through `waitsForInput`, so no SDK event adapter
  change is required.
- RPC adds `clear_queue`, while Picky calls the public SDK
  `AgentSession.clearQueue()` and queue snapshot methods directly. The existing
  hard contract test continues to guard those methods.
- Deferred `triggerTurn: false` extension messages now wait for active tool
  results before entering history. Picky does not call `pi.sendMessage()` and
  therefore needs no routing change; user extensions inherit the safer ordering.
- Mid-run large-result compaction now occurs before the next assistant response.
  Picky already keeps queued input isolated across `compaction_start` /
  `compaction_end`, with retry, failure, and queue-drain coverage in
  `pi-sdk-runtime.test.ts`.
- `pi-ai`, `pi-coding-agent`, and `pi-tui` are pinned together on `0.84.4`.

### 0.84.4 -> 0.85.0 (적용 보류)

공식 근거: [Pi 0.85.0 CHANGELOG](https://github.com/earendil-works/pi/blob/v0.85.0/packages/coding-agent/CHANGELOG.md),
[배포 패키지 메타데이터](https://registry.npmjs.org/@earendil-works/pi-coding-agent/0.85.0).

- 전역 CLI는 `0.85.0`이지만 저장소 SDK와는 별개다. `pi-ai`,
  `pi-coding-agent`, `pi-tui`를 함께 `0.85.0`으로 설치한 뒤 필수 계약 검증에서
  실패하여 manifest와 루트 lockfile을 기존 `0.84.4`로 복원했다.
- Node `24.18.1`에서 `import("@earendil-works/pi-coding-agent")`가
  `ERR_MODULE_NOT_FOUND`로 실패한다. 배포된 `dist/experimental/server.js`는
  `@earendil-works/pi-server`와 `/unix`를 import하지만 패키지 dependencies에
  `pi-server`가 없다. 실험 서버를 사용하지 않는 SDK 소비자도 루트 import에서 실패한다.
- `pnpm exec vitest run src/__tests__/pi-contract.test.ts src/application/pi-oauth-service.test.ts`
  결과는 두 파일 모두 수집 실패이며 실행된 테스트는 0개다. 같은 환경에서 `0.84.4`는
  변경 전과 복원 후 모두 12개 테스트와 실제 Node 루트 import가 통과했다.
  `0.85.0`의 typecheck는 통과하므로 타입 검사만으로 이 배포 결함을 잡을 수 없다.
- 저장소 hard-contract 정책에 따라 업데이트를 중단했다. 실험 패키지를 직접 추가하거나
  private import로 우회하지 않는다. 수정 릴리즈에서 위 Node import와 계약 테스트를
  먼저 통과시킨 뒤 전체 검증을 다시 실행한다.

변경 내역의 코드 영향과 개선 검토는 다음과 같다. 아래 upstream 개선은 이번에 적용되지 않았다.

- Claude thinking effort 보존과 signed-thinking 복구, provider 스트림 순서 및 Codex SSE
  종료 이벤트 수정은 `pi-sdk-runtime.ts`와 `pi-event-normalizer.ts`의 입력 품질 개선이다.
  호스트 API 변경 근거는 없으며 실제 SDK 실행 검증이 선행되어야 한다.
- `SessionManager.inMemory()`의 외부 엔트리 복원은
  [공개 API](https://github.com/earendil-works/pi/blob/v0.85.0/packages/coding-agent/src/core/session-manager.ts)다.
  Picky는 `SessionManager.create/open`의 JSONL 파일을 재연결 및 터미널 재개에 사용하므로
  메모리 전용 세션으로 대체하지 않는다. bootstrap 주입의 영속성 계약도 유지한다.
- [fork compaction 경계 수정](https://github.com/earendil-works/pi/pull/8990)은 label 제거 시
  `firstKeptEntryId`를 보존한다. 과거 중단된 tool call을 복구하는
  `repairDanglingToolCalls`와는 다른 계약이므로 복구 코드를 삭제하지 않는다.
- [기본 도구의 `ctx.cwd` 반영](https://github.com/earendil-works/pi/pull/8627)은
  세션별 작업 경로를 따르게 한다. Picky의 `createHandle`은 이미 세션 cwd를 전달하며,
  `pi-extensions/picky-handoff/index.ts`도 `ctx.cwd`를 캡처한다. 제거할 로컬 우회는 없다.
- Bash만 활성화했을 때 skill이 사라지는 문제는 Pi의 resource/tool 경로 수정이다.
  Picky의 `resourceLoader.getSkills()`와 별도 skill 실행 정책을 대체하지 않는다.
- `vllmPriority`, `supportsMaxOutputTokens`, `/client` 호환 진입점 복원, RPC 수동
  compaction abort 수정은 Picky가 직접 사용하는 설정이나 진입점이 아니다.
- 전체 화면 검색·작업 표시·최신 메시지 이동은 Pi TUI 변경이다. native HUD의 표시,
  extension UI 대기 상태, queue 및 취소 어댑터를 대체하지 않는다.
- `ModelRuntime`에 공개 credential reload API가 추가되지 않아
  `reloadModelRuntimeCredentials`를 유지한다. T2 capability fallback 역시 저장소 정책에
  따라 유지한다. 단순화·대체·삭제 적용은 0건이다.

복원 후 검증: `pnpm --dir agentd run typecheck`, `pnpm --dir agentd run test:ci`
(1,249개 통과, 외부 TTS 실서비스 테스트 2개 건너뜀), `pnpm --dir agentd run build`,
빌드된 `dist/runtime/pi-sdk-runtime.js`의 Node import, `git diff --check`가 통과했다.
Xcode 16.3 앱 빌드도 통과했지만 SDK 실행 검증을 대체하지 않는다.
실행 중인 앱을 재시작하지 않았으므로 main-agent 응답, 터미널 재개 버튼, Pickle handoff의
실제 앱 수동 smoke는 미실행이다.

### 0.87.1 -> 0.99.1

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md),
[extension 도구 문맥](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md#tool-exposure).
이 범위의 공식 릴리즈는 `0.99.0`과 `0.99.1`이다. 전역 CLI는 이미 `0.99.1`이며,
저장소의 직접 의존성 `pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다.
`agentd/vendor/async-task-providers`의 선택적 `*` peer 정책은 변경하지 않는다.

- `AgentSession.prompt()`의 `preflightResult`는 boolean 대신
  `PromptDisposition` (`started`, `queued`, `handled`)을 받는다. 거절된 입력에는
  호출되지 않는다. `promptUntilAccepted`는 새 결과를 접수 로그에 기록하고,
  거절 정리는 기존 promise rejection 경로에서 수행한다. 기존 시작·큐·무응답
  slash-command 회귀 테스트의 대역도 공개 `PromptOptions` 계약을 따른다.
- 도구 실행 문맥은 `ExtensionToolContext`이며 `tools`, `executeTool()`을 포함한다.
  실제 subagent 도구를 직접 실행하는 통합 테스트는 공개
  `ExtensionRunner.createToolContext()`를 사용한다. 과거 `0.85.0` 비교 하네스는
  기존 `createContext()` 경로를 유지한다.
- MCP, codemode, tool search가 CLI의 built-in extension으로 추가된다. Pi CLI는
  factory를 주입하지만 Picky의 `createAgentSessionServices`는 이를 주입하지 않는다.
  따라서 SDK bump만으로 `mcp.json` 로드나 새 MCP 서버 실행이 활성화되지 않는다.
  기존 curated MCP plugin을 자동 삭제하거나 새 설정으로 이관하지 않는다.
- 사용자 확장이 `ctx.executeTool()`을 쓰면 `parentToolCallId`가 있는 중첩 도구
  이벤트를 보낼 수 있다. 기존 normalizer는 도구별 ID로 모두 활동을 표시한다.
  부모·자식 그룹 표시나 집계 정책 변경은 이번 업데이트에 포함하지 않는다.
- 카탈로그 요청에 `types=chat,image,classifier` 쿼리가 추가된다. 테스트 HTTP 서버는
  `request.url` 전체 대신 URL pathname으로 provider 경로를 판별한다. 변경 전
  원격 모델 선택·목록·캐시 테스트 4개가 404로 실패했고, 수정 후 해당 8개가 통과했다.
  production catalog refresh adapter는 변경하지 않는다.
- virtual models, classifier, image generation이 `ModelRuntime`에 추가되지만 Picky의
  모델 선택은 기존 chat accessor 계약을 유지한다. GPT-6.1 Sol 카탈로그와 Codex 기본
  모델 변경, 기존 OAuth 및 RPC listener 수정은 upstream에서 상속한다. 새 `openai`
  ChatGPT 로그인은 Picky의 OAuth provider 목록에 추가하지 않는다. 기존
  `openai-codex` / `anthropic` 로그인 계약은 유지한다. TUI system theme은
  native SwiftUI HUD를 대체하지 않는다.
- 새 세션 파일을 첫 사용자 메시지에서 만드는 수정은 세션 파일 발견 경로의 개선이다.
  bootstrap 영속성, 재연결, `bindCurrentSession` 구독 경쟁 방어를 제거할 근거는 아니다.
- 공개 credential reload API는 여전히 없어 `reloadModelRuntimeCredentials`를 유지한다.
  T2 soft fallback과 `repairDanglingToolCalls` 역시 다른 계약을 보호하므로 유지한다.
  별도 선택적 단순화·대체·삭제는 적용하지 않는다.
- `createLocalShellOperations`는 여전히 cwd 접근 검사 후 abort 재검사 없이 spawn한다.
  취소 이후 외부 프로세스를 시작하지 않는 기존 패치를
  `patches/pi-coding-agent@0.99.1.patch`로 옮긴다. spawn-fence 회귀 테스트가
  취소 직후 spawn 0회와 정상 실행·실행 중 취소·timeout 보존을 검증한다.
  격리 SDK 사본에서 패치만 되돌린 비교 실행은 취소 후 spawn 1회를 재현했다.
- lockfile의 새 `pi-mcp`, `pi-codemode`, `quickjs-wasi`와 OpenAI SDK 갱신은 Pi의
  전이 의존성 변경이다. 기존 `ws@8.20.0`은 새 OpenAI SDK의 선택적
  `ws@^8.21.0` peer 경고를 남긴다. 이 업데이트는 범위 밖 직접 의존성을 올리지 않는다.

패키지 smoke의 기존 경로는 owned provider를 일반 extension 필터에 넘겨 도구를
모두 제거하고 있었다. `scripts/test-async-provider-package.mjs`는 production의
owned loader와 같이 검증된 절대 경로를 `additionalExtensionPaths`에 직접 전달한다.
확장 로딩 오류도 빈 배열임을 검사해 도구 누락 원인이 숨지 않도록 한다.
SDK 변경 때문에 production 필터를 제거하거나 provider bus 격리를 약화하지 않는다.

검증 결과:

- 필수 SDK/OAuth 계약 16개 통과, 변경된 runtime와 spawn-fence 집중 검증 114개 통과
  (기존 선택적 테스트 1개 건너뜀).
- 전체 `test:ci` 첫 단계는 카탈로그 테스트 4개 실패와 1,132개 통과였다. HTTP fixture를
  수정한 뒤 해당 파일 8개를 재검증했고 모두 통과했다. 나머지 server/supervisor 단계는
  446개 통과했다. 전체 범위의 고유 테스트는 1,582개 통과, 기존 선택적 테스트 6개
  건너뜀이며, 첫 단계에서 실제 packed bash/subagent admission 테스트 26개도 실행됐다.
- `pnpm --dir agentd run typecheck`, `pnpm --dir agentd run build`, 변경 TypeScript 파일
  ESLint, `pnpm run check:architecture` (기존 경고 4개), `git diff --check` 통과.
- `node scripts/test-async-provider-package.mjs`가 standalone 의존성, 확장 도구 로드,
  provider 파일 변조 차단을 검증했다. Xcode 16.3과 공유 `PickyAgentDD` 앱 빌드 통과.
- 외부 extension checkout을 요구하는 과거 `0.85.0` 비교 하네스는 이번에 실행하지 않았다.

실행 중인 앱을 재시작하는 수동 smoke는 별도 명시 허가 없이는 수행하지 않는다.
격리 SDK/provider 통합 테스트와 standalone package smoke는 실제 앱 수동 검증과 구분한다.

### 0.99.1 -> 1.0.0

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md),
[Pi 1.0 발표](https://earendil.com/posts/pi-1-0/). 이 범위의 릴리즈는 `0.99.2`와 `1.0.0`이다.
발표의 codemode, virtual models, deferred tool loading, cache warming, mid-conversation
system messages는 `0.86`~`0.99.0`에서 이미 들어왔다. 세션 파일 버전은 3으로 같다.
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다.

- 제거·변경된 공개 API(`getCodemodeWorkerUrl`, `createToolSearchDescription`,
  `MODEL_GLOBAL_DECLARATIONS`, `McpExposure`의 `codemode-deferred`)는 Picky가 쓰지 않는다.
  `picky-mcp.ts`가 dist에서 읽는 MCP config 함수와 `runMcpCommand` 경로는 그대로다.
- `mcp-auth.json` 키가 URL에서 `mcp__<server>|<url>`로 바뀌고, 1.0 기본 저장소는 첫 로드 때
  URL 키를 옮긴 뒤 지운다. Picky는 사용자 Pi CLI와 agent directory를 공유하므로 기본 저장소를
  쓰면 1.0 미만 CLI가 Picky가 건드린 OAuth 서버에서 모두 로그아웃된다.
  `picky-mcp-credentials.ts`가 세션 MCP 확장과 Hub의 `runMcpCommand`에 호환 저장소를 넘긴다.
  읽은 entry에 다시 쓰고(서버별 entry > URL entry 순), URL entry를 옮기거나 지우지 않으며,
  첫 로그인은 URL entry에 쓴다. 1.0이 이미 서버별 entry를 만든 URL은 서버별 entry를 따르고,
  같은 URL을 쓰는 다른 서버만 서버별 entry를 가진 경우에도 읽은 URL entry에 다시 쓴다. 로그아웃은 두 entry를 모두
  지운다. refresh는 두 버전의 잠금 파일(URL 키, 서버별 키 순서)을 모두 잡는다.
  `picky-mcp-credentials.test.ts`는 1.0 기본 저장소로 8개 실패(RED)를 재현한 뒤 통과한다.
  agent directory 격리가 들어가면 이 저장소를 제거한다.
- 호환 저장소의 알려진 한계: mcp.json에서 지운 서버의 서버별 키가 `mcp-auth.json`에 남으면,
  같은 URL을 쓰는 다른 서버의 첫 로그인이 서버별 키로 가서 1.0 미만 CLI가 보지 못한다.
  내장 `mcp` 확장을 대체하는 사용자 확장(`replaceable: true`)이나 `-builtin:mcp`는 이 저장소를 우회한다.
  refresh는 URL 잠금을 쥔 채 서버별 잠금을 기다리므로, 드문 3자 중첩에서는 구버전 CLI의 refresh가
  ELOCKED로 실패할 수 있다.
- `auth.provider`, `oauth.clientName`, `oauth.authServerMetadataUrl`, 서버 `description`은
  1.0 SDK가 직접 처리한다. `-`와 `_`만 다른 서버 이름은 CLI와 같이 거부된다.
- MCP 도구·namespace 이름의 `-`가 `_`로 바뀐다(`mcp__my-server__x` → `mcp__my_server__x`).
  Swift 활동 칩과 도구 설명은 이름을 표시만 하고 설정 이름과 비교하지 않으므로 수정하지 않는다.
- 변경된 `mcp_servers` system prompt 섹션은 대화 중간 system 메시지로 붙는다.
  `pi-session-syncer`는 user/assistant만 동기화하고, `AsyncTaskModelFence`는 `custom`만 거른다.
- codemode MCP 서버는 첫 프롬프트를 막지 않고 백그라운드로 연결된다. 긴 세션에서 프롬프트 제출이
  느려지던 문제(#10198)와 재개 시 deferred MCP 도구가 빠지던 문제는 upstream에서 상속한다.
- `createLocalShellOperations`는 1.0에서도 cwd 검사 뒤 abort를 다시 확인하지 않는다.
  기존 패치를 `patches/pi-coding-agent@1.0.0.patch`로 옮긴다.
- async task 특성 테스트의 SDK 버전 가드(`fixtures/async-task-host.mjs`,
  `async-task-sdk-spawn-fence.test.ts`, `async-task-provider-admission.integration.test.ts`)를
  `1.0.0`으로 바꾼다. 가드만 바꾸고 기대 동작은 그대로 둔 채 실제 1.0 SDK에서 재실행한다.
- 기본 TUI가 fullscreen으로 바뀌지만 SDK 세션에는 영향이 없다. 앱의 Pi 터미널 오버레이는
  PATH의 `pi`를 실행하므로 사용자 CLI 버전을 따른다.
- lockfile의 `ws@^8.21.0` peer 경고는 0.99.1과 같다.

검증 결과:

- 필수 SDK/OAuth/MCP 계약 20개 통과. 새 `picky-mcp-credentials.test.ts` 10개 통과.
- `PICKY_TEST_ASYNC_PROVIDER_ROOT=agentd/vendor/async-task-providers`로 전체 `test:ci` 실행:
  첫 단계 1,172개 통과(선택적 6개 건너뜀), server/supervisor 단계 447개 통과.
- `typecheck`, `lint`, `build`, `pnpm run check:architecture`(기존 경고 4개),
  `node scripts/test-async-provider-package.mjs` 통과.
- Xcode 앱 빌드와 실행 중인 앱의 수동 smoke는 실행하지 않았다. Swift 코드는 바뀌지 않았다.

### 1.0.0 -> 1.0.4

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
이 범위의 릴리즈는 `1.0.1`~`1.0.4`다. `pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다.

- `1.0.3`에서 Azure provider가 `azure-openai-responses`에서 `azure`로 바뀐다. Picky 코드는 이
  이름을 쓰지 않는다. fast mode 정책은 OpenAI·Anthropic 허용 목록만 보므로 두 이름 모두 제외된다.
  `fast-mode-policy.test.ts`의 제외 예시만 `azure`로 바꾼다. 사용자 `auth.json`·`settings.json`의
  provider 키 이전은 사용자 Pi 설정 몫이고, 옛 이름으로 저장된 세션은 재개 때 다른 모델로 넘어간다.
- `1.0.1`의 `pi.registerToolRenderer()`, MCP 프로젝트 override, `oauth.clientRegistration: "cimd"`,
  `1.0.2`의 `samplingParamsByThinkingLevel`, `1.0.4`의 `--tools` 패턴·`--no-mcp`는 CLI·TUI·설정
  기능이라 Picky가 따로 대응하지 않는다. `ToolLoadout.getPromptGuidelines()` 추가는 Picky가
  `prepareLoadout`을 쓰지 않아 영향이 없다.
- MCP 종료가 연결 중인 서버를 기다리도록 고쳐졌다(#10249). `picky-mcp.ts`가 dist에서 읽는
  `extensions/mcp/config.js`, `core/mcp-servers.js`, `extensions/mcp/cli.js`, `core/auth-storage.js`
  경로는 그대로다.
- `createLocalShellOperations`는 1.0.4에서도 cwd 검사 뒤 abort를 다시 확인하지 않는다.
  기존 패치를 `patches/pi-coding-agent@1.0.4.patch`로 옮긴다.
- async task 특성 테스트의 SDK 버전 가드를 `1.0.4`로 바꾼다. 기대 동작은 그대로다.
- `1.0.1`에서 published package의 `npm-shrinkwrap.json`이 빠졌다. Picky는 pnpm lockfile로
  transitive 버전을 고정하므로 영향이 없다. lockfile 변화는 Pi 계열 패키지와
  `@anthropic-ai/sdk` 0.124.0 → 0.129.0이다.

### 1.0.4 -> 1.1.0

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 세션 파일 버전과 제거·이름 변경된 공개 API는 없다.

- `agent_settled`에 `aborted`, `tool_execution_end`와 tool render context에 `durationMs`가 추가됐다.
  둘 다 추가 필드라 bump 자체는 코드 변경 없이 들어왔다. 이후 `pi-event-normalizer.ts`가
  `tool_execution_end.durationMs`를 `PickyToolActivity.durationMs`로 옮기고, HUD 도구 기록은
  이 값을 `endedAt - startedAt`보다 먼저 쓴다. 이 필드가 없는 예전 기록과 mock runtime은
  계속 타임스탬프 차이로 계산한다. abort 억제는 `agent_settled.aborted`로 바꾸지 않는다.
  `pendingAbortAcknowledgements`는 다음 `agent_start`까지 옛 turn의 이벤트를 모두 막는
  용도라서 판정 대상이 다르다.
- `--tools`의 `+name`/`-name`, OSC 7501 program status, `outputPad`, Claude Haiku 5.5,
  GPT-6 Luna·llama.cpp classifier는 CLI·TUI·모델 카탈로그 기능이라 따로 대응하지 않는다.
- MCP OAuth sign-in 취소·타임아웃과 종료 시 refresh 대기 제거(#10565)는 upstream에서 상속한다.
  `picky-mcp.ts`가 dist에서 읽는 `extensions/mcp/config.js`, `core/mcp-servers.js`,
  `extensions/mcp/cli.js`, `core/auth-storage.js` 경로는 그대로다.
- `createLocalShellOperations`는 1.1.0에서도 cwd 검사 뒤 abort를 다시 확인하지 않는다.
  기존 패치를 `patches/pi-coding-agent@1.1.0.patch`로 옮긴다.
- async task 특성 테스트의 SDK 버전 가드를 `1.1.0`으로 바꾼다. 기대 동작은 그대로다.
- lockfile 변화는 Pi 계열 패키지(`chord`, `pi-agent-core`, `pi-codemode`, `pi-mcp`,
  `pi-telemetry` 포함)뿐이다.

### 1.1.0 -> 1.2.0

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 제거·이름 변경된 공개 API 중 Picky가 쓰는 것은 없다.

- `before_agent_start`가 `pi.sendMessage(..., { triggerTurn: true })`로 시작한 run에서도 불리고,
  `BeforeAgentStartEvent`가 `messageType` union이 됐다(#10739). Picky 핸들러
  (`picky-runtime-contract-extension.ts`, `task/worker-bridge.ts`, `task/picky-task-runtime.ts`,
  vendored subagent `handleBeforeAgentStart`)는 모두 `systemPrompt`·`systemPromptOptions`·`ctx`만
  쓰고 `prompt`·`images`를 읽지 않는다. custom-message run에도 runtime contract와 Task worker
  지침이 붙는 것은 의도한 방향이라 코드 변경 없이 받는다.
- run 시작 중에도 세션이 busy로 잡힌다(`ctx.isIdle()` false, `sendMessage`는 시작 중인 run에 queue).
  `isStreaming`은 이제 `before_agent_start` 핸들러가 도는 동안에도 true다. Picky 어댑터의 busy 판단,
  `interrupt()` abort, `pendingAbortAcknowledgements`가 이 구간을 진행 중 run으로 본다. 그 구간의
  abort는 `agent_start`(첫 provider 요청 전에 await됨)에서 SDK가 실제 run을 중단하므로 첫 요청이
  나가지 않고, 이어지는 `agent_start`가 abort 억제를 푼다. `transient-runtime-error.ts`와
  `pi-sdk-runtime-session.ts`는 "Agent is already processing" 문자열로 busy 거절을 판정한다. 1.2.0도
  같은 문구를 던지고, 시작 중 run에 들어온 `sendMessage`는 거절 대신 queue되므로 이 분기는 덜 탄다.
  `pi-extensions/picky-handoff`의 `ctx.isIdle()` 판정은 시작 중 run을 진행 중으로 보게 되어 더
  정확해진다. vendored subagent `delivery-guard.ts`는 `agent_start` 전에 queue된 completion을 추적하지
  않는다. 1.1.0에서는 같은 상황이 거절됐으므로 순손실은 아니고 upstream 동기화 때 판단한다.
- `pi mcp list --json`의 `resources`가 개수 대신 boolean이 됐다(#10526). `mcp-server-admin.ts`는
  `name`·`enabled`·`exposure`·`transport`·`state`·`tools`·`error`만 읽어 영향이 없다. dist에서 읽는
  `extensions/mcp/config.js`, `core/mcp-servers.js`, `extensions/mcp/cli.js`, `core/auth-storage.js`
  경로는 그대로다.
- 배포되지 않던 experimental server/client와 `@earendil-works/chord` 의존이 빠졌다. lockfile에서
  `chord`가 끌어오던 `esbuild@0.28.2`가 함께 사라진다. 저장소 devDependency `esbuild@0.27.7`은 그대로다.
- theme schema 이동, OpenRouter 키별 모델 목록, `PI_CLIPBOARD_OSC52`, codemode 선언·시간 표시,
  `reachesTools`·namespace `aliases`, `serializeConversation()`의 thinking 생략은 Picky가 직접 쓰지
  않는 CLI·TUI·카탈로그 기능이다.
- `createLocalShellOperations`는 1.2.0에서도 cwd 검사 뒤 abort를 다시 확인하지 않는다.
  기존 패치를 `patches/pi-coding-agent@1.2.0.patch`로 옮긴다.
- async task 특성 테스트의 SDK 버전 가드를 `1.2.0`으로 바꾼다. 기대 동작은 그대로다.
- 보류: vendored subagent의 `context` 훅은 "before_agent_start가 delivered completion으로 시작한
  turn을 놓친다"는 전제로 남아 있다. 1.2.0에서 그 전제 일부가 사라졌지만 steer 경로는 여전히
  해당하고 vendor 코드라 upstream 동기화 때 함께 판단한다.

### 1.2.0 -> 1.3.0

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 제거·이름 변경된 공개 API는 없다.

- 재개 세션이 active tool을 복원하는 수정(#10785)은 CLI `--tools` 처리 경로다. Picky는
  `createAgentSession`에 `customTools`를 넘기고 `pi-capabilities.ts`가 `setActiveToolsByName`으로
  다시 맞추므로 동작이 바뀌지 않는다.
- 모델 전환 때 이전 모델의 thinking 블록을 버리는 변경(#10995)과 잘못된 JSON tool-call 인자를
  검증 실패로 돌리는 변경(#10897), retry 대상 오류 추가(#10920, #10965)는 upstream에서 그대로 상속한다.
  Picky 이벤트 정규화가 읽는 필드는 바뀌지 않았다.
- `sessionShareDestination`, `kimi-coding` Chat Completions 전환, NVIDIA 기본 모델, Nix·Bun 수정,
  extension overlay `done()` 수정은 Picky가 쓰지 않는 CLI·TUI·provider 기능이다.
- 내부 Pi 의존성이 정확한 버전으로 고정됐다(#10865). lockfile 변화는 Pi 계열 패키지
  (`pi-agent-core`, `pi-codemode`, `pi-mcp`, `pi-telemetry` 포함)뿐이다.
- `createLocalShellOperations`는 1.3.0에서도 cwd 검사 뒤 abort를 다시 확인하지 않는다.
  기존 패치를 `patches/pi-coding-agent@1.3.0.patch`로 옮긴다(내용과 hash 동일).
- async task 특성 테스트의 SDK 버전 가드를 `1.3.0`으로 바꾼다. 기대 동작은 그대로다.

### 1.3.0 -> 1.4.0

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 제거·이름 변경된 공개 API는 없다.

- compaction·branch summary가 고정 출력 상한 대신 모델 출력 한도를 쓰게 됐다(#9512, #9075).
  Picky는 `handle.compact()`로 Pi compaction을 그대로 부르므로 수정만 상속한다.
  `generateSummary()`의 `reserveTokens` 무시 변경은 Picky가 그 함수를 직접 부르지 않아 영향이 없다.
- `before_provider_headers`에서 attribution 헤더가 빠진 변경은 Picky가 그 이벤트를 쓰지 않아
  영향이 없다. `picky-fast-mode-extension.ts`는 `before_provider_request`만 쓴다.
- 재개 세션의 extension tool 활성화 수정(#11062)과 출력 한도 잘림 뒤 tool result 정리(#11227),
  공백 전용 tool 출력 400 수정(#8720), retry 대상 오류 추가는 upstream에서 그대로 상속한다.
  Picky 이벤트 정규화가 읽는 필드는 바뀌지 않았다.
- interactive mode의 동시 dialog 수정(#11166)은 TUI 경로다. Picky는 `ExtensionUIContext`를
  `extension-ui-bridge.ts`에서 직접 구현하므로 해당하지 않는다.
- `mcp.json` BOM 수정(#11191)은 `mcp.json`만 다룬다. `pi-global-settings-cas-storage.ts`의
  `stripBOM`은 `settings.json`용이라 그대로 둔다.
- lockfile 변화는 Pi 계열 패키지와 pi-tui의 CJK Markdown 수정이 가져온 `marked-cjk-friendly`뿐이다.
- `createLocalShellOperations`는 1.4.0에서도 cwd 검사 뒤 abort를 다시 확인하지 않는다.
  기존 패치를 `patches/pi-coding-agent@1.4.0.patch`로 옮긴다(내용 동일). Unreleased의
  macOS bash abort 수정(#11252)은 다른 경로(process group 종료)라 다음 bump에서 다시 확인한다.
- async task 특성 테스트의 SDK 버전 가드를 `1.4.0`으로 바꾼다. 기대 동작은 그대로다.

### 1.4.0 -> 1.5.0

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 제거·이름 변경된 공개 API는 없다.

- Breaking: tool 인자 검증이 `@earendil-works/pi-schema`로 바뀌어 `Type.Refine()`, `Type.BigInt()`,
  `Type.Undefined()`, codec, `Format.Set()`이 더 이상 적용되지 않는다. `agentd/src`의 도구 스키마는
  `typebox`에서 직접 가져온 JSON Schema 범위의 `Type.*`만 쓰고, TypeBox 검증 메시지 문구에 기대는
  코드도 없다. 모델이 보는 검증 실패 문구가 pi-schema 형식으로 바뀌는 것만 상속한다.
- `pi-ai`가 TypeBox를 다시 내보내지 않는다. agentd와 vendored provider는 `pi-ai`에서 타입
  (`Message` 등)만 가져오므로 영향이 없고, 사용자 확장의 `Type` import는 Pi 로더가 compat entry로 잇는다.
- MCP OAuth 기본값이 `clientRegistration: "auto"`(Client ID Metadata Document 우선)로 바뀌었다.
  `auto`는 `clientName`이 있으면 항상 동적 등록을 쓰는데(`offersClientMetadataDocument`), Notion
  프리셋(`NOTION_PRESET_CONFIG`)이 `clientName: "Picky"`를 주므로 Notion 로그인은 그대로 동적 등록이다.
  사용자가 Hub에서 추가한 다른 MCP 서버는 서버가 지원하면 CIMD로 로그인한다. 기존 등록 클라이언트는
  redirect URI가 같으면 유지된다.
- `picky-mcp.ts`가 공개 export 없이 읽는 내부 모듈(`extensions/mcp/config.js`, `core/mcp-servers.js`,
  `extensions/mcp/cli.js`, `core/auth-storage.js`)은 쓰는 export와 타입이 그대로다. `core/mcp-servers.js`에
  `isClientMetadataDocumentCallback`이 추가되고 `clientRegistration` 타입에 `"auto"`가 생긴 것뿐이다.
  `pi-mcp`의 OAuth 저장 타입도 바뀌지 않아 `picky-mcp-credentials.ts` 저장소와 호환된다.
- SDK 세션의 compaction이 저장된 OAuth 토큰을 명시적 API 키로 넘기던 문제(#11520), 세션 쓰기 실패 뒤
  메모리에만 남은 엔트리 때문에 재개 세션이 기록을 잃던 문제(#11460), 큰 tool call 스트리밍의
  delta별 재파싱(#9265), 같은 active tool을 다른 순서로 다시 설정할 때의 system prompt 재갱신(#11495)
  수정은 `handle.compact()`, 세션 저장, `setActiveToolsByName`/`setActiveTools` 경로로 그대로 상속한다.
- 신뢰가 필요한 리소스가 없는 프로젝트에서도 저장된 "Do not trust" 결정이 자동 신뢰보다 우선하게 된
  수정(#10947)은 `ctx.isProjectTrusted()`의 반환값에만 영향을 준다. Picky는 그 값을 `loadMcpConfig`에
  그대로 넘기므로 수정만 상속한다.
- 기본 OpenAI 모델 변경(`gpt-6.1-sol`)은 Picky가 `model-bundles.ts`로 모델을 직접 고르므로 영향이 없다.
  `pi.exec()` 수정은 agentd와 vendored provider가 그 API를 쓰지 않아 해당하지 않는다.
- lockfile 변화는 Pi 계열 패키지, 새 `pi-schema`, glob DoS 수정이 가져온 `minimatch` 11과
  `@isaacs/nonrecursive-glob-match`, 보안 권고에 따른 `undici` 8.12.3이다.
- macOS bash abort 수정(#11252)은 실행 중 명령의 process group을 먼저 멈추는 다른 경로다.
  `dist/core/tools/bash.js`는 1.4.0과 같고 cwd 검사 뒤 abort를 다시 확인하지 않으므로, 기존 패치를
  `patches/pi-coding-agent@1.5.0.patch`로 옮긴다(내용과 hash 동일).
- async task 특성 테스트의 SDK 버전 가드를 `1.5.0`으로 바꾼다. 기대 동작은 그대로다.

### 1.5.0 -> 1.5.1

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 패키지 root의 공개 API는 바뀌지 않았지만,
`picky-mcp.ts`가 읽는 내부 모듈 하나가 바뀌었다.

- 필수 수정: `core/mcp-servers.js`가 `mcpNamespace`와 `isLoopbackRedirectUri`를 더 이상 내보내지 않는다.
  `mcpNamespace`는 `@earendil-works/pi-mcp` 1.5.1의 공개 export(`dist/naming.js`, 구현 동일)로 옮겨졌다.
  `loadPiMcpInternals`는 이제 SDK 패키지 위치에서 Node 규칙대로 찾은 `pi-mcp` 사본의 `exports["."].import`
  entry에서 읽는다. SDK가 실제로 쓰는 사본과 같은 함수라 `mcp-auth.json` 키가 어긋나지 않고, agentd에
  직접 의존성을 늘리지 않는다. 수정 전에는 `picky-mcp.test.ts`와 `picky-mcp-credentials.test.ts` 14개가
  `Pi SDK MCP internals moved: mcpNamespace`로 실패했다. `isLoopbackRedirectUri`는 Picky가 쓰지 않는다.
- `dist/core/tools/bash.js`는 timeout 보고(`ShellTimeoutError`, #11613)만 바뀌었고 cwd 검사 뒤 abort를
  여전히 다시 확인하지 않는다. 패치 본문은 그대로 두고 hunk 위치만 옮겨
  `patches/pi-coding-agent@1.5.1.patch`로 다시 만든다.
- `cacheWarming` 기본값이 `"streaming"`에서 `"idle"`로 바뀌었다. Picky의 SDK 세션도 사용자 전역
  `settings.json`을 읽으므로, 값이 없으면 run 사이 최대 30분 동안 수지가 맞을 때만 prompt cache를 데운다.
  Pi CLI와 같은 설정을 공유하는 동작이라 그대로 상속한다.
- Anthropic message threads(#11545)가 `api.anthropic.com`에서 기본으로 켜진다. 이어 보내기 여부는
  system, tools, 이전 messages의 hash로 판단하므로, bootstrap 주입이나 `repairDanglingToolCalls`로
  기록이 바뀌면 전체 요청으로 돌아간다. 코드 변경은 없다.
- `PackageManager.update()`가 바뀐 패키지마다 `type: "result"` progress 이벤트를 보낸다.
  `package-operations.ts`는 `event.message`를 그대로 `packageOperationProgress`로 넘기므로
  `npm:foo 1.2.0 -> 1.3.0` 같은 줄이 Hub 진행 문구에 보인다.
- grep `readFile` 컨텍스트 경로 제거, read 도구 스트리밍, RPC 종료 처리(#11599), OAuth 갱신 중 종료 시
  저장 대기(#11692), 세션 runtime dispose가 active tool abort를 기다리는 수정(#9126)은 SDK 경로로 그대로
  상속한다. Picky는 `GrepOperations`/`ReadOperations`를 직접 구현하지 않는다.
- lockfile 변화는 Pi 계열 패키지와 새 Mermaid 렌더러 `lovely-mermaid` 0.3.3이다.
- async task 특성 테스트의 SDK 버전 가드를 `1.5.1`로 바꾼다. 기대 동작은 그대로다.

### 1.5.1 -> 1.5.2

공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md).
`pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. 공개 API 변경은 없다.

- "Fixed Anthropic OAuth requests reporting an outdated Claude Code version": `pi-ai`의
  `claudeCodeVersion`이 `2.1.322`가 되어 `patches/pi-ai@1.5.1.patch`(`2.1.321`)보다 높다. watchlist 조건대로
  pi-ai 패치를 지우고 `usage-limits-service.ts`의 `CLAUDE_USER_AGENT`를 `claude-cli/2.1.322`로 맞춘다.
- `dist/core/tools/bash.js`, `dist/core/auth-storage.js`, 번들 청크 `chunk-4KSTFUIK.js`가 1.5.1과 바이트 단위로
  같다. cwd 검사 뒤 abort를 다시 확인하지 않는 문제도 그대로라 패치를 내용과 hash 그대로
  `patches/pi-coding-agent@1.5.2.patch`로 옮긴다.
- 작업 폴더가 사라진 세션에서 `Continue`/`Fork`/`Cancel`을 묻는 변경(#11975)은 interactive mode와
  `ctx.switchSession()` 경로다. Picky는 `ctx.switchSession()`을 쓰지 않고 SDK 세션을 직접 열므로 영향이 없다.
- lockfile 변화는 Pi 계열 패키지 8개뿐이다.
- async task 특성 테스트의 SDK 버전 가드를 `1.5.2`로 바꾼다. 기대 동작은 그대로다.

### 1.5.2 -> 1.6.0

2026-11-21. 계기는 GPT-6.2의 캐시 변화다. OpenAI는 GPT-6.2부터 Responses API의 최상위 `instructions`를
`input` 뒤에 붙이고 매 요청 정가로 과금한다(공식 문서 Prompt caching, openai/codex #62312). Pi 1.5.2의
`openai-codex` 경로는 시스템 프롬프트를 `instructions`에 넣었으므로, Picky에서 GPT-6.2를 고르면 프롬프트
크기만큼 매 턴 캐시를 놓친다.

- "Fixed the `openai-codex` provider getting almost no prompt cache hits for the system prompt on GPT-6.2
  models" (#12273): `dist/api/openai-codex-responses.js`가 시스템 프롬프트를 `input` 맨 앞 `developer`
  항목으로 보내고 `instructions`를 보내지 않는다. 모델을 가리지 않는 변경이라 GPT-6.1 요청의 모양도 바뀐다.
  `openai`(API 키) 경로의 `openai-responses.js`에는 `instructions`가 없다.
- "Fixed changing the thinking level on the `openai-codex` provider invalidating the prompt cache on GPT-6
  models" (#12269): Picky 코드 변경 없이 들어온다.
- `openai`, `azure`, `openai-codex`의 기본 모델이 `gpt-6.2-sol`이 됐다. Picky는 모델을 직접 고르므로
  (`domain/model-bundles.ts`, `runtime/task/routing/config.ts`) 영향이 없다. 이 두 곳의 `gpt-6.1-sol`을
  6.2로 올리는 것은 제품 결정이라 이 bump에 넣지 않았다.
- Breaking: 확장 컴포넌트의 `render()`가 `readonly string[]`을 돌려준다. `tsc`가 통과해 Picky 쪽 수정은 없다.
- `AgentSession.reload()`가 `bindExtensions({})`로 묶인 호스트에서도 `session_start`를 내보낸다. Picky의
  reload 뒤 async task provider 재협상 테스트(`async-task-runtime.integration.test.ts`)가 그대로 통과한다.
- Esc로 끊긴 도구 호출 묶음에서 시작하지 못한 호출도 "Operation aborted" 결과를 받는다(#9986).
  `repairDanglingToolCalls`는 그대로 둔다. 결과가 이미 있으면 아무것도 하지 않는다.
- `find` 도구의 경로 패턴이 검색 폴더 기준이 됐다(#12066). 모델이 쓰는 도구의 동작 변화이고 Picky 코드는
  `find`를 부르지 않는다.
- `dist/core/tools/bash.js`와 `dist/core/auth-storage.js`가 1.5.2와 달라져 패치를 다시 만들었다
  (`patches/pi-coding-agent@1.6.0.patch`). 내용은 같다: cwd 검사 뒤 abort 재확인, `auth.json` 경로 네 곳의
  `PI_CODING_AGENT_AUTH_PATH`. 번들 청크는 `chunk-NV3NPOPF.js`로 이름이 바뀌었다. 두 문제 모두 upstream에
  그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile 변화는 Pi 계열 패키지 9개와 그 의존성 `openai`, `@google/genai`, `undici`다.
- async task 특성 테스트의 SDK 버전 가드를 `1.6.0`으로 바꾼다. 기대 동작은 그대로다.

### 1.6.0 -> 1.7.0

2026-11-30. 공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의
1.6.1과 1.7.0. `pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. Picky 코드의 필수 수정은 없다.

- Breaking(1.6.1): `showCacheMissNotices`와 `SettingsManager.getShowCacheMissNotices()`/`setShowCacheMissNotices()`가
  `notices.*` 네 설정으로 바뀌었다. Breaking(1.7.0): 설치 telemetry(`enableInstallTelemetry`, `PI_TELEMETRY`)가
  없어졌다. agentd, vendored provider, `pi-extensions/` 어디서도 이 이름을 쓰지 않는다.
- `ctx.ui.select()`/`confirm()`/`input()`의 새 `blockedKind` 옵션은 터미널 program status(OSC 7501)용이다.
  `extension-ui-bridge.ts`는 `signal`과 `timeout`만 읽으므로 무시된다.
- bash 도구가 전체 출력 파일을 못 쓰면 크래시 대신 `fullOutputError`(details)와 `full_output_error`(구조화 출력)를
  남긴다. Picky는 `fullOutputPath`만 읽어 `PickyToolCallCard.swift`와 `user-bash-format.ts`에 보여 주고, 저장에
  성공하면 그 값은 그대로다. 실패 이유를 HUD에 보여 주는 것은 하지 않았다.
- `getProviderAuthStatus()`가 실패하는 `!command` 키에 `{ configured: false, source: "stored" }`를 돌려준다.
  `pi-oauth-service.ts`는 반환값을 그대로 넘기므로 수정만 상속한다.
- `createAgentSessionServices()`가 잘못된 `models.json`을 `diagnostics` 경고로 돌려준다. Picky는 diagnostics를
  `pi diagnostic:` 로그 줄로만 남긴다(`reportDiagnostics`).
- `--agent-dir`과 OSC 7577 resume은 Pi가 출력하는 명령에만 붙는다. Picky의 "Copy resume command"는
  `PickyPiTerminalCommand.makeCliResumeCommand`가 세션 파일 경로로 직접 만들므로 바뀌지 않는다.
- `openai-codex`가 GPT-6 요청을 고른 thinking level과 상관없이 `medium`으로 시작하던 문제(#12361), GPT-6.2 WebSocket
  만료 뒤 reasoning을 `prefix_mismatch`로 버리던 문제(#12367), 일시적 provider 실패 재시도 확대, 큰 세션 파일과
  MCP 이벤트를 줄마다 다시 훑던 문제(#12224)는 코드 변경 없이 상속한다.
- T3/T4 결합 지점: `pi-agent-core`의 `agent-loop.js`, `agent.js`는 1.6.0과 같다. `agent-session.js`는 bash 결과에
  `fullOutputError`를 더한 한 줄, `session-manager.js`는 compaction 뒤 엔트리 복사와 줄 읽기 방식만 바뀌었다.
  `docs/pickle-input-routing.md`가 "Pi 1.6.0 facts"로 기대는 큐 동작은 1.7.0에서도 그대로다.
- 패치: `dist/core/tools/bash.js`와 `dist/core/auth-storage.js`가 바뀌어 `patches/pi-coding-agent@1.7.0.patch`로
  다시 만들었다. 내용은 같다(cwd 검사 뒤 abort 재확인, MCP 로그인 `signal`, `auth.json` 경로 네 곳의
  `PI_CODING_AGENT_AUTH_PATH`). 번들 청크는 `chunk-ARDROFM7.js`로 이름이 바뀌었다. 세 문제 모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile 변화는 Pi 계열 패키지 9개와 pi-ai가 고정한 `@google/genai` 3.6.1(2.32.0에서), `@aws-sdk/credential-provider-node`
  3.972.82다. Picky는 둘 다 직접 쓰지 않는다.
- async task 특성 테스트의 SDK 버전 가드를 `1.7.0`으로 바꾼다. 기대 동작은 그대로다.

### 1.7.0 -> 1.8.0

2026-12-04. 공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의
1.8.0. `pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. Picky 코드의 필수 수정은 없다. 동작이 달라지는 곳은
되돌리기 목록의 답 없는 최신 메시지와, 다른 폴더에서 온 세션의 `/new` 저장 위치 두 가지다.

- Breaking: `SessionManager.open(path)`를 `sessionDir` 없이 부르면 `/new`·`/fork`·`/clone`이 연 파일의 폴더가 아니라
  세션 cwd의 기본 폴더(`~/.pi/agent/sessions/<encoded-cwd>/`)에 새 파일을 만든다. `pi-session-resume.ts`가
  `SessionManager.open(file, undefined, cwd)`로 여니 해당한다. Picky에서 `runtime.newSession()`은 입력창의 `/new`
  (`pi-builtin-slash-commands.ts`)에서만 불리고, 새 파일 경로는 `session_replaced`로 다시 읽으므로 폴더를 가정하는
  코드는 없다. 달라지는 경우는 파일이 cwd의 기본 폴더 밖에 있을 때뿐이다. handoff·복제 스냅샷
  (`snapshotPiSessionFile`이 원본 폴더에 둔다)을 다른 cwd로 이어 가는 Pickle에서 `/new`를 하면 새 파일이
  원본 폴더 대신 그 Pickle cwd의 기본 폴더에 생긴다. 메인 에이전트의 새 대화는 `sessionFilePath`를 비우고
  `SessionManager.create(cwd)`로 새 핸들을 만들기 때문에 `conversation_history`가 읽는 폴더는 전과 같다.
- 세션을 열거나 만들 때 세션 폴더를 만들지 않고 첫 파일을 쓸 때(첫 user·assistant 메시지) 만든다.
  `SessionManager.create(cwd)` 직후에는 폴더가 없을 수 있다. `seedUnwrittenSessionFile`은 폴더를 직접 만들고,
  `conversation_history`의 `readdir(dirname(sessionFile))`는 턴 안(파일이 이미 있을 때)에서만 불린다.
- Breaking 나머지 둘은 해당하지 않는다. `getShellConfig()`의 `commandTransport: "env"`(`SHELL_COMMAND_ENV_VAR`)는
  Windows의 Git Bash 경로이고 agentd, vendored provider, `pi-extensions/`는 `getShellConfig()`를 부르지 않는다.
  `openrouter-images` -> `openrouter-chat-images` 이름 변경은 codemode 이미지 생성용이고 Picky는 두 이름을 쓰지 않는다.
- `navigateTree()`가 현재 leaf인 user·custom 메시지를 고르면 부모로 옮기고 텍스트를 돌려준다(전에는 아무것도
  하지 않았다). 되돌리기 목록(`rewind-targets.ts`)은 답이 없는 최신 user 메시지를 선택 가능으로 보여 주는데,
  1.7.0에서는 그 항목을 골라도 `rewindPiSessionToEntry`가 이동도 텍스트도 없는 결과를 받았다. 1.8.0부터 그 메시지
  앞으로 되돌리고, 텍스트를 입력창에 돌려주고, 되돌리기 취소도 된다. 코드 변경 없이 들어오며
  `pi-sdk-runtime-rewind-persistence.test.ts`에 이 경우를 더했다(1.7.0에서 실패, 1.8.0에서 통과).
  `undoPiSessionRewind`가 부모에 내린 뒤 `branch()`로 정확한 항목에 맞추는 동작은 그대로 필요하다.
  `session_before_tree`의 `entriesToSummarize`·`commonAncestorId` 변경은 요약 없이 부르는 Picky에 해당하지 않는다.
- 같은 tick에 idle 세션에 닿은 `prompt()` 두 개 중 둘째가 `Agent is already processing a prompt`로 실패하던
  문제(#12186)가 고쳐져, 둘째는 `streamingBehavior`대로 첫 run에 queue된다. `followUp()`·`steer()`는 항상
  `streamingBehavior`를 넘기므로 그런 메시지가 버려지지 않고 queue에 들어간다. `streamingBehavior` 없이 보내는
  `interrupt()`와 초기 prompt는 같은 경합에서 `preflightResult` 전에 `Agent is already processing. Specify
  streamingBehavior ...`로 거절된다. `isTransientAgentBusyError`는 두 문구를 모두 잡는다. `preflightResult`의
  `queued`·`started`·`handled` 순서는 그대로다.
- T3/T4 결합 지점: `pi-agent-core`의 dist는 1.7.0과 바이트 단위로 같다(`agent-loop.js`, `agent.js`).
  `docs/pickle-input-routing.md`가 기대는 큐 동작은 1.8.0에서도 그대로다. `agent-session.js`는 위 `prompt()`·
  `navigateTree()` 변경과 `appendUsage` action뿐이고, 이벤트 종류와 필드는 바뀌지 않았다.
- `pi.appendUsage()`(#12654)가 생겨 확장이 subagent 같은 별도 세션의 사용량을 `usage` 엔트리로 남길 수 있다.
  엔트리 종류 자체는 cache warming이 이미 쓰던 것이다. Picky는 쓰지 않았다. vendored subagent provider는
  이를 부르지 않고, Hub 통계(`hub-statistics-service.ts`의 `piUsageEntry`)는 assistant 메시지의 usage만 센다.
  Pickle이 부른 subagent의 사용량을 통계에 넣으려면 vendored provider 패치와 `usage` 엔트리 집계 규칙이 함께 필요하다.
- MCP `2026-07-28`(stateless), 서버 항목의 `"protocol"`, `mcp.json`의 `"$schema"`는 `createMcpExtension`으로 그대로
  들어온다. `mcp-server-admin.ts`와 Hub 편집 폼(`PickyMcpServerEditorDraft`)은 모르는 항목 필드를 그대로 넘기고
  파일 전체를 다시 써도 최상위 키를 보존하므로 `protocol`과 `$schema`가 지워지지 않는다. `validateMcpServerConfig`는
  이제 `protocol`이 `auto`·`2026-07-28`이 아니면 거절한다. 서버 instructions는 두 프로토콜 경로 모두에서 채워져
  `mcp-server-summaries.ts`가 읽는 값은 그대로다.
- `picky-mcp.ts`가 공개 export 없이 읽는 내부 모듈은 쓰는 export가 그대로다. `extensions/mcp/config.js`에
  `OVERRIDE_KEYS`, `core/mcp-servers.js`에 `MCP_EXPOSURES`·`MCP_EXPOSURE_ALIASES` export가 더해졌고, 설정 타입이
  새 `core/mcp-config-schema.js`에서 파생된다. `extensions/mcp/cli.js`, `core/auth-storage.js`, `pi-mcp`의
  `mcpNamespace`(`dist/naming.js`)는 1.7.0과 바이트 단위로 같다.
- 같은 프로세스에서 OpenAI Codex·Anthropic 두 번째 로그인이 `State mismatch.`로 실패하던 문제(#12724)가
  고쳐졌다. 한 daemon에서 provider당 계정을 여럿 추가하는 `pi-oauth-service.ts` 경로가 수정을 그대로 상속한다.
  Picky 쪽 우회 코드는 없었다.
- Codex WebSocket 세션이 컨텍스트가 커진 뒤 매 턴 전체 기록을 다시 보내던 문제(#12444), 로드된 skill마다
  `SKILL.md` 전체를 세션별로 메모리에 잡고 있던 문제(#12649), Google `MALFORMED_RESPONSE`·Bedrock throttling·
  `upstream SSE stream failed` 재시도, `@-`로 시작하는 파일 자동완성(#12719, `CombinedAutocompleteProvider`)은 코드
  변경 없이 상속한다.
- Anthropic 카탈로그에서 `claude-sonnet-4-5`가 빠졌다. Picky가 고정해 쓰는 모델(`model-bundles.ts`,
  `runtime/task/routing/config.ts`)은 모두 남아 있다. `picky pickle-model` 도움말 예시가 그 모델을 가리켜
  `claude-sonnet-5-5`로 바꿨다.
- 패치: `dist/core/tools/bash.js`가 바뀌어(`env` transport) abort 재확인 hunk를 새 문맥에 다시 만들었다.
  `dist/core/auth-storage.js`, `dist/extensions/mcp/cli.js`, `cli.d.ts`는 1.7.0과 바이트 단위로 같아 hunk를 그대로
  두었다. 번들 청크는 `chunk-H5S7TE7A.js`로 이름이 바뀌었고 `auth.json` 경로는 같은 네 곳이다. 설치 뒤 원본
  tarball과 다른 파일이 이 다섯 개뿐임을 확인했다(`patches/pi-coding-agent@1.8.0.patch`). 세 문제(cwd 검사 뒤 abort,
  MCP 로그인 `signal`, 자격 증명 파일 경로) 모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile 변화는 Pi 계열 패키지 8개와 Pi가 고정한 `cross-spawn` 7.1.2(GHSA-ghv9-86vm-4v8m), `minimatch` 11.0.9
  (GHSA-cf2h-pxjq-68xw 외), 그 의존성 `@isaacs/nonrecursive-glob-match` 1.1.0이다. `pi-coding-agent`와 `pi-mcp`가
  `pi-schema`를 직접 의존하게 됐다.
- async task 특성 테스트의 SDK 버전 가드를 `1.8.0`으로 바꾼다. opt-in인 host 특성 하니스
  (`async-task-host.integration.test.ts`)를 vendored provider를 대상으로 SDK 1.8.0에서 돌려 기대 동작이 그대로임을
  확인했다(`PICKY_TEST_EXTENSION_ROOT=agentd/vendor/async-task-providers`, `-t "with picky SDK"`).

### 1.8.0 -> 1.9.0

2026-12-10. 공식 근거: [Pi CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의
1.9.0. `pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다. Breaking 항목은 없다. 사용자가 고른 새 기능인 Google AI Ultra
plan(`google-ai-ultra`, [#12614](https://github.com/earendil-works/pi/pull/12614))을 Picky 계정 연결까지 반영했다.

- Google AI Ultra plan: `pi-ai`의 `googleAiUltraProvider(client)`는 `builtinProviders()`에 들지 않고,
  `pi-coding-agent`의 `ModelRuntime.create()`가 Pi의 Google OAuth 클라이언트(`core/client-identity.js`의
  `PI_GOOGLE_AI_ULTRA_CLIENT`)로 직접 더한다. Picky의 모든 `ModelRuntime`(세션, OAuth 서비스, 사용량 자격 증명)이 같은
  경로로 이 provider를 갖는다. Pi 주석은 "Google approved this client for pi only. Forks and other apps must register their
  own client"라고 적는다. Picky는 Pi SDK 런타임 그대로 요청하므로 이 클라이언트를 쓰지만, Google이 Picky를 별도 앱으로
  볼지는 확인하지 않았다. 자체 클라이언트가 필요해지면 `ModelRuntime` 밖에서 `googleAiUltraProvider(client)`를 등록해야 한다.
- Picky 반영: `ACCOUNT_PROVIDER_IDS`와 `PiOAuthProviderIdSchema`에 `google-ai-ultra`를 더해 Claude·ChatGPT와 같은 계정
  여러 개·전환 규칙을 쓴다. 계정 식별은 Google OpenID userinfo(`sub`, email)를 읽는다(`provider-account-identity.ts`).
  자격 증명은 `{ access, refresh, expires, dpopKey, dpopNonce? }`이고 `isOAuthCredential`이 그대로 받아들인다.
  refresh token은 이 기기에서 만든 DPoP 키에 묶이며 Google이 7일 뒤 끝낸다(`invalid_grant` -> "Run /login").
  `picky account-list`·`account-switch`가 `google-ai-ultra`(`google`, `gemini`, `ultra`)를 받는다. 모델 목록은
  `getAvailable()`로 Gemini 4 Hydrogen·Neon·Carbon(1.11.0부터 숫자 없이 `Gemini Hydrogen` 등, ID는 그대로), Gemini 3.5 Flash-Lite가 로그인 뒤 그대로 나온다.
- 오류: `api/google-interactions-errors.js`의 문구(적격 요금제 없음, Pi에서 사용 불가, `Please sign in again.`(1.12.0 전에는
  `Run /login to sign in again.`), 월 한도)는 `failed-turn-presentation.ts`가 `googleAiUltra*` 코드로 바꿔 앱·PWA가 Picky 문장으로 보여 준다. Pi 문구는
  `errorMessage`와 `params.detail`에 그대로 남고, 월 한도의 초기화 시각만 detail에서 읽는다. 전달 전 거절
  (`Authentication failed for "google-ai-ultra"`)은 전처럼 `providerAuthRequired`다.
- 반영하지 않음: 사용량 카드와 `picky usage`. Google은 Ultra 요금제의 남은 한도를 읽을 API를 두지 않고 한도 초과 429에만
  초기화 시각을 실어 보낸다. 모델 묶음(`model-bundles.ts`)과 Task 기본 프리셋(`runtime/task/routing/config.ts`)에 Gemini를
  넣는 일은 어떤 모델이 어느 단계에 맞는지의 제품 결정이라 하지 않았다. Ultra로만 시작하면 모델은 자동으로 남고 Pi 기본
  (`gemini-4-hydrogen`, 1.11.0부터 `gemini-helium`)을 쓰며, Task는 부모 모델을 단계별 thinking으로 다시 쓴다. 온보딩 계정 단계에는 넣지 않았다
  (약관 안내와 Pro 미지원 설명이 있는 설정의 계정 연결에서 연결한다).
- codemode: 연결된 MCP 서버가 `mcp_servers` 섹션에서 새 `codemode` 섹션으로 옮겨 가고(`extensions/mcp/index.js`), 연결 전
  첫 턴이 지난 세션은 다음 턴에 섹션 변경 한 건을 대화에 덧붙인다. 머리는 그대로라 프롬프트 캐시를 다시 쓰지 않는다. 두
  섹션 모두 `mcpServerSummary(entry.config.description, instructions)`를 읽으므로 `mcp-server-summaries.ts`의 요약 기억은
  계속 유효하다. `mcp-server-summaries.integration.test.ts`를 새 섹션 모양에 맞췄다(덧붙는 업데이트 1건과 그 안의 같은
  요약을 확인한다). `codemode.inlineBudget` 기본값 0, `api()` 조회, 설명 축소는 Pi 기본 동작으로 상속한다.
- T3/T4 결합 지점: `pi-agent-core` dist는 1.8.0과 바이트 단위로 같다. `agent-session.js`는 `getAllTools()`의
  `outputSchema` 한 줄뿐이고 이벤트 종류·필드는 그대로다. `picky-mcp.ts`가 읽는 내부 모듈(`extensions/mcp/config.js`,
  `extensions/mcp/cli.js`, `core/mcp-servers.js`, `core/auth-storage.js`)은 1.8.0과 바이트 단위로 같다. Anthropic,
  OpenAI Codex, Google 카탈로그는 바뀌지 않았다.
- 그대로 상속: MCP `direct` 도구의 거부되는 파라미터 이름(`$vectorSearch`) 때문에 모든 요청이 실패하던 문제, stdio MCP
  서버의 helper 프로세스가 남던 문제, MCP OAuth 콜백 서버의 잘못된 요청 처리, `/model` label·rank(Picky는 UI를 쓰지 않음).
- 패치: `dist/core/tools/bash.js`, `dist/core/auth-storage.js`, `dist/extensions/mcp/cli.js`, `cli.d.ts`가 1.8.0과 바이트
  단위로 같아 hunk를 그대로 옮겼다. 번들 청크는 `chunk-BSQJW2T4.js`로 이름이 바뀌었고 `auth.json` 경로는 같은 네
  곳이다. 설치 뒤 원본 tarball과 다른 파일이 이 다섯 개뿐임을 확인했다(`patches/pi-coding-agent@1.9.0.patch`). 세 문제
  모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile 변화는 Pi 계열 패키지 8개(`pi-telemetry` 포함)뿐이고 새 transitive 의존성은 없다.
- async task 특성 테스트의 SDK 버전 가드를 `1.9.0`으로 바꾼다. `pi-agent-core`가 바이트 단위로 같아 기대 동작은 1.8.0과
  같다.

### 1.9.0 -> 1.9.1

2026-12-11. 공식 근거: [Pi 1.9.1 릴리스](https://github.com/earendil-works/pi/releases/tag/v1.9.1)와
[CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의 1.9.1. 패치 릴리스이고
Breaking 항목은 없다. `pi-ai`, `pi-coding-agent`, `pi-tui`만 함께 올린다.

- `model` 섹션: Pi가 시스템 프롬프트에 요청이 가는 모델을 `model` 섹션(`You are powered by the model ...`)으로 넣고, 모델을
  바꾸면 따라 바꾼다(`core/system-prompt.js`의 `renderModel`, `agent-session.js`의 `_promptModel`). Picky의 섹션 이름
  (`picky_main_agent`, `vault`, `memory_layer`, `docs`, `task_worker`)과 겹치지 않는다. Pi 기본 섹션이라 다른 섹션과
  같은 길을 탄다: 모델을 바꾸면 머리는 그대로이고 섹션 변경 한 건이 대화에 덧붙는다(`system_changed`가 아니다). 이미
  있던 세션은 1.9.1에서 첫 턴에 `model` 섹션 추가 한 건을 덧붙인다. `prompt-sections.integration.test.ts`에 모델 전환
  케이스를 더했다. Picky 런타임 계약·Task 워커 지시·가상 회의 프롬프트에는 모델 이름을 적는 곳이 없어 정리할 중복이
  없다. 캐시 만료 알림(`prompt-cache-lifetime.ts`)은 요청 시각과 TTL만 보므로 영향이 없다.
- 그대로 상속: stdio MCP 서버의 launcher가 끝나고 다른 프로세스가 출력을 붙든 채 남으면 종료·`/reload`·서버 끄기가 멈추던
  문제([#12749](https://github.com/earendil-works/pi/issues/12749)). `pi-mcp`의 `transports/stdio.js`(번들 청크에도 같은
  코드)가 SIGKILL 시점에 stdout/stderr를 닫아 약 2.5초 안에 끝난다. Picky가 MCP를 켜고 끄는 길은 `mcp.json` 변경 ->
  `mcpServersChanged` -> `reloadPlugins` -> `ResourceReloadScheduler`의 Pi `reload()`라 코드 변경 없이 들어온다. 이 문제만을
  위한 우회 코드는 없었다. `RESOURCE_RELOAD_TIMEOUT_MS`(30초)는 서드파티 확장 시작 코드도 감싸므로 유지한다. 데몬
  종료(`main.ts`)는 세션 dispose를 기다리지 않고 `shutdown-policy.ts`의 한도로 끝나므로 바뀌는 것이 없다. Notion 커넥터는
  HTTP MCP, Google은 REST라 이 수정과 무관하다. 같은 이슈의 Windows wrapper 정리, `/export` 토큰 집계, 긴 transcript
  리사이즈, Bun `pi update`는 Picky가 쓰지 않는 경로다.
- 해당 없음: Radius 멤버십(`radius` provider)과 기본 모델 변경(`balanced` -> `deepseek-v4.1-flash`). 저장소에 `radius`
  provider 참조가 없고, `balanced`는 Picky Task 단계 이름일 뿐 Radius 가상 모델과 무관하다. provider 추가는 하지 않았다.
- 카탈로그: GitHub Copilot·Hugging Face·OpenCode·OpenRouter·Radius에서 빠진 모델 ID를 Picky 코드가 쓰지 않는다. Anthropic,
  OpenAI Codex, Google 카탈로그는 바뀌지 않았다.
- T3/T4 결합 지점: `pi-agent-core` dist는 1.9.0과 바이트 단위로 같다. `agent-session.js`의 차이는 `model` 섹션뿐이고 이벤트
  종류·필드는 그대로다. `picky-mcp.ts`가 읽는 내부 모듈(`extensions/mcp/config.js`, `extensions/mcp/cli.js`,
  `core/mcp-servers.js`, `core/auth-storage.js`)과 `pi-mcp`의 `dist/naming.js`는 바이트 단위로 같다.
- 패치: `dist/core/tools/bash.js`, `dist/core/auth-storage.js`, `dist/extensions/mcp/cli.js`, `cli.d.ts`가 1.9.0과 바이트
  단위로 같아 hunk를 그대로 옮겼다. 번들 청크는 `chunk-5I3ZKBC3.js`로 이름이 바뀌었고(stdio 종료 수정이 들어간 같은 청크),
  패치가 고치는 첫 줄과 끝은 그대로라 hunk가 그대로 맞는다. 설치 뒤 원본 tarball과 다른 파일이 이 다섯 개뿐임을
  확인했다(`patches/pi-coding-agent@1.9.1.patch`). 세 문제 모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile 변화는 Pi 계열 패키지뿐이고 새 transitive 의존성은 없다.
- async task 특성 테스트의 SDK 버전 가드를 `1.9.1`로 바꾼다. `pi-agent-core`가 바이트 단위로 같고 `agent-session.js`의
  큐·이벤트 경로가 그대로라 기대 동작은 1.9.0과 같다.

### 1.9.1 -> 1.10.0

2026-12-12. 공식 근거: [Pi 1.10.0 릴리스](https://github.com/earendil-works/pi/releases/tag/v1.10.0)와
[CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의 1.10.0. `pi-ai`,
`pi-coding-agent`, `pi-tui`만 함께 올린다. 사용자가 ChatGPT 계정의 기본 모델을 GPT-6.3 Astra로 옮기기로 정했다.

- Breaking(`codemode`의 `reachesTools`가 도구를 돌려주지 않음): 영향 없음. Picky와 vendored async-task provider 어디에도
  `reachesTools`를 읽거나 `tool_call` 처리기에서 도구를 늦게 등록하는 코드가 없다. `pi.registerPendingNamespace()`도 쓰지
  않는다. MCP 서버는 Pi의 MCP 확장이 직접 pending namespace로 등록한다.
- MCP 연결 중 표시: `codemode`·`deferred` 도구를 가진 서버는 연결되기 전부터 `codemode` 섹션에
  `- mcp__docs (connecting: its tools are not listed yet; a call to one by name waits for it)`로 나오고, 연결되면 표시가
  빠진 줄로 섹션 변경 한 건이 대화에 덧붙는다(`mcp_servers` 섹션에는 실패·로그인 필요 서버만 남는다). 연결 중 줄도
  `mcpServerSummary(entry.config.description, ...)`를 읽어 `mcp-server-summaries.ts`가 넘긴 요약이 붙으므로 머리는 연결
  전후로 같다. `mcp-server-summaries.integration.test.ts`의 기대 문자열을 연결 중 줄로 바꿨다(머리 동일, 덧붙는 업데이트
  1건과 같은 요약 확인은 그대로).
- 모델 전환 뒤 `before_agent_start`(`event.systemPrompt`, `systemPromptOptions`)가 예전 모델 이름을 보던 문제: 그대로 상속.
  `agent-session.js`의 `_currentBaseSystemPromptOptions()`가 같은 `_baseSystemPromptOptions` 객체의 `model`만 고쳐 넘기므로
  `setPromptSection`이 고치는 `sections`도 같은 객체다. 사용자 확장이 프롬프트를 바꾸는 세션에서 모델을 바꾸면 새 모델
  이름이 머리에 들어가는지 `prompt-sections.integration.test.ts`에 케이스를 더했다(1.9.1에서는 이전 모델 이름).
- GPT-6.3 Astra(`gpt-6.3-astra`, `openai`·`openai-codex`): Task 자동 프리셋(`runtime/task/routing/config.ts`)의 Powerful을
  `gpt-6-astra`에서 옮겼고, `openai-codex`의 Balanced(medium)도 `gpt-6.1-sol`에서 옮겼다(`openai` Balanced는 `gpt-6.1-sol`).
  ChatGPT 모델 묶음(`model-bundles.ts`, Swift `PickyModelBundle`)은 메인 에이전트(off)·새 Pickle(medium)·Task
  Balanced(medium)·Powerful(high)을 `gpt-6.3-astra`로, Fast와 회의 노트는 `gpt-6-luna`로 둔다. 이 모델은 `thinkingLevelMap.off`·`minimal`이 `null`이라(`openai-codex`는 `minimal`을 `low`로 보낸다)
  thinking off가 없다. 세션 경로(메인 에이전트, Pickle, Task RPC 워커의 `set_thinking_level`)는 Pi의
  `clampThinkingLevel`이 `off`를 가장 낮은 단계로 올린다. 세션 없이 부르는 `PiTextCompleter.complete`는 `off`를
  `reasoning` 생략으로 보내 provider 기본값을 받았으므로, `PiTextStreamer`의 규칙(`reasoningFor`, off가 없는 모델은
  `minimal`을 요청해 Pi가 가장 낮은 단계로 올림)을 함께 쓰게 했다. `pi-contract.test.ts`가 실제 카탈로그의 GPT-6.3 Astra로
  메인 에이전트의 `off`가 `minimal`로 올라가는지, `pi-text-completer.test.ts`가 completer 요청을 확인한다.
- `claudeCodeToolNames`: `pi-ai`의 Anthropic 옵션(`anthropicProvider(settings)`, `anthropicMessagesStreams`)이 새로 생겼다.
  기본값 `true`가 1.9.1 동작(OAuth 요청에서 도구를 Claude Code 이름으로 보냄)과 같다. Picky는 설정하지 않으므로 Claude
  구독 요청 모양은 그대로다.
- 그대로 상속: 캐시 미스 알림이 반환 모델 ID가 다른 provider에서 모델 전환을 탓하던 문제, 심링크로 같은 `AGENTS.md`가
  두 번 들어가던 문제, Qwen Token Plan thinking 토글. 해당 없음: llama.cpp thinking 단계, 긴 transcript 렌더링(`pi-tui`),
  Pi -> Radius 안내 제거.
- 카탈로그: OpenRouter·Vercel AI Gateway에서 빠진 모델 ID(`openai/o3` 등)를 Picky 코드가 쓰지 않는다. Anthropic과 OpenAI
  Codex 카탈로그는 `gpt-6.3-astra` 추가뿐이다.
- T3/T4 결합 지점: `pi-agent-core` dist는 1.9.1과 바이트 단위로 같다. `agent-session.js`의 차이는 위의 프롬프트 옵션뿐이고
  이벤트 종류·필드는 그대로다. `picky-mcp.ts`가 읽는 내부 모듈(`extensions/mcp/config.js`, `extensions/mcp/cli.js`,
  `core/mcp-servers.js`, `core/auth-storage.js`)과 `pi-mcp`의 `dist/naming.js`, `core/system-prompt.js`는 바이트 단위로 같다.
- 패치: `dist/core/tools/bash.js`, `dist/core/auth-storage.js`, `dist/extensions/mcp/cli.js`, `cli.d.ts`가 1.9.1과 바이트
  단위로 같아 hunk를 그대로 옮겼다. 번들 청크는 `chunk-SZMATOSV.js`로 이름이 바뀌었고(첫 줄 import 포함) `auth.json`
  경로는 같은 네 곳이라 같은 치환으로 hunk를 다시 만들었다. 설치 뒤 원본 tarball과 다른 파일이 이 다섯 개뿐임을
  확인했다(`patches/pi-coding-agent@1.10.0.patch`). 세 문제 모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile 변화는 Pi 계열 패키지뿐이고 새 transitive 의존성은 없다.
- async task 특성 테스트의 SDK 버전 가드를 `1.10.0`으로 바꾼다. `pi-agent-core`가 바이트 단위로 같고 `agent-session.js`의
  큐·이벤트 경로가 그대로라 기대 동작은 1.9.1과 같다.

### 1.10.0 -> 1.11.0

2026-12-22. 공식 근거: [Pi 1.11.0 릴리스](https://github.com/earendil-works/pi/releases/tag/v1.11.0)와
[CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의 1.11.0. `pi-ai`,
`pi-coding-agent`, `pi-tui`만 함께 올린다. 사용자가 Claude Opus 5.6 출시에 맞춰 Opus 5.5 기본값을 5.6으로 옮기기로 정했다.

- `@` 파일 자동완성(필수 대응): `CombinedAutocompleteProvider`의 파일 항목이 `@`를 `trigger`로 표시하고, Pi의 `Editor`가 적용할 때
  그것을 본문에서 뺀다. 같은 릴리스에서 파일 도구가 경로 앞의 `@`를 더 이상 떼지 않는다(1.10.0의 `path-utils`는
  `stripAtPrefix: true`). Picky 컴포저는 데몬의 `applyCompletion`으로 적용하고 `trigger`는 프로토콜을 건너지 않으므로, 그대로
  두면 본문에 `@src/a.ts`가 남고 모델이 그 경로로 `read`를 부르면 실패한다. `runtime/autocomplete-trigger.ts`가 마지막으로
  제안한 항목의 `trigger`를 기억했다가 적용 결과에서 뺀다. 폴더 항목(`@src/`)은 `@`를 남긴다: 컴포저는 `@`로 시작하는 토큰만
  다시 묻기 때문에 폴더 안으로 이어서 찾으려면 필요하고, 거기서 고른 파일이 `@`를 뺀다. `extension-ui-bridge.test.ts`가 Pi의
  `applyCompletion`으로 파일·따옴표 경로·폴더와 확장의 `@` 멘션을 확인한다. Swift 컴포저는 데몬이 돌려준 줄과 커서를 그대로
  쓰고 `@` 토큰에서만 다시 묻는다(`PickyComposerAutocompletePolicy`). `ecde9774` 이후 쓰이지 않던 Swift 자체 파일 멘션
  정책(`PickyFileMentionAutocompletePolicy`, `@path`를 넣던 규칙)은 지웠다. 실제 Opus 5.6 요청으로 `src/app.ts`라고만 적은
  프롬프트에서 모델이 `read`로 파일을 읽는 것을 확인했다.
- `ModelRuntime.dispose()`(기능 반영, #11692): 계정이 바뀌어 교체된 OAuth 상태 런타임을 `PiOAuthService`가 settle 대신
  dispose한다. 교체된 런타임이 예전 계정의 토큰 갱신을 새로 시작하지 않는다. 저장된 계정 로그인용 런타임도 로그인이 끝나면
  dispose한다. 종료 시에는 쓰이던 런타임을 settle만 한다(`credential-write-settle.ts`의 후속 메모를 정리). 세션 쪽은 Picky의
  세션 팩토리가 교체(/new, resume, fork)마다 새 `ModelRuntime`을 만들고 그 자리에서 요청 래퍼(prompt cache 진단, stream
  timing, 오프라인 대기)와 카탈로그 갱신(`pi-model-catalog-refresh.ts`, 런타임 키 `WeakMap`)을 새로 붙인다. Pi가 이전 런타임을
  dispose하고 Picky는 그것을 따로 잡지 않는다. `model-runtime-replacement.integration.test.ts`가 /new 뒤 이전 런타임만
  dispose되고 새 요청이 Picky 래퍼를 거치는지 확인한다.
- `credentials.store.reload` sniff 제거(간소화): Pi의 파일 기반 자격 증명 저장소는 `auth.json`의 revision이 바뀌면 다시 읽으므로
  공개 `ModelRuntime.refresh({ allowNetwork: false })`만으로 다른 곳에서 쓴 로그인·전환·로그아웃이 보인다(`auth-storage.js`는
  1.10.0과 같아 이전부터 그랬다). `reloadAuthentication`은 refresh만 부르고, `pi-contract.test.ts`의 private bridge 검사를 이
  동작 검사로 바꿨다. 계정 전환과 겹친 상태 조회, 전환 뒤 새 세션 런타임이 새 계정 토큰을 쓰는지는 `pi-oauth-service.test.ts`가
  확인한다.
- Claude Opus 5.6(`claude-opus-5-6`, `anthropic`): 카탈로그 항목의 비용·컨텍스트·`thinkingLevelMap`(`off`·`minimal`이
  `null`)·compat·`promptCache`가 Opus 5.5와 같다. Claude 모델 묶음(`model-bundles.ts`, Swift `PickyModelBundle`)의 메인
  에이전트·새 Pickle·Task Balanced·Powerful과 Task 자동 프리셋(`runtime/task/routing/config.ts`)의 Powerful을 5.6으로 옮겼다.
  메인 에이전트의 `off`는 5.5와 같이 Pi의 clamp로 `low`가 된다. 이미 Claude 묶음을 적용한 설정은 바꾸지 않으므로 5.5로 계속
  돌고, 묶음 선택은 사용자 지정으로 보인다. Claude Sonnet 5.6(`claude-sonnet-5-6`)도 Sonnet 5.5와 사양이 같아 Anthropic
  Task 자동 프리셋의 Balanced를 옮겼다(사용자 결정).
- Google AI Ultra: Pi 기본 모델이 `gemini-4-hydrogen`에서 `gemini-helium`으로 바뀌었다(`model-resolver.js`). Picky는 Ultra용
  기본값을 따로 두지 않으므로 Ultra로만 시작한 사용자는 Helium을 쓴다. 1.8.0 -> 1.9.0 노트에 표기를 더했다.
- 반영하지 않음: Radius 추천 기본 모델, `ToolDefinition.directCallError`, `markdown.showLinkUrls`는 Picky가 쓰는 경로가 아니다.
  `models.json`의 decision(classifier)·image 모델은 후속 과제다.
- `read` 이미지 결과에 파일 이름이 들어감(`Read image file assets/image/a.png [image/png]`): Swift `PickyToolCallCard`가 본문의
  첫 `image/…`를 형식으로 읽어 `image`라는 폴더가 있으면 `A.PNG`처럼 잘못 보였다. 대괄호 안 MIME 형식을 먼저 읽게 고쳤다.
- 그대로 상속: Claude 5.6의 strict 도구 거절·`schema_enforcement_failed` 재시도. Picky가 strict(`prefer`)로 보내는 도구는
  `PiTextCompleter`의 제출 도구(회의 노트·브리핑·후보, Pickle 이름, 메모리 정리)뿐이고 스키마에 JSON Schema 밖 키워드
  (`nullable`, `example`, `x-*`)가 없다. MCP 도구는 strict로 보내지 않는다. `Models.checkAuth()`가 OAuth 토큰을 갱신하지
  않음(#11692). 경로의 유니코드 처리: 임시 폴더 스모크에서 U+202F가 든 macOS 스크린샷 이름을 일반 공백으로, NFD로 저장된
  한글 이름을 NFC로, U+3000 이름과 `@types/...`를 그대로 `read`가 읽었고 `@src/a.ts`는 ENOENT였다. Picky에는 `@`를 떼거나
  공백을 정규화하는 우회 코드가 없다. `codemode` 뒤 도구를 직접 부를 때의 오류 문구: Picky는 `Tool ... not found` 문구에
  기대지 않는다. 모델
  요청의 User-Agent는 1.10.0과 같다(client 토큰은 pi.dev에만). 해당 없음: TUI 렌더링·에디터 성능, Windows 셸, `Spacer.render()`의
  `readonly` 반환(vendored 위젯은 `addChild`만 한다), fullscreen.
- T3/T4 결합 지점: `pi-agent-core`는 요청 identity의 `client`와 `missingToolError` 옵션만 바뀌었고 큐 코드는 그대로라
  `docs/pickle-input-routing.md`와 TLA 주석의 재확인 버전을 1.11.0으로 올렸다. `agent-session.js`의 이벤트 종류는 그대로고
  도구 loadout·`directCallError`만 더해졌다. `picky-mcp.ts`가 읽는 내부 모듈(`extensions/mcp/config.js`, `extensions/mcp/cli.js`,
  `core/mcp-servers.js`, `core/auth-storage.js`)과 `core/system-prompt.js`는 바이트 단위로 같다.
- 패치: `dist/core/auth-storage.js`, `dist/extensions/mcp/cli.js`, `cli.d.ts`가 1.10.0과 바이트 단위로 같아 hunk를 옮겼다.
  `dist/core/tools/bash.js`는 셸 설정 캐시(`cacheShellConfig`)만 바뀌어 abort 재확인 hunk의 문맥이 그대로다. 번들 청크는
  `chunk-HUTWQTHQ.js`로 이름이 바뀌었고 `auth.json` 경로 네 곳에 같은 `pickyAuthPath` 치환을 다시 만들었다. 설치 뒤 원본
  tarball과 다른 파일이 이 다섯 개뿐임을 확인했다(`patches/pi-coding-agent@1.11.0.patch`). 세 문제 모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- lockfile: Pi 계열 패키지와 minimatch(11.0.10 -> 11.0.13)뿐이고 새 transitive 의존성은 없다. `pi-coding-agent`가 minimatch
  11.0.13을 고정해 `pnpm-workspace.yaml`의 minimatch override를 지웠다. semver는 아직 7.8.5라 override를 남긴다.
- async task 특성 테스트의 SDK 버전 가드를 `1.11.0`으로 바꾼다. 큐·이벤트 경로가 그대로라 기대 동작은 1.10.0과 같고, opt-in host
  하니스(`with picky SDK`)도 통과했다.

### 1.11.0 -> 1.12.0

2026-12-26. 공식 근거: [Pi 1.12.0 릴리스](https://github.com/earendil-works/pi/releases/tag/v1.12.0)와
[CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/CHANGELOG.md)의 1.12.0. `pi-ai`,
`pi-coding-agent`, `pi-tui`만 함께 올린다.

- Google AI Ultra 로그인 만료 문구(필수 대응): `Run /login to sign in again.`이 `Please sign in again.`으로 바뀌었다. 요금제
  이름이 없는 401과 권한 범위 부족 403은 이 문구로만 만료를 알 수 있는데, 다른 provider도 쓸 만한 표현이다. 그래서
  `failed-turn-presentation.ts`는 실패한 요청의 provider가 `google-ai-ultra`이고 문구가 끝에 있을 때만 인식한다. provider는
  Pi가 assistant 메시지에 적은 값을 `RuntimeEvent` status의 `failedProvider`로 넘긴다(앱 프로토콜·저장 형식은 그대로).
  `auto_retry_end`에는 provider가 없어서 그 이벤트가 대신하는 `agent_end`의 값을 이어받는다. `pi-contract.test.ts`는 설치된
  `classifyGoogleInteractionsError`의 401·403 결과가 만료로 분류되는지 확인한다.
- semver override 제거(간소화): `pi-coding-agent`가 7.8.6을 고정한다(GHSA-rfgr-cjwv-66j6). `pnpm-workspace.yaml`의 마지막
  override였고, lockfile에 남은 semver는 7.8.6 하나다.
- 그대로 상속: `bash` 도구의 실행 시간과 제한 시간을 `spawn()`이 돌아온 때부터 잰다(#11613, PR #13526). 모델 목록에
  `github-copilot`·`radius`·`cloudflare-ai-gateway`의 Claude 5.6 등이 더해졌다. Bedrock에서는 지역 접두사 없는
  `anthropic.claude-*` 7개와 `amazon.nova-2-lite-v1:0`, Llama 4·Pixtral Large·Palmyra ID가 빠졌다. Picky의 기본 모델은
  Bedrock ID를 쓰지 않아 바꾸지 않았다.
- 해당 없음: Radius MCP 안내 문구와 `verificationUriComplete`(Radius 기기 로그인), `preferred-providers`가 `pi-ai`로 옮겨 감.
- T3/T4 결합 지점: `pi-agent-core`, `pi-tui`, `pi-mcp`, `pi-codemode`의 코드와 `agent-session.js`, `core/system-prompt.js`,
  `picky-mcp.ts`가 읽는 내부 모듈이 1.11.0과 바이트 단위로 같다. `docs/pickle-input-routing.md`와 TLA 주석의 재확인 버전을 올렸다.
- 패치: `auth-storage.js`, `extensions/mcp/cli.js`, `cli.d.ts`, 번들 청크 `chunk-HUTWQTHQ.js`가 1.11.0과 바이트 단위로 같고
  `bash.js`의 변경은 abort 재확인 hunk와 겹치지 않아 hunk를 그대로 옮겼다. 설치 뒤 원본 tarball과 다른 파일이 이 다섯 개뿐임을
  확인했다(`patches/pi-coding-agent@1.12.0.patch`). 세 문제 모두 upstream에 그대로다.
- `claudeCodeVersion`은 `2.1.322` 그대로라 `CLAUDE_USER_AGENT`를 바꾸지 않는다.
- async task 특성 테스트의 SDK 버전 가드를 `1.12.0`으로 바꾼다. 큐·이벤트 경로가 그대로라 기대 동작은 1.11.0과 같다.

## Backward-compatibility policy

- **Capability sniffs (T2) MUST stay non-fatal.** A pi version that drops
  an optional method should land in Picky as a graceful fallback (log
  once, run the user-visible no-op path) so the host keeps shipping while
  upstream stabilises.
- **Contract test (C) leaves the soft tier as a `console.warn`** so a
  reshuffled pi build does not block CI; the warning is loud enough to
  surface in the bump PR review.
- **Hard contract failures are stop-the-line.** Pin the previous pi
  version in `agentd/package.json` until the host catches up.
- **Internal shapes (T3) and lifecycle (T4) are NOT guarded**. They rely
  on code review during a pi bump; this doc enumerates them so the
  reviewer knows where to look.

## TODO: hardening backlog

- **T3 typed repair helper for `session.state.messages`**: bootstrap injection is
  now checked against Pi's exported message types, but `repairDanglingToolCalls`
  still validates unknown historical/custom message shapes defensively before
  mutating the array. A public Pi transcript-repair helper would remove that last
  internal-shape dependency.
- **T4 race elimination**: the `setTimeout(0) -> reportDiagnostics ->
  "pi session: <path>" -> piSessionFilePathFromLogLine` chain that
  triggered the 0.74 regression is still inherently racy. The supervisor
  now attaches the subscriber before any awaited file I/O, but a future
  pi that pushes session-file discovery into an async path will re-open
  the window. A `runtime.session.ready` promise (or an explicit
  `onSessionFile` callback) on pi's side would close it.
- **Golden fixtures for `pi-event-normalizer.ts`**: capture real pi
  `subscribe()` payloads across a representative session and snapshot
  them. A pi version that renames an event field would diff the snapshot
  instead of producing silent `kind: "none"` returns.
