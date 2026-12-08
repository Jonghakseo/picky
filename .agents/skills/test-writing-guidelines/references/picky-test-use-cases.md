# Picky 테스트 유즈케이스

대상 변경과 관련된 섹션만 사용한다.

## 1. Reducer, state machine, policy

대표 대상:

- `Picky/Interaction/`
- HUD presentation/interaction policies
- queue, routing, formatting domain helpers

추천:

- 초기 state + event/input → 새 state + explicit effects를 직접 검증한다.
- 정상 경로와 함께 stale event, duplicate event, idempotency, cancellation, ordering을 검토한다.
- journal/log가 observability 계약이면 state/effect와 별도로 assertion한다.
- facade나 SwiftUI view를 통해 pure rule을 간접 테스트하지 않는다.

대표 근거:

- `PickyTests/PickyInteractionReducerTests.swift`
- `PickyTests/PickyVoiceInteractionMachineTests.swift`
- `PickyTests/PickyHUDDockInteractionPolicyTests.swift`
- `agentd/src/domain/queue-policy.test.ts`

## 2. Voice, PTT, quick input routing

핵심 계약:

- shortcut press 시점의 대상 session snapshot을 사용한다.
- 선택된 Pickle이 없을 때 submit, 있을 때 명시된 follow-up/steer 정책을 사용한다.
- voice input 중 CLI/quick reply가 TTS를 잘못 선점하지 않는다.
- release/finalizing/submitting/cancellation 전이가 stale callback에 안전하다.
- 실패가 processing state에 영구히 남지 않는다.

경계:

- 실제 마이크, NSSpeechSynthesizer, 외부 transcription/TTS API를 사용하지 않는다.
- agent client, selection store, capture coordinator, playback provider를 fake로 주입한다.
- manager orchestration 전에 routing policy/state machine에서 증명 가능한지 확인한다.

대표 근거:

- `PickyTests/PickyCompanionManagerTests.swift`
- `PickyTests/BuddyDictationManagerTests.swift`
- `PickyTests/PickyVoiceTranscriptRoutingPolicyTests.swift`
- `PickyTests/GlobalPushToTalkShortcutMonitorTests.swift`

## 3. Session ViewModel과 client routing

핵심 계약:

- session snapshot/event가 dock, selection, unread, queue 상태로 올바르게 반영된다.
- connect/hello 전 명령을 보내지 않는다.
- reconnect, malformed event, late event가 recoverable하다.
- abort/follow-up/steer 실패가 관찰 가능하다.

추천:

- WebSocket은 fake task/factory를 사용한다.
- `PickyAgentClient.events` fake는 SUT의 동시 consumer 수를 먼저 확인한다. `PickyAgentClientRouter`를 대체한다면 `events` 접근마다 독립 `AsyncStream` continuation을 등록하고 test `emit`은 모든 active continuation으로 fan-out한다. 하나의 shared stream은 installer와 reload controller 같은 consumer가 event를 경쟁 소비해 허위 timeout을 만들 수 있다.
- multi-subscriber fake의 최소 회귀 테스트는 두 consumer가 구독한 뒤 correlated event 하나를 emit하고 둘 다 수신하는지 검증한다.
- ViewModel 전체보다 pure projection/policy가 owner인 규칙은 해당 policy에서 검증한다.
- process-global 상태나 system framework를 공유하면 serialized 이유를 명시한다.

대표 근거:

- `PickyTests/PickyAgentClientTests.swift`
- `PickyTests/PickyAgentClientRouterTests.swift`
- `PickyTests/PickySessionViewModelTests.swift`

## 4. SwiftUI/AppKit와 HUD

핵심 계약:

- 사용자가 보는 bubble/status/queue/activity/composer 상태
- keyboard shortcut와 focus routing
- dock grouping/collapse/resize interaction
- IME marked text와 AppKit text editing 보존

추천:

- `renderSnapshot`, presentation policy, interaction controller를 우선한다.
- 실제 SwiftUI hierarchy나 modifier order를 고정하지 않는다.
- 화면에 보이는 문구는 OCR이 아니라 presentation 값이나 localization key로, 위치·스크롤은 실제 AppKit geometry로 검증한다(`common-test-conventions.md`의 "렌더 이미지는 단언의 대상이 아니다").
- IME/AppKit bridge처럼 framework behavior가 핵심이면 focused integration test를 사용한다.
- cursor-side bubble 변경은 관련된 두 presentation component를 모두 조사한다.
- layout identity나 성능 문제는 signpost/profile을 병행한다.

대표 근거:

- `PickyTests/PickyConversationCardViewTests.swift`
- `PickyTests/PickyHUDKeyboardShortcutPolicyTests.swift`
- `PickyTests/PickyIMETextViewTests.swift`
- `docs/perf-profiling.md`

### 오프스크린 호스트에서 무엇을 검증할 수 있나

한 번도 보여지지 않은 오프스크린 창의 SwiftUI는 접근성 자식을 만들지 않는다(`fd70ff35`에서 확인). 렌더 OCR은 실행마다 결과가 달라 금지되어 있다. 그러므로 화면 테스트는 다음 순서로 경계를 고른다.

1. 계약을 다시 쓴다. "문구가 보인다"는 대개 "view가 이 값을 그린다"이고, "기록이 보인다"는 "기록이 viewport 안에 있다"다.
2. 값이 계약이면 presentation 모델이나 순수 함수를 검증한다. view 안에만 있는 판단이면 동작을 바꾸지 않고 꺼낸다.
3. 위치가 계약이면 production 입력 경계(예: 이력 응답)를 통해 상태를 만들고 실제 `NSScrollView` offset과 viewport 안의 항목을 검증한다. private SwiftUI state를 조작하거나 이 검증만을 위한 production 추상화를 추가하지 않는다.
4. 픽셀로만 보이는 계약은 렌더 갤러리 PNG로 사람이 검토한다. 자동 테스트로 흉내 내지 않는다.
5. 입력 응답 검증을 버튼 클릭·keyboard·popover 동작의 통과로 보고하지 않는다. 클릭이나 포커스가 계약이면 격리 VM의 UI-effect 게이트나 승인된 실기 검증으로 별도 확인한다. 로컬 UI-effect opt-in이나 앱 재시작으로 우회하지 않는다.

오프스크린 테스트가 멈추면 정확한 테스트 ID로 단독 실행하고, mount·초기 스크롤·조회 전후에 단계 로그를 남겨 정지 지점을 좁힌다. 짧은 진단에는 `-test-timeouts-enabled YES -default-test-execution-time-allowance 30 -maximum-test-execution-time-allowance 30`을 쓸 수 있지만 전역 제한으로 쓰지 않는다. 재시도 로그의 `0 tests passed`가 앞선 실패를 덮지 않게 최종 종료 상태와 실제 선택 테스트 수를 확인한다. 모든 디스플레이가 잠들면 스크롤이 진행되지 않으므로(`AGENTS.md`) 먼저 그것부터 확인한다.

대표 근거: `PickyTests/PickyHubCalendarRenderTests.swift`, `docs/render-gallery.md`, `docs/test-desktop-isolation.md`.

## 5. app-agentd protocol

변경 세트(파일 찾는 법은 `test-layer-decision.md`의 Cross-language contract 절):

- Swift Codable model (`Picky/Protocol/`)
- TypeScript Zod schema/type (`protocol.ts`, `features/<slice>/schema.ts`, `host/*-protocol.ts`)
- shared JSON fixture (`contracts/<영역>/`)
- Swift fixture decode/compatibility test
- TypeScript exact schema/fixture test

검토 케이스:

- required/optional/default 의미
- old payload without new fields
- unknown future fields/types
- enum spelling과 legacy tolerant decode
- timestamp, UUID, path normalization

한쪽 parser의 inline JSON test만 추가하고 완료하지 않는다.

대표 근거:

- `PickyTests/ProtocolContractTests.swift`
- `agentd/src/protocol.test.ts`
- `contracts/protocol/`
- `PickyTests/PickyVaultProtocolContractTests.swift`, `agentd/src/host/vault-protocol.test.ts`, `contracts/vault/`

## 6. agentd session lifecycle

핵심 계약:

- create, queue, follow-up, steer, abort, archive, rewind
- runtime event → durable session/message/status projection
- persistence/reload/reconnect
- create/abort 및 late runtime completion race
- cancelled/failed terminal status가 늦은 event로 되돌아가지 않음

추천:

- 작은 mapper/policy는 unit으로 분리한다.
- lifecycle은 temporary `SessionStore` + `MockRuntime`/manual runtime으로 검증한다.
- Promise continuation으로 race 순서를 직접 제어한다.
- 실제 Pi process 또는 사용자 session file은 contract/smoke 목적이 아니면 사용하지 않는다.
- Pickle 생성, 세션 소유, 명령 라우팅은 Host가 맡는다. Host 없이 띄운 primary는 Pickle을 만들지 못하므로 이 계약은 `agentd/src/host/__tests__/real-host.ts`로 실제 Host를 띄워 검증하고, 시나리오는 `contracts/session-routing/`에 둔다.

대표 근거:

- `agentd/src/session-supervisor.test.ts`
- `agentd/src/session-supervisor-rewind.test.ts`
- `agentd/src/session-store.test.ts`
- `agentd/src/runtime/mock-runtime.test.ts`

## 7. Extension UI와 tool bridge

핵심 계약:

- form/request가 HUD에서 보이는 구조로 mapping된다.
- cancellation, missing UI, malformed answer가 명시적으로 처리된다.
- confirmation이 필요한 동작을 로그에 숨기지 않는다.

추천:

- tool execute 결과와 UI bridge request를 함께 검증한다.
- 실제 HUD window보다 bridge contract와 projection을 우선한다.

대표 근거:

- `agentd/src/runtime/ask-user-question-tool.test.ts`
- `agentd/src/application/extension-ui-request-mapper.test.ts`
- `PickyTests/PickyAskUserQuestionFormTests.swift`

## 8. Filesystem, installers, settings

핵심 계약:

- install/update/uninstall ownership marker
- conflict 시 사용자 파일 삭제 거부
- settings migration/default/sanitization
- diagnostic redaction과 artifact cleanup

추천:

- temporary home, bundle resource root, app support root를 주입한다.
- 실제 global Pi skill/extension, shell command, keychain을 수정하지 않는다.
- success뿐 아니라 conflict, outdated, unmanaged, partial failure를 검증한다.

대표 근거:

- `PickyTests/PickySkillInstallerTests.swift`
- `PickyTests/PickyExtensionInstallerTests.swift`
- `PickyTests/ShellCommandInstallerTests.swift`
- `PickyTests/PickySettingsSanitizerTests.swift`

## 9. Runtime와 package smoke

다음 변경에만 검토한다.

- `PickyAgentDaemonLauncher`
- bundled Node resolution/entitlement
- package resource copy
- daemon process lifecycle/port shutdown

일반 unit test가 먼저다. 실제 packaged app smoke가 필요하면 AGENTS의 mock runtime 절차를 사용하되, 실행 중인 Picky 앱을 재시작하지 않고 사용자에게 범위를 확인한다. 서명 앱이 필요하지 않으면 signed package script를 사용하지 않는다.

## 10. Bug regression

버그 회귀 테스트는 다음을 명시한다.

1. 버그가 발생한 정확한 state/context/session 조건
2. 이전 구현에서 실패하는 관찰 가능한 결과. 수정을 잠시 되돌린 코드에서 실제로 실패하는지 확인한다. 실패하지 않으면 재현 조건이 틀린 것이다.
3. 수정 후 기대 결과. 라우팅·상태 버그면 중간 콜백이 아니라 최종 저장·렌더 결과다.
4. 인접 정상 경로가 유지되는지
5. race/stale/duplicate가 원인이면 event 순서를 결정적으로 제어하는 방법

스크린샷이나 OCR로 구현 의도를 우회하지 않는다. 가능한 경우 underlying policy/state contract를 고정한다.
