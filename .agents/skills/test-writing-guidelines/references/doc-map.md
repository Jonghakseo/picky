# Picky 테스트 문서 라우팅 맵

스킬 reference는 원본 문서의 대체 SSOT가 아니다. 대상 영역에 해당하는 원본과 가까운 테스트만 읽는다.

## 공통 읽기 순서

1. `AGENTS.md`
2. 이 스킬의 `references/common-test-conventions.md`
3. 아래 원본 문서
4. 대상 구현과 가까운 기존 테스트
5. 충돌하거나 근거가 약하면 `references/rule-gaps.md`

## 원본 문서

| 변경 영역 | 원본 문서 | 확인할 내용 |
|---|---|---|
| 구조적 refactor | `docs/refactoring-principles.md` | characterization test, invariant ownership, protocol set |
| Swift async/UI | `docs/swift-concurrency.md` | MainActor-first, Task/actor 경계 |
| HUD rendering/perf | `docs/perf-profiling.md` | signpost와 profile 근거 |
| 렌더 갤러리·실제 창 테스트 | `docs/render-gallery.md`, `docs/test-desktop-isolation.md` | 사람이 보는 PNG와 자동 단언의 구분, 격리 VM UI-effect 게이트 |
| Host 라우팅·Pickle 생성 | `docs/per-pickle-daemon-topology.md`, `docs/multi-platform-plan.md` | 세션 소유, 명령 라우팅, child 수명 |
| 전체 architecture | `ARCHITECTURE.md` | app-agentd 책임과 local-first 경계 |
| packaging/runtime | `AGENTS.md`, package scripts | bundled Node와 smoke 절차 |

## Swift 앱

| 대상 | 대표 구현 | 대표 테스트 |
|---|---|---|
| interaction state/effects | `Picky/Interaction/` | `PickyTests/PickyInteractionReducerTests.swift`, `PickyTests/PickyInteractionStateMachineTests.swift` |
| voice/PTT | `Picky/Companion/CompanionManager.swift`, `Picky/Companion/Dictation/` | `PickyTests/PickyCompanionManagerTests.swift`, `PickyTests/BuddyDictationManagerTests.swift` |
| agent client/protocol routing | `Picky/PickyAgentClient.swift`, `Picky/PickyAgentClientRouter.swift` | `PickyTests/PickyAgentClientTests.swift`, `PickyTests/PickyAgentClientRouterTests.swift` |
| session/HUD | `Picky/PickySessionViewModel.swift`, `Picky/HUD/` | `PickyTests/PickySessionViewModelTests.swift`, `PickyTests/PickyConversationCardViewTests.swift` |
| pointer overlay | `Picky/Overlay/Pointer/` | `PickyTests/PickyPointerOverlayResolverTests.swift` |
| settings/installers | `Picky/App/Settings/`, `Picky/App/PickySkillInstaller.swift` | `PickyTests/PickySettingsSanitizerTests.swift`, `PickyTests/PickySkillInstallerTests.swift` |
| AppKit text/IME | conversation composer/text bridge | `PickyTests/PickyIMETextViewTests.swift`, `PickyTests/PickyMarkdownInlineTextViewTests.swift` |

## agentd

| 대상 | 대표 구현 | 대표 테스트 |
|---|---|---|
| WebSocket server/protocol | `agentd/src/server.ts`, `agentd/src/protocol.ts` | `agentd/src/server.test.ts`, `agentd/src/protocol.test.ts` |
| session lifecycle | `agentd/src/session-supervisor.ts`, `agentd/src/session-store.ts` | `agentd/src/session-supervisor.test.ts`, `agentd/src/session-store.test.ts` |
| Host routing/creation | `agentd/src/host/session-directory.ts`, `agentd/src/host/command-routing.ts`, `agentd/src/host/pickle-creator.ts` | 같은 디렉터리의 `*.test.ts`, `agentd/src/host/__tests__/real-host.ts`, `contracts/session-routing/` |
| runtime adapters | `agentd/src/runtime/` | `agentd/src/runtime/pi-sdk-runtime.test.ts`, `agentd/src/runtime/mock-runtime.test.ts` |
| prompt/context | `agentd/src/prompt-builder.ts`, `contracts/prompts/`, `contracts/context/` | `agentd/src/prompt-builder.test.ts` |
| extension UI/tools | `agentd/src/runtime/` (`ask-user-question-tool`, `extension-ui-bridge`), `agentd/src/application/` (`pointer-overlay-request`, `extension-ui-request-mapper`) | 가까운 `*.test.ts`, 특히 `runtime/ask-user-question-tool.test.ts`, `application/extension-ui-request-mapper.test.ts` |
| domain policies | `agentd/src/domain/` | 같은 디렉터리의 `*.test.ts` |

## Cross-language protocol

Swift 모델(`Picky/Protocol/`), TypeScript schema, `contracts/<영역>/` fixture, 그 fixture를 읽는 양쪽 테스트를 함께 확인한다. 파일을 찾는 방법과 세션 필드 생성 절차는 `test-layer-decision.md`의 Cross-language contract 절에 있다.

## 검증 명령 라우팅

### Swift 단일 suite

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" \
  test -only-testing:PickyTests/<SuiteName>
```

### Swift 전체 suite

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" \
  -parallel-testing-enabled NO test
```

전체 suite를 병렬 실행하면 shared Speech/Audio/launcher framework 초기화가 충돌할 수 있으므로 serial 지침을 유지한다. Xcode는 27.1(`/Applications/Xcode.app`)을 쓰고, 같은 DerivedData를 쓰는 다른 `xcodebuild`가 있으면 기다린다. 자세한 규칙은 `docs/build-and-test.md`가 정본이다.

### agentd 단일 파일

```bash
pnpm --dir agentd exec vitest run src/path/to/file.test.ts
```

### agentd contract/전체

```bash
pnpm --dir agentd run test:contracts  # protocol/prompt-builder/pi-event-normalizer만. 다른 contracts/<영역>은 해당 테스트 파일을 직접 실행
pnpm --dir agentd run test:ci
pnpm --dir agentd run test:serial  # flaky 분류용 완전 serial 재현
pnpm --dir agentd run typecheck
```

현재 명령은 실행 전에 `agentd/package.json`과 `scripts/pre-push-checks.sh`에서 재확인한다.
