---
name: test-writing-guidelines
description: Picky 저장소에서 테스트 추가·작성, 회귀 테스트, TDD, 테스트 전략 수립, 테스트 레벨 선택, 기존 테스트 리뷰가 필요할 때 사용한다. Swift Testing, Vitest, app-agentd 프로토콜 계약, voice/PTT, HUD, 비동기 상태 전이 테스트 요청에서 트리거한다.
---

# Picky Test Writing Guidelines

이 스킬은 테스트 수를 늘리는 대신, Picky의 사용자·시스템 계약을 가장 작고 신뢰도 높은 계층에서 검증하도록 판단을 표준화한다.

핵심 목표:

- 테스트 전에 깨지면 안 되는 Picky 불변조건을 정의한다.
- Swift 앱, TypeScript agentd, 공유 프로토콜 중 올바른 검증 경계를 고른다.
- 실행 중인 Picky 앱이나 실제 사용자 환경을 건드리지 않는 결정적 테스트를 만든다.
- 코드 변경 요청에는 그 변경에 필요한 회귀·계약 테스트 작성이 포함된다. 별도 허락을 받지 않는다. 계획·전략·리뷰만 요청받았다면 파일을 수정하지 않는다.

## 필수 참조

활성화되면 먼저 다음을 읽는다.

1. `references/test-layer-decision.md` — Picky 테스트 계층과 선택 기준
2. `references/common-test-conventions.md` — Swift Testing/Vitest 공통 작성 규칙
3. `references/doc-map.md` — 변경 영역별 원본 문서와 대표 테스트 라우팅

대상 영역이 정해지면 필요할 때만 추가로 읽는다.

- `references/picky-test-use-cases.md` — voice, HUD, protocol, agentd lifecycle, installer 등 구체 사례
- `references/rule-gaps.md` — 문서와 기존 패턴이 부족하거나 충돌할 때의 처리
- `references/unnecessary-test-audit.md` — 기존 테스트가 불필요한지 체크리스트로 판정하고 삭제할 때의 절차

여러 파일이나 저장소 전체의 테스트를 일괄 검수·정리할 때는 `../picky-test-audit/SKILL.md`를 따른다.

참조 문서는 저장소 원본 규칙을 복제하지 않는다. `references/doc-map.md`가 가리키는 원본 문서와 가까운 기존 테스트를 직접 확인한다.

## Workflow

### 1. 요청을 분류한다

하나 이상으로 분류한다.

- **TDD**: 구현 전에 실패할 계약 테스트를 먼저 정의한다.
- **버그 회귀**: 재현 조건과 수정 후 기대 결과를 고정한다.
- **구현 검증**: 변경된 정상·오류·취소 경로를 검증한다.
- **테스트 전략**: 여러 경계에 걸친 변경을 계층별 계획으로 나눈다.
- **테스트 리뷰**: 기존 테스트의 신뢰도, 결합도, 결정성을 검토한다.
- **실패 조사**: 제품 회귀와 flaky/환경 문제를 분리한다.

### 2. 근거를 수집한다

코드나 테스트를 작성하기 전에:

1. `git status --short`로 사용자 변경을 보호한다.
2. 대상 구현과 가장 가까운 테스트를 찾는다.
3. 대상 경로의 `AGENTS.md`와 `references/doc-map.md`가 연결하는 원본 문서를 읽는다.
4. Swift인지 agentd인지, 또는 양쪽 프로토콜 계약인지 식별한다.
5. 실제로 실행 가능한 가장 좁은 테스트 명령을 확인한다.
6. 기존 패턴의 신뢰도를 판단한다.
   - **High**: 원본 문서와 가까운 테스트 여러 개가 같은 계약 경계를 사용한다.
   - **Medium**: 유사 영역 패턴만 있다.
   - **Low**: 과한 mock, 임의 sleep, 실제 사용자 환경 의존, 구현 세부사항 고정, flaky 징후가 있다.

### 3. 막을 회귀를 한 문장으로 쓴다

테스트를 쓰기 전에 다음 문장을 채운다.

> 이 테스트는 `<프로덕션 진입점>`이 `<관찰 가능한 결과>`를 내는지 확인하며, `<현실적인 회귀>`가 생기면 실패한다.

- **관찰 가능한 결과**는 사용자에게 보이는 값, 공개 입출력, 저장된 상태, wire payload, 외부 효과(보낸 명령, 쓴 파일)다. private 상태, 헬퍼 호출 여부, view 계층은 결과가 아니다.
- **현실적인 회귀**는 실제로 일어날 법한 코드 변경이다. 분기 하나 누락, stale 이벤트 수용, 다른 세션으로의 라우팅, 기본값 변경이 그 예다.
- 문장을 채울 수 없으면 테스트를 만들지 않는다. 다른 테스트가 이미 같은 문장을 만족하면 새로 만들지 말고 그 테스트의 케이스를 늘린다.
- 이 문장은 동작을 바꾸지 않는 리팩터링에서는 깨지지 않는 테스트를 가리켜야 한다. 리팩터링에 깨질 테스트라면 결과가 아니라 구현을 보고 있는 것이다.

결과와 회귀는 보통 다음 Picky 불변조건 중 하나에서 나온다.

- Picky는 neutral context를 캡처하고 Pi가 intent를 해석한다.
- follow-up/steer/submit 대상은 명시적이고 예측 가능해야 한다.
- 장기 실행 Pickle의 상태, queue, abort, persistence, reconnect 계약이 보존되어야 한다.
- 사용자 액션 실패는 UI 상태, 반환값, 이벤트 또는 구조화 로그로 관찰 가능해야 한다.
- app-agentd 프로토콜은 Swift, TypeScript, fixture가 함께 호환되어야 한다.
- UI/voice 상태 전이는 stale, duplicate, cancellation, race에도 안전해야 한다.
- 테스트는 실행 중인 Picky 앱, 실제 `~/.pi`, 마이크, TTS, keychain, 외부 네트워크를 우연히 건드리지 않아야 한다.

### 4. 가장 작은 유효 계층을 고른다

`references/test-layer-decision.md`의 순서대로 검토한다.

1. Pure policy/reducer unit
2. Swift orchestration 또는 view projection
3. agentd unit
4. agentd integration
5. Cross-language protocol contract
6. UI/E2E 후보
7. Runtime/package smoke

같은 신뢰도를 주면 더 작고 빠른 계층을 선택한다. 모든 계층에 테스트를 추가하지 않는다. 선택하지 않은 상위 계층은 제외 이유를 남긴다.

### 5. 계획을 비례해서 남긴다

계층 선택이 명백한 변경은 검증할 계약과 선택한 테스트 경계를 한두 문장으로 적고 바로 진행한다. 승인을 기다리지 않는다.

여러 경계에 걸치거나, 계층 선택이 갈리거나, 사용자가 계획을 요청한 경우에만 아래 Test Plan Card를 쓴다. 이때도 해당 없는 항목은 지우거나 한 줄로 줄인다.

```markdown
## Test Plan Card

- 변경 대상:
- 보장할 사용자/시스템 계약:
- 관련 Picky 불변조건:
- 후보 계층:
  - Pure policy/reducer:
  - Swift orchestration:
  - View projection:
  - agentd unit:
  - agentd integration:
  - Cross-language contract:
  - UI/E2E 또는 runtime smoke:
- 최종 선택과 제외 이유:
- 핵심 케이스:
  - 정상 경로:
  - 오류/취소:
  - stale/duplicate/race:
  - 이전 데이터·프로토콜 호환성:
- fake/mock 경계:
- 작성 위치:
- 가장 좁은 실행 명령:
- 전체 검증 필요 여부:
- 참고 근거:
- rule gap / 확인 질문:
```

### 6. 필요한 경우 질문한다

다음 상황에서는 추측으로 테스트를 작성하지 말고 `ask_user_question`을 사용한다.

- 실제 앱 재실행, macOS 권한, 실제 마이크/오디오, keychain, 외부 API 자격 증명이 필요하다.
- 실제 WindowServer(앱 활성화, key window, 포커스 복귀)가 아니면 증명할 수 없어 격리 VM의 UI-effect 게이트 대상이 되는데, 그 범위가 사용자 기대보다 크다. 이런 테스트를 로컬 데스크톱에서 opt-in해 실행하지 않는다.
- 테스트가 실제 사용자 홈, 설치된 Pi, 실행 중인 daemon 또는 영구 파일을 변경할 수 있다.
- 문서와 가까운 테스트 패턴이 충돌해 계층 또는 mock 경계 선택이 크게 달라진다.
- 패키지/서명/runtime smoke 범위가 사용자 기대보다 커질 수 있다.

### 7. 필요한 테스트를 작성한다

코드 변경이나 테스트 구현을 요청받았고, 변경이 사용자 가시 결과·공개 입출력·저장 상태·프로토콜 호환성·외부 효과를 바꾸면 테스트를 추가하거나 기존 테스트를 확장한다. 기존 테스트가 이미 계약을 덮으면 새로 만들지 않는다. 계획·전략·리뷰만 요청받았다면 이 단계를 건너뛴다.

- 기존 사용자 변경을 덮어쓰지 않는다.
- `references/common-test-conventions.md`와 가까운 High 신뢰도 패턴을 따른다.
- 외부 경계만 fake/mock하고 핵심 reducer/policy/SUT는 실제 구현을 사용한다. mock이 돌려준 값을 그대로 다시 읽는 테스트는 아무것도 검증하지 않는다.
- 기대값은 테스트 본문에 손으로 쓴 값이나 독립된 근거(스펙, 공유 fixture, 다른 구현)로 정한다. 프로덕션과 같은 헬퍼나 알고리즘으로 기대값을 다시 계산하면 둘이 함께 틀려도 통과한다.
- 라우팅·상태 변경은 콜백이 불렸는지에서 멈추지 않는다. 실제 production 이벤트 경로(v1/v2처럼 경로가 둘이면 실제로 쓰는 쪽)를 따라 최종 저장 상태나 렌더 결과까지 확인한다.
- 호출 횟수·순서는 그것이 계약일 때만 단언한다. 중복 억제, exactly-once 전송, 취소 후 외부 효과 없음이 그런 경우다.
- 버그 회귀 테스트는 수정 전 코드에서 실패하는지 확인한다. 수정을 잠시 되돌린 채 실행해 보고, 실패하지 않으면 재현 조건이 틀린 것이다.
- 정상 경로만이 아니라 관련 있는 오류, 취소, stale, duplicate, race를 검토한다.
- protocol 변경이면 Swift 모델, TypeScript schema, fixture, 양쪽 테스트를 하나의 계약 세트로 다룬다.
- 실제 앱을 재시작하지 않는다.

### 8. 좁은 검증부터 확대한다

1. 변경한 테스트 파일 또는 suite만 실행한다.
2. 의도한 테스트가 실제로 실행됐는지 출력이나 `.xcresult`로 확인한다. 선택된 테스트가 0개이거나 `IDELaunchErrorDomain` Code 20(`Could not launch "PickyTests"`)이면 통과가 아니다. 빌드 성공은 컴파일만 증명한다.
3. 변경한 동작을 덮는 테스트가 통과하면 멈춘다. 관련 contract suite나 전체 suite로는 protocol 변경, 실패, 덮이지 않은 위험이 있을 때만 넓힌다. 습관적으로 전체 suite를 돌리지 않는다.
4. 실패 시 제품 회귀, 테스트 결함, 환경/flaky 가능성을 구분해 보고한다. 간헐적으로 보이면 그 파일만 한 번 다시 돌리고, 원인이 풀리지 않으면 flaky를 통과라고 부르지 않는다.

## 빠른 명령

```bash
# Swift 단일 suite (Xcode 27.1, 공유 AgentDD)
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" \
  test -only-testing:PickyTests/<SuiteName>

# Swift 전체 suite가 필요한 경우: 공유 Speech/Audio/launcher 충돌을 피하는 serial 예시
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
xcodebuild -project Picky.xcodeproj -scheme Picky -skipPackagePluginValidation \
  -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath "$HOME/Library/Caches/Picky/AgentDD" \
  -parallel-testing-enabled NO test

# agentd 단일 파일
pnpm --dir agentd exec vitest run src/path/to/file.test.ts

# agentd protocol contracts
pnpm --dir agentd run test:contracts

# agentd 전체 suite: 병렬 안전 파일 + isolated server
pnpm --dir agentd run test:ci

# flaky 분류용 완전 serial 재현
pnpm --dir agentd run test:serial
```

Swift 명령은 `AGENTS.md`의 Xcode 27.1·공유 DerivedData 규칙을 따른다. 같은 경로를 쓰는 다른 `xcodebuild`가 돌고 있으면 기다리고, 종료 상태 보존 패턴도 `AGENTS.md`를 따른다. 명령은 대상 파일과 현재 package scripts를 확인한 뒤 사용한다. 문서보다 실제 scripts가 달라졌다면 `rule gap`으로 보고한다.

환경 때문에 생기는 거짓 실패:

- 모든 디스플레이가 잠자고 있으면 스크롤과 애니메이션이 진행되지 않아 오프스크린 테스트 일부가 실패한다. `system_profiler SPDisplaysDataType | grep "Display Asleep"`로 확인하고, 잠들어 있으면 `caffeinate -d -u`를 앞에 붙인다.
- Swift 테스트 호스트는 셸의 PATH를 물려받지 않는다. Picky.app에 번들된 Node만 있는 Mac에서는 `PickyAgentDaemonLauncherTests` 등이 "node not found in PATH"로 실패한다. 이것은 제품 회귀가 아니다.
- `test:contracts`는 `protocol.test.ts`, `prompt-builder.test.ts`, `pi-event-normalizer.test.ts`만 돈다. Host, vault, meeting 같은 다른 `contracts/<영역>/` fixture는 그 fixture를 읽는 테스트 파일을 직접 실행한다.

## 완료 보고

계획만 작성한 경우:

- 선택한 테스트 계층과 제외 이유
- 핵심 계약과 케이스
- 작성 위치와 실행 명령
- 참고 근거와 rule gap

테스트까지 작성한 경우:

- 변경 파일
- 실제로 실행된 테스트와 결과(몇 개가 돌았는지 포함)
- 그 테스트가 증명한 계약(3단계 문장)
- 버그 회귀라면 수정 전 코드에서 실패하는 것을 확인했는지
- 미실행 검사와 남은 리스크

## 금지

- 실행 중인 Picky 앱을 테스트 편의를 위해 재시작하지 않는다.
- 테스트에서 실제 `~/.pi`, Picky Application Support, keychain, 마이크 또는 외부 서비스에 의존하지 않는다.
- UI 구조, private state, 우연한 호출 순서만 고정하지 않는다.
- 기대값을 프로덕션과 같은 로직으로 다시 계산하지 않는다.
- 소스 텍스트를 읽어 특정 헬퍼나 코드 패턴이 있는지 검사하는 것으로 동작 검증을 대신하지 않는다. `AGENTS.md`가 요구하는 아키텍처·정적 가드는 예외다.
- 렌더 이미지를 OCR(`VNRecognizeTextRequest`, `import Vision`)로 읽어 단언하지 않는다. 같은 렌더를 실행마다 다르게 읽어 무작위로 실패하며, 아키텍처 가드가 막는다.
- 임의의 긴 sleep으로 async race를 숨기지 않는다.
- 프로토콜 변경을 한 언어의 테스트만으로 완료 처리하지 않는다.
- HUD 성능 회귀를 기능 테스트만으로 증명했다고 주장하지 않는다.
