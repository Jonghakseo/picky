# Picky 공통 테스트 컨벤션

## 적용 우선순위

1. 대상 경로의 가장 가까운 `AGENTS.md`
2. 저장소 원본 문서 (`docs/refactoring-principles.md`, `docs/swift-concurrency.md`, `docs/perf-profiling.md` 등)
3. 이 reference
4. 대상과 가까운 High 신뢰도 테스트
5. 충돌하거나 근거가 약하면 `rule gap`

기존 테스트를 일관성만을 이유로 무비판적으로 복제하지 않는다.

## 테스트 이름

현재 저장소의 Swift와 TypeScript 패턴에 맞춰 영문 계약형 이름을 사용한다.

- 조건과 기대 결과를 이름에서 알 수 있게 쓴다.
- Swift `@Test func`는 구체적인 lowerCamelCase 계약명으로 쓴다.
- Vitest `it`/`test` 설명은 관찰 가능한 결과를 문장으로 쓴다.
- `works`, `handles case`, `testExample`처럼 실패 의미가 불명확한 이름을 피한다.
- `regression`, `after fix` 같은 진행 상태 대신 실제 조건과 결과를 적는다.

## 구조와 assertion

- Arrange/Act/Assert 또는 Given/When/Then 흐름을 유지하되 주석은 의무가 아니다.
- 한 테스트는 하나의 불변조건 또는 밀접한 하나의 계약을 설명한다.
- 상태 전이는 이전 상태, 입력 event/action, 새 상태와 effect를 구분한다.
- assertion 실패만 보고도 어떤 계약이 깨졌는지 알 수 있어야 한다.
- 전체 object/snapshot 고정보다 관련 field, state, effect, event를 직접 검증한다.

## 기대값과 판별력

좋은 테스트는 현실적인 회귀가 생기면 실패하고, 동작이 그대로인 리팩터링에서는 실패하지 않는다. 두 방향을 모두 확인한다.

- 기대값은 테스트 본문에 손으로 쓴 리터럴이나 독립된 oracle(스펙, 공유 fixture, 다른 구현)에서 가져온다. 프로덕션 헬퍼를 불러 기대값을 만들거나 분기를 테스트에 다시 구현하면, 프로덕션이 틀려도 테스트가 같이 틀려 통과한다.
- 입력은 회귀를 구분할 수 있게 고른다. 기본값과 같은 값, 모든 분기가 같은 답을 내는 값, 빈 목록만 쓰면 분기 하나가 사라져도 통과한다. 경계값과 "바로 옆의 틀린 답"이 다른 값을 고른다.
- 라우팅·상태 변경은 중간 콜백이 아니라 최종 저장 상태나 렌더 결과를 단언한다. 콜백이 불리고도 값이 엉뚱한 세션에 저장되는 회귀는 콜백 assertion으로 잡히지 않는다.
- "아무 일도 일어나지 않아야 한다"는 테스트는 먼저 관련 처리가 끝났음을 확인한 뒤 비교한다. 처리 전에 비교하면 항상 통과한다.
- 버그 회귀 테스트는 수정을 잠시 되돌린 코드에서 실패하는지 한 번 확인한다. 새 계약 테스트도 확신이 없으면 해당 분기를 잠시 깨뜨려 실패하는지 본다.

## Swift Testing

`PickyTests`는 기본적으로 Swift Testing을 사용한다.

- `import Testing`, `@Test`, `#expect`, `#require`, `Issue.record`를 사용한다.
- throw/optional precondition은 `#require`로 이후 assertion을 명확하게 만든다.
- UI/ViewModel/manager 상태가 MainActor 소유면 suite 또는 test를 `@MainActor`로 둔다.
- process-global 설정이나 공유 system framework 때문에 병렬 안전하지 않을 때만 `@Suite(.serialized)`를 사용하고 이유를 남긴다.
- XCUI가 실제 oracle인 경우 외에는 새 `XCTestCase` 기반 테스트를 기본값으로 삼지 않는다.

## Vitest

`agentd`는 Vitest를 사용한다.

- `describe`, `it`/`test`, `expect`, `vi`를 사용한다.
- 순수 domain 규칙은 filesystem/runtime/server 없이 직접 검증한다.
- store/lifecycle 테스트는 `mkdtemp`와 mock/manual runtime을 사용한다.
- 실제 Pi SDK 계약을 검증하는 테스트와 mock runtime 테스트를 구분한다.
- test file만 실행할 수 있으면 전체 suite보다 먼저 실행한다.

## Fake와 mock 경계

SUT와 핵심 정책은 실제 구현으로 둔다. fake/mock은 다음 경계에 둔다.

- WebSocket task/factory와 daemon client
- Pi runtime handle과 runtime event source
- audio transcription/playback provider
- clock, UUID/id factory, timer scheduler
- filesystem root, user defaults, keychain adapter
- macOS permission/system API
- 외부 HTTP/API

호출 횟수나 순서는 다음처럼 실제 계약일 때만 검증한다.

- idempotency 또는 duplicate suppression
- 외부 API/daemon에 명령을 보내지 않아야 함
- queue order와 exactly-once dispatch
- abort/cancellation 이후 effect가 다시 실행되지 않음

## Async와 concurrency

- 테스트 편의를 위해 production concurrency ownership을 우회하지 않는다.
- 고정된 긴 `Task.sleep`보다 event, continuation, injected scheduler 또는 timeout이 있는 `waitUntil`을 사용한다.
- timing 자체가 계약일 때만 짧은 controlled delay를 사용한다.
- fake의 mutable state가 actor 경계를 넘으면 actor, lock 또는 MainActor isolation으로 보호한다.
- timeout은 실패 시 무한 대기를 막는 안전장치이지 race를 숨기는 수단이 아니다.
- cancellation, stale callback, late completion이 관련된 변경은 해당 race를 직접 재현한다.

### agentd 비동기 완료 대기

새 테스트에 기존 테스트의 `settle()` 호출을 복사하지 않는다. 저장소 루트의 `scripts/check-architecture-rules.js`가 호출 수 증가를 막는다.

- `waitUntil`/`waitUntilAsync`/`vi.waitFor`로 영속 상태나 실제 이벤트 도착을 기다린다.
- ‘아무 변화가 없어야 함’을 검증할 때도 먼저 관련 이벤트의 처리가 끝났음을 확인한 뒤 불변 상태를 비교한다. 같은 직렬 이벤트 체인의 영속 로그는 그런 경계가 이미 있을 때만 활용한다. 테스트를 위해 production 신호를 새로 만들지는 않는다.
- 관련 테스트와 저장소 루트의 `pnpm run check:architecture`를 실행한다. 통과시키려고 호출 수 제한을 올리지 않는다.

### Swift actor 계약 변경

Swift protocol 또는 공통 client의 global-actor 계약을 바꿀 때에는 첫 빌드 전에 영향받는 conformer와 생성·구독 호출자를 함께 확인한다. 운영 구현뿐 아니라 테스트 fake, factory, 기본 인자 initializer, timeout/Sendable closure를 포함한다. 기존 mutable state의 소유 actor를 유지하고, 비격리 호출자는 필요한 actor 전환을 명시한다. 컴파일을 통과시키려고 무관한 타입 전체에 actor를 붙이거나 `nonisolated`/`@unchecked Sendable`로 검사를 우회하지 않는다.

실패 후에는 보존된 전체 로그에서 관련 오류를 파일별로 모으고, 같은 원인의 확인된 누락을 처리한 뒤 다시 실행한다. 테스트 선택은 실행 범위이지 다른 테스트 파일의 컴파일을 모두 생략한다는 뜻이 아니다. 기존 production 경로 회귀 테스트를 재사용하고, 빠진 계약이 있을 때만 보완한다.

이 점검 때문에 전체 스위트 실행을 의무화하지 않는다. Swift 내부 actor 계약만 바뀐 경우에는 이를 daemon wire 변경으로 취급하지 않는다.

## Fixture와 임시 상태

- 결과에 영향을 주는 값은 테스트 본문에서 드러낸다.
- 날짜, UUID, session ID, context ID는 결정적인 값을 우선한다.
- filesystem 테스트는 고유한 temporary directory를 만들고 cleanup한다.
- 실제 `~/.pi`, Picky Application Support, keychain, installed CLI/skill을 변경하지 않는다.
- fixture가 여러 테스트에서 반복될 때만 builder/helper로 추출한다.

## UI와 snapshot

- private SwiftUI state, view hierarchy, modifier 순서, pixel 상수를 우연히 고정하지 않는다.
- 사용자에게 보이는 text, status, enabled state, projection, routing action을 검증한다.
- Picky의 `renderSnapshot`이나 pure presentation policy로 충분하면 실제 window를 띄우지 않는다. view 안에만 있는 판단(표시할 문구, 보일지 여부)을 검증해야 한다면, 동작을 바꾸지 않고 그 판단을 presentation 모델이나 순수 함수로 꺼내 검증한다.
- 오프스크린에서 한 번도 보여지지 않은 SwiftUI 창은 접근성 자식을 만들지 않는다. SwiftUI 텍스트를 AX 트리로 읽는 방식에 기대지 않는다.
- WindowServer ordering이나 key-window가 계약인 테스트는 `PickyRuntimeEnvironment.runsPrePushUIEffectTests`로 gate한다. 이 테스트는 격리 VM에서만 돈다. 기본은 로컬 Tart VM(`scripts/vm-ui-gate/run.sh`)이고, 사용자가 GitHub를 요청할 때만 `isolated-ui-tests.yml`을 쓴다. 개발자 데스크톱에서 `TEST_RUNNER_` opt-in을 설정하거나 UI-effect/performance 모드를 호출하지 않는다. 경계는 `docs/test-desktop-isolation.md`를 따른다.
- snapshot/golden은 serialization 또는 diff 자체가 계약일 때만 사용한다.
- HUD identity/performance 변경은 `docs/perf-profiling.md`의 측정 근거를 별도로 요구한다.

### 렌더 이미지는 단언의 대상이 아니다

`PickyTests`에서 렌더 이미지를 OCR(`VNRecognizeTextRequest`, `import Vision`)로 읽어 단언하지 않는다. Vision은 같은 오프스크린 렌더를 실행마다 다르게 읽는다("Read this first"를 "Read this tirst"로 읽어 push가 실패한 사례). `scripts/check-architecture-rules.js`가 이를 막는다(2026-10-20, `fd70ff35`). 화면에 보이는 계약은 다음 경계에서 검증한다.

| 지키려는 것 | 단언할 값 |
|---|---|
| 특정 문구·상태가 표시된다 | view가 그리는 presentation 값(footer·shelf 모델, 스케줄 문구, 카드 상태) |
| 번역 문구가 맞다 | localization key와 그것이 풀리는 문자열 |
| 위치·크기·스크롤이 맞다 | 실제 AppKit geometry(`NSScrollView` offset, viewport 안의 행, 카드 높이) |

픽셀로만 보이는 계약(고정 배지가 스크롤 내용을 가리는지, 라벨이 잘리는지)은 흉내 낸 assertion으로 만들지 않는다. 렌더 갤러리 PNG를 내보내 사람이 검토하고, 그 검토를 자동 테스트 통과나 실제 pointer·keyboard 확인과 구분해 보고한다. 렌더 해상도와 interaction 한계는 `docs/render-gallery.md`를 따른다.

## Protocol

wire field/type/default가 바뀌면 Swift와 TypeScript 양쪽 테스트 및 fixture를 갱신한다. 새 field가 optional인지, 구버전 payload가 decode되는지, unknown future field가 안전한지 검토한다.

## 검증 순서

1. 새로 작성하거나 변경한 단일 suite/file
2. 관련 contract/package suite
3. 필요한 경우 전체 suite

Swift 전체 suite는 system framework 충돌을 피하기 위해 `-parallel-testing-enabled NO`를 사용한다. 실패가 unrelated로 보이면 임의로 수정하지 말고 명령, 핵심 로그, 영향 여부를 보고한다.

## 빠른 체크리스트

- [ ] "이 테스트는 `<진입점>`이 `<관찰 가능한 결과>`를 내는지 확인하며, `<회귀>`가 생기면 실패한다"를 채울 수 있는가?
- [ ] 동작을 바꾸지 않는 리팩터링에서는 통과하는가?
- [ ] 기대값이 프로덕션 로직과 독립적인가?
- [ ] 버그 회귀라면 수정 전 코드에서 실패하는 것을 봤는가?
- [ ] 더 작은 계층에서 같은 신뢰를 얻을 수 없는가?
- [ ] SUT 또는 핵심 정책을 mock하지 않았는가?
- [ ] async test가 event-driven이고 bounded인가?
- [ ] 실제 사용자 환경이나 실행 중인 앱을 건드리지 않는가?
- [ ] protocol 변경이면 양쪽 언어와 fixture를 검증하는가?
- [ ] 실패 메시지만 보고 회귀 범위를 좁힐 수 있는가?
