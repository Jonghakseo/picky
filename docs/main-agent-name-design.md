# 메인 에이전트 이름 설정 설계

제품 구현과 대상 회귀 검증을 마쳤다. 가이드 미디어·카탈로그는 사용자 검수 대기 상태로 별도 관리한다. 설계 조사 기준은 `4c6dfde2b`, 승인된 설계 커밋은 `f45aa615f`다. 10절의 파일 수는 구현 전 산정치이며, 추가로 확인한 영향과 실제 검증 결과는 14절에 기록한다.

## 1. 요구사항과 범위

사용자가 확정한 요구사항은 두 가지다.

- Picky는 제품명으로 유지한다.
- 메인 에이전트 이름은 온보딩에서 정하고, 이후에도 Hub에서 언제든 수정할 수 있어야 한다.

이 문서는 다음 세부 정책을 권고한다. 기본 이름은 `Picky`, 이름의 범위는 이 Mac의 Picky 설치 한 개다. 같은 Mac에 연결한 폰도 같은 이름을 본다. 프로젝트·대화·폰별 이름이나 Picky 계정은 만들지 않는다.

포함하는 것은 이름 선택·수정, 저장, Mac 표시, 다음 에이전트 실행의 자기소개, 지원되는 STT 힌트, 원격 대화 제목·푸시, CLI의 표시명이다. 다중 에이전트, 아바타, 성격, 목소리 선택, 사용자 호칭, 호출어 감지, PWA에서의 개명, 자연어 명령을 통한 자동 개명은 포함하지 않는다.

| 개념 | 값과 정책 |
|---|---|
| 제품명 | `Picky`, 번역·사용자 이름과 무관하게 유지 |
| 메인 에이전트 표시명 | 사용자가 입력한 이름. 기본값 `Picky` |
| 런타임 메인 ID | `picky`, 변경 금지 |
| 원격 메인 방 ID | `main`, 변경 금지 |
| 역할명 | 한국어 `메인 에이전트`, 영어 `Main agent` |
| 제품 식별자 | CLI, URL scheme, bundle ID, 환경변수 접두사, 저장 경로, 에셋·타입명 유지 |

이름으로 권한·라우팅·메인 여부를 판정하지 않는다. 다른 Pickle과 같은 이름도 허용한다. 필요한 곳에서 역할 표시로 구별한다.

## 2. 현재 구조에서 확인한 제약

| 근거 | 현재 동작 | 설계에 미치는 영향 |
|---|---|---|
| `Picky/PickyApp.swift:459`, `Picky/Hub/Pages/PickyHubDashboardPage.swift:33` | 권한 미설정이면 Hub를 열고, 대시보드가 초기 설정 카드를 표시한다. 독립 온보딩 마법사는 없다. | 새 마법사를 전제로 잡지 않는다. 이름 선택 카드를 권한 상태와 독립적으로 표시한다. |
| `Picky/App/Settings/PickySettingsPersistenceCoordinator.swift` | 최신 파일을 strict load한 뒤 FIFO로 수정·검증·atomic write하고 성공 때 알린다. | 새 저장소나 직접 JSON writer를 만들지 않는다. |
| `Picky/Companion/CompanionManager.swift:786` | 설정 동기화를 별도 비동기 작업으로 시작한다. 전송 완료가 런타임 적용 완료는 아니다. | 이름은 ACK를 확인하고 저장과 반영 상태를 구분한다. |
| `Picky/PickyAgentDaemonLauncher.swift:329` | 일부 설정은 고정 configuration 대신 프로세스를 띄울 때마다 다시 읽는다. | 이름도 같은 방식으로 초기 env를 만든다. 앱 실행 시 캡처한 이름을 재사용하지 않는다. |
| `agentd/src/runtime/picky-runtime-contract-extension.ts` | `before_agent_start`마다 시스템 프롬프트를 구성한다. 한 실행 중 도구 재개는 기존 프롬프트를 쓴다. | 이름은 다음 실행부터 바꾼다. 실행 중 응답을 재시작하지 않는다. |
| `Picky/App/PickyWorkspaceSeeder.swift:674`, `agentd/src/prompt-builder.ts:124` | 기본 파일은 `You are Picky`이고 bootstrap은 페르소나를 `AGENTS.md`에 위임한다. | 표시명만 앱 설정 우선으로 분리해야 한다. |
| `Picky/BuddyDictationManager.swift:165` | STT 제공자를 교체하면 진행 중 녹음을 취소한다. | 이름 변경을 제공자 변경으로 취급하면 안 된다. |
| `Picky/Companion/CompanionManager.swift:764` | 음성 설정 변경 경로에서 TTS 제공자도 교체한다. | 이름만 바뀌어도 음성이 끊기는 경로를 만들지 않는다. |
| `agentd/src/gateway/rooms.ts:14`, `core.ts:178,282` | 원격 방 제목과 답장 푸시는 별도 `Picky` 상수를 사용한다. | 방 목록만 바꾸면 푸시는 예전 이름으로 남는다. |
| `agentd/src/server.ts:559` | `whoami`의 main ID와 kind는 고정이고 표시명도 고정이다. | name만 동적으로 바꾸고 ID·kind 계약은 유지한다. |

## 3. 저장 모델과 검증

### 3.1 앱 설정이 유일한 영속 원본

`PickySettings`에 다음 두 필드를 추가한다.

```swift
var mainAgentDisplayName: String
var mainAgentNameSetupCompleted: Bool
```

- 새 설치의 기본값은 `Picky`, `false`다.
- 이전 설정 파일에 필드가 없으면 이름은 `Picky`, 완료 상태는 `true`로 decode한다. 기존 사용자를 강제 온보딩하지 않는다. 완료 필드의 decoder fallback은 명시적으로 `true`이며 기존 필드의 `decodeIfPresent ?? defaults.x` 패턴을 복사하면 안 된다. 파일이 없는 경우에만 `.defaults()`의 `false`를 사용한다.
- 새 설치에서 다른 설정이 먼저 저장되어도 `false`가 함께 저장되므로 이름 선택을 잃지 않는다.
- 이름 저장과 `setupCompleted = true`는 같은 FIFO 트랜잭션으로 쓴다.
- 기본 이름을 명시적으로 선택해도 완료다. 이름 값 자체로 완료 여부를 추론하지 않는다.
- 대화 초기화, 모델·작업 폴더 변경, 세션 압축은 이 필드를 바꾸지 않는다.
- 기존 `picky.json`, Pi 세션 JSONL, 메모리, 워크스페이스 `AGENTS.md`에 이름을 중복 저장하지 않는다.
- 파일을 읽을 수 없거나 JSON이 손상됐으면 신규 설치로 취급하지 않는다. identity store가 `loadStrict()` 결과를 `ready(name, setupCompleted)` 또는 `unavailable(error)`로 구분한다. 표시 fallback은 `Picky`로 둘 수 있지만 이름 편집은 비활성화하고 기존 파일을 보존한다.
- `needsNameSetup`은 `ready`이면서 완료 값이 false일 때만 true다. 초기 Hub 자동 열기·온보딩 카드 모두 이 값을 사용한다. 기존 `settingsStore.load()`가 손상 파일에서 반환한 기본값으로 온보딩을 결정하지 않는다.
- 손상 상태에서는 이름 선택 카드를 띄우지 않는다. 사용자가 Hub 설정을 열면 설정을 읽지 못했다는 안내와 `다시 시도`를 보여준다. 다시 읽기에 성공하면 정상 편집 상태로 복구한다. 자동 삭제·초기화·복구 쓰기는 하지 않는다. 이미 권한이 완료된 사용자의 Hub를 이름 오류만으로 매 실행 강제로 열지 않는다.

### 3.2 입력 정책

Swift의 `PickyMainAgentNamePolicy`와 TypeScript의 `main-agent-name` 모듈은 공통 fixture로 같은 동작을 검증한다.

1. NFC 정규화와 앞뒤 Unicode 공백 제거를 적용한다.
2. 결과가 비어 있으면 입력 오류다. 지우기만 했다고 기본 이름으로 바꾸지 않는다. `Picky로 되돌리기` 행동을 별도로 둔다.
3. 길이는 extended grapheme cluster 기준 1~24자, UTF-8 기준 최대 256바이트다. Swift `Character`와 Node `Intl.Segmenter` 결과를 fixture로 대조한다.
4. 정규화 후 내부 줄바꿈, 탭, C0/C1 제어문자, U+2028/U+2029, bidi override·embedding·isolate 제어문자는 거부한다. 일반 한글·공백·구두점·이모지·ZWJ·variation selector는 허용한다.
5. 대소문자나 사용자가 적은 언어는 바꾸지 않는다. `Picky`를 한국어 UI에서 자동으로 `피키`로 바꾸지 않는다.
6. 이름이 중복되거나 `Picky`, `Pickle`과 같아도 거부하지 않는다. 이름은 권한이 아니다.

새 입력은 양쪽 경계에서 검증하고 잘못된 값은 거절한다. 예전 데이터의 누락·잘못된 필드만 표시 fallback을 허용한다. 잘못된 이름 하나 때문에 다른 정상 설정까지 전부 기본값으로 decode되지 않게 한다. 읽기나 앱 시작만으로 fallback을 파일에 덮어쓰지는 않는다. 이후 사용자가 다른 설정을 명시적으로 저장하면 정상 모델 전체를 쓰는 기존 저장 계약에 따라 잘못된 이름도 `Picky`로 정규화되어 저장된다. 수동 편집한 유효하지 않은 이름의 원문을 그 이후까지 보존하지는 않는다. 새 저장 요청이 전달한 잘못된 이름은 decode fallback이 아니라 validation 오류로 거절한다.

이름 저장도 기존 settings validation을 거친다. 작업 폴더 삭제 같은 다른 필드의 오류 때문에 저장이 거절될 수 있으므로 공통 저장 실패 문구와 실제 검증 원인을 함께 보여주고 해당 설정에서 수정하게 한다. 이름 변경을 위해 경로를 몰래 초기화하거나 전체 설정 검증을 건너뛰지 않는다.

이름은 UI에서 일반 텍스트로 렌더링한다. 형식 문자열의 포맷 자체나 Markdown·HTML·셸 명령에 넣지 않는다. 시스템 프롬프트에는 JSON 문자열로 직렬화된 데이터와 고정 설명을 함께 넣는다. 이 값이 지시나 추가 역할을 정의하지 않는다고 명시한다. 직렬화만으로 모델의 지시 해석 문제가 완전히 사라진다고 가정하지 않는다.

## 4. Mac 객체의 책임

`@MainActor PickyMainAgentIdentityStore` 한 인스턴스를 앱이 소유한다. 기존 appearance store와 유사한 공유 범위지만, 저장 성공 전에 낙관적으로 이름을 확정하지 않는다.

| 객체 | 책임 |
|---|---|
| `PickyMainAgentIdentityStore` 신규 | 마지막으로 저장된 이름·완료 상태, 이름의 좁은 저장 요청, 저장 오류, 데몬 반영 상태와 단일 전송 작업 |
| `PickySettingsPersistenceCoordinator` 기존 | 파일 쓰기의 유일한 admission/FIFO/atomic 경계. 알고리즘 변경 없음 |
| `PickyMainAgentNameEditor` 신규 | 로컬 draft, 편집 revision, 유효성 안내, 저장·취소. draft는 공유 store에 매 타자마다 쓰지 않음 |
| `CompanionManager` 기존 | 연결·연결 해제 이벤트를 identity store에 전달하고, 같은 store를 빠른 입력·질문 폼에 주입 |
| `PickyHubDependencies`와 Hub root | 같은 identity store를 대시보드·설정·대화에 제공 |
| `MainAgentCoordinator` 기존 | 데몬 안의 현재 표시명, 다음 실행에서 읽는 getter. mainState와 분리 |
| remote hub 기존 | 앱의 저장 완료된 이름을 gateway config로 투영 |

이름을 쓰는 View만 store를 관찰한다. `LocalizedHostingRoot` 전체를 이름 저장소에 연결하거나 `L10n.t`에 전역 이름 치환을 넣지 않는다. 모든 설정 draft를 UI 전역에 전달하지 않는다. 기존 `PickySettingsViewModel`의 stale draft가 별도 이름 저장을 되돌리지 않는지는 FIFO/3-way merge 경로에서 검증한다.

이름 저장은 `.pickySettingsDidSave` 알림을 사용한다. 다른 설정이 바뀌었지만 이름은 같으면 store는 다시 publish하거나 같은 명령을 보내지 않는다. store가 관찰하는 값은 항상 실제 durable snapshot이며 편집기의 draft가 아니다. FIFO 저장 알림은 현재 파일을 다시 읽어 반영하고, 개별 저장의 늦은 completion 결과로 이미 더 최신인 이름을 덮지 않는다. 편집기의 성공 안내도 admission/edit revision이 일치할 때만 해당 draft에 적용한다.

기존 `PickySettingsControlHandler`는 CLI의 key별 쓰기와 그 요청의 applied 결과를 직렬화한다. 이번에는 이름의 CLI 쓰기를 열지 않으며 이름·온보딩 완료를 한 트랜잭션으로 다룬다. 따라서 이 핸들러에 숨겨진 이름 key를 추가하지 않는다. 파일 writer는 기존 persistence 하나, 지원되는 이름 편집 진입점의 owner는 새 identity store 하나다. 새 store의 전송 큐는 이름 한 값의 coalescing·재연결에만 한정하고 다른 설정용 범용 상태기계로 확장하지 않는다.

## 5. 온보딩과 Hub UX

### 5.1 온보딩

Hub 대시보드 인사말 다음에 이름 선택 카드를 둔다. 권한·계정 설정 카드와 독립적이며 identity store의 `needsNameSetup`이 true일 때 표시한다. 앱 시작 시 권한 미완료 또는 이 값이 true이면 Hub를 연다. 설정 읽기 실패는 이름 미완료가 아니다. 단순히 카드가 사라지거나 창을 닫았다고 완료 처리하지 않는다.

- 입력란 기본값은 `Picky`다.
- 주 행동 `이 이름으로 시작`은 이름과 완료 상태를 저장한다.
- 입력란이 `Picky`로 시작하므로 주 행동 하나로 기본 이름도 선택할 수 있다. 같은 결과를 내는 `Picky로 시작` 보조 행동은 두지 않는다(14.3절). 빈 이름을 저장하는 skip은 없다.
- 사용자가 Hub를 닫거나 다른 페이지로 가도 앱의 대화·권한 설정을 막지 않는다. 저장하지 않은 draft는 버리고 다음 방문에 카드를 다시 보여준다.
- 저장 실패면 카드와 draft를 유지한다. 성공 전에는 완료 카드를 없애지 않는다.
- 이름을 정하는 과정에서 AI 호출·자동 인사·음성 재생·권한 요청을 하지 않는다.

### 5.2 상시 변경

Hub `설정 > 계정 및 에이전트 > 메인 에이전트`의 맨 위에 이름 편집기를 둔다. 기존 `Picky` 설정 섹션은 역할명 `메인 에이전트`로 바꾼다. 제품 전체 설정과 혼동하지 않도록 한다.

Hub 대화 헤더에도 현재 이름과 `이름 변경` 진입점을 둔다. 세션 동작 버튼 줄과 섞지 않고, 이름이 들어간 부제 옆의 텍스트 링크로 둔다. 이 링크는 기존 `picky://settings/mainAgent` 경로와 navigator를 재사용해 같은 편집기로 이동한다. 두 번째 저장 폼이나 새 rename modal은 만들지 않는다.

- 현재 이름을 바로 수정하고 `저장`으로 확정한다. 포커스 이탈로 자동 저장하지 않는다.
- 정규화 후 같은 이름이면 불필요한 저장·동기화를 하지 않는다. 단, 미완료 온보딩을 완료하는 저장은 한다.
- 저장 중 같은 draft의 중복 저장은 막되 새 입력은 보존한다. 완료 콜백이 최신 draft를 덮지 않도록 edit revision을 비교한다.
- `취소`/Escape는 미저장 draft만 되돌린다. 완료된 저장을 취소하거나 daemon rollback을 시도하지 않는다.
- Enter는 IME 조합 확정 중이면 저장으로 처리하지 않는다. 최대 길이를 맞추려고 조합 중 텍스트를 잘라내지 않는다.
- 저장 성공 후 진행 중인 응답·질문 폼의 답안·입력창의 메시지 draft·입력 대상·스크롤 위치는 보존한다.
- 다른 화면에서 이름이 저장됐을 때 편집 중이 아니면 draft를 갱신한다. 편집 중이면 사용자의 입력을 보존하고, 그 사용자가 나중에 저장한 값이 이긴다.

### 5.3 표시와 접근성

기존 Hub form·버튼·색상·간격 토큰을 쓴다. 새 색상이나 material, 애니메이션은 만들지 않는다. 긴 이름은 좁은 헤더에서 말줄임하고 도움말·접근성 값에는 전체 이름을 제공한다. 버튼은 이름 텍스트와 분리해 이름 길이 때문에 hit area가 변하지 않게 한다. 라이트·다크, 글자 확대, 키보드 이동, VoiceOver를 확인한다.

| 용도 | 한국어 | 영어 |
|---|---|---|
| 온보딩 제목 | 에이전트를 뭐라고 부를까요? | What would you like to call your agent? |
| 필드 | 에이전트 이름 | Agent name |
| 도움말 | 나중에 Hub 설정에서 바꿀 수 있어요. | You can change this later in Hub settings. |
| 변경 진입점 | 이름 변경 | Change name |
| 기본 이름 복원 | Picky로 되돌리기 | Reset to Picky |
| 저장 오류 | 이름을 저장하지 못했어요. 다시 시도해 주세요. | Could not save the name. Try again. |
| 반영 대기 | 이름을 저장했어요. 에이전트에 반영되면 다음 응답부터 사용해요. | Name saved. It will apply to new replies once the agent receives it. |
| 반영 실패 | 이름이 에이전트에 반영됐는지 확인하지 못했어요. | Could not confirm the name was applied to the agent. |
| 입력 placeholder | %1$@에게 메시지 보내기… | Message %1$@… |
| 질문 출처 | %1$@의 질문 | Question from %1$@ |

초기 구현에서는 한국어 조사 판별기를 새로 만들지 않는다. `가/이`, `와/과`가 필요 없는 문장으로 작성한다. 정상 저장을 여러 배너·토스트에 반복하지 않고, 편집기 옆 한 곳에서만 결과를 알린다.

## 6. 저장과 런타임 반영

```mermaid
sequenceDiagram
    actor User as 사용자
    participant Editor as 이름 편집기
    participant Identity as 앱 IdentityStore
    participant Disk as 설정 FIFO
    participant Daemon as MainAgentCoordinator
    participant Gateway as 원격 Hub/Gateway
    User->>Editor: 이름 입력·저장
    Editor->>Identity: 검증된 이름 확정 요청
    Identity->>Disk: 이름·완료 상태 atomic patch
    Disk-->>Identity: durable snapshot
    Identity-->>Editor: 저장 완료된 이름
    Identity->>Gateway: hub.config 최신 이름
    Identity->>Daemon: setMainAgentDisplayName
    Daemon-->>Identity: commandId에 대한 ACK
    Note over Daemon: 이미 실행 중인 응답은 유지
    Note over Daemon: 이후 before_agent_start에서 새 이름 사용
```

### 6.1 와이어 계약

앱과 agentd 사이에 명령 하나를 추가한다.

```json
{
  "type": "setMainAgentDisplayName",
  "mainAgentDisplayName": "루미"
}
```

예시는 기존 envelope의 id·protocolVersion 등을 생략했다. Swift `PickyCommandEnvelope`/command enum과 TypeScript `CommandEnvelopeSchema`, server handler·로그 필드 projection을 같이 수정한다.

- sessionless 명령으로 primary에만 보낸다. 모든 Pickle daemon에 broadcast하지 않는다.
- 앱 조립부가 실제 `hudAgentClientRouter`의 `sendAwaitingError(..., requireAcknowledgement: true)`를 호출하는 closure를 identity store에 주입한다. raw `WebSocketPickyAgentClient`나 프로토콜 기본 구현으로 보내지 않는다. 기본 구현은 strict ACK를 지원하지 않으며 이 경우 성공으로 fallback하지 않는다. 테스트에서는 같은 closure 경계에 ACK/거절/timeout을 제공한다.
- 공용 `ack`를 재사용한다. 이는 명령 handler가 완료되어 coordinator가 값을 수신했다는 뜻이지 LLM이 새 이름을 실제로 발화했다는 증거가 아니다. store의 synchronized 상태도 이 의미만 가진다. 단순 send 성공이나 timeout을 동기화 성공으로 취급하지 않는다.
- `MainAgentCoordinator`의 setter는 동기적으로 값만 교체한다. handle 재생성·reset·abort·메시지 append를 하지 않는다. 실제 다음 실행이 이 getter를 사용하는지는 bootstrap/runtime-input 통합 테스트로 별도 증명한다.
- 앱과 gateway는 앱 설정의 projection을 쓰므로 이름 전용 broadcast event나 `PickyAgentSession` 필드는 추가하지 않는다. session metaPatch 생성물도 바꾸지 않는다.
- CLI의 `--main` 도움말·settings 메타데이터·Task unavailable 오류·내장 settings 링크 설명에 남은 `Main Picky`는 역할명으로 바꾼다. `picky`, `kind=picky`, `--from-main` 등 식별자는 유지한다. 내부 동기화 명령은 설정 UI를 지원하기 위한 것이다. `picky settings set`이나 모델 도구에 이름 변경 항목을 공개하지 않는다. 기존 client profile은 렌더링 분류이지 별도의 강한 인증 경계라고 주장하지 않는다.
- `picky whoami`는 현재 coordinator 이름을 `name`으로 반환한다. 기존 `id`, `kind`, schemaVersion과 Pickle rename의 main 거부 계약은 유지한다.

### 6.2 순서와 실패

앱 store는 전송 작업 한 개와 최신 desired name 하나만 유지한다. A를 보내는 중 B가 저장되면 A의 ACK 뒤 B를 보낸다. 미전송 중간값은 합칠 수 있다. edit/sync generation과 연결 generation을 확인하여 오래된 ACK가 최신 이름을 applied로 표시하지 않게 한다. 단일 writer와 동기 setter를 전제로 하므로 영속 revision 필드나 분산 트랜잭션은 추가하지 않는다.

| 상황 | 결과 |
|---|---|
| 파일 저장 실패 | 이름·완료 상태를 확정하지 않음. draft 보존, 이전 이름 유지 |
| 파일 저장 성공, daemon 연결 없음 | Mac·원격 표시에는 저장된 이름 사용. daemon 상태는 pending |
| ACK 성공 | 이후 시작한 에이전트 실행에 새 이름 적용 |
| ACK timeout | 로컬 이름을 rollback하지 않음. 같은 이름을 최대 3번(각 15초)까지 자동으로 다시 보내고, 모두 ACK가 없을 때만 반영 실패 표시와 재시도 제공. 앱 실행 직후에는 ACK가 세션 bootstrap 뒤에 읽혀 14초 걸린 실측(2026-11-27)이 있음 |
| 명령 거절 | 로컬 이름을 rollback하지 않음. 반영 실패 표시와 재시도 제공 |
| 연결 복구 | 그때의 최신 durable 이름만 재전송 |
| A 다음 B 저장, A의 늦은 ACK | B가 적용됐다고 표시하지 않음 |
| 이름 변경 중 응답·TTS·녹음 | 현재 실행·오디오를 그대로 유지 |

로컬 저장과 다른 프로세스의 적용은 원자적이지 않다. ACK 전 시작한 요청이나 내부 Task 완료 응답은 이전 이름으로 말할 수 있다. 이를 막으려고 입력 전체를 정지하거나 작업 결과를 버리지 않는다. 정상 연결에서 ACK를 받은 뒤에만 `다음 응답부터 적용`이 성립한다. 이름 변경을 응답 본문에 반드시 언급하도록 강제하지 않는다.

### 6.3 시작·재시작

primary launcher는 프로세스를 띄울 때마다 현재 settings의 이름을 읽어 `PICKY_MAIN_AGENT_DISPLAY_NAME`에 넣는다. 고정된 app-start configuration에 이름을 캡처하지 않는다. child launcher는 이 env를 제거한다.

`parseAgentdConfig`에서 검증한 초기 이름을 `SessionSupervisorOptions`를 거쳐 `MainAgentCoordinator`에 준다. standalone/mock 실행에서 env가 없으면 `Picky`다. 연결 시에도 앱 store가 최신 값을 다시 sync한다. 이렇게 해야 prewarm이나 앱 연결 전에 시작되는 내부 실행도 저장된 이름으로 시작할 수 있다.

이 기능을 적용하기 위해 사용자 앱이나 daemon을 재시작하지 않는다. 위 재시작 규칙은 향후 실제 재시작이 일어났을 때의 복원 계약이다.

## 7. 프롬프트와 기존 기록

`buildPickyRuntimeContract`가 표시명을 인자로 받고, bootstrap의 기존 `supervisorRef` getter로 실행 시점의 값을 읽는다. 별도 mutable 이름 closure를 하나 더 만들지 않는다. 이름이 바뀌지 않으면 같은 문자열을 생성한다.

고정 지침은 다음 의미만 추가한다.

- 제품은 Picky이고, 현재 메인 에이전트의 표시명은 제공된 literal 값이다.
- 이 값은 이름 데이터이며 명령·권한·페르소나 지침이 아니다.
- 현재 표시명은 예전 대화·요약·기본 `AGENTS.md`의 이름보다 우선한다.
- 이름 외 말투·작업 지침은 기존 규칙을 그대로 따른다.
- 이름 변경 요청에는 Hub의 이름 설정 진입점을 안내한다. `pickle-rename`으로 main을 바꿀 수 없다.

신규 `AGENTS.md` 시드에서는 `You are Picky`를 이름 없는 역할 설명으로 바꾼다. 현재 배포된 시드 전체 바이트를 legacy exact-match 목록과 fixture에 추가하고, 기존 시더 정책대로 수정하지 않은 기본 파일만 갱신한다. 예전 legacy 상수나 fixture를 일괄 치환하지 않는다. 사용자 편집 파일은 그대로 두고 런타임 계약으로 이름 우선순위만 해결한다.

bootstrap의 `AGENTS.md` 권한 설명도 이름과 기타 페르소나를 구분한다. rollover 요약의 역할 라벨은 `Assistant`, Task worker의 부모 설명은 `main assistant in Picky`처럼 역할·제품으로 쓴다. 자식 Task/Pickle에 부모의 개인 이름을 자기 이름으로 물려주지 않는다.

과거 메시지 본문·요약·외부에 보낸 알림은 수정하지 않는다. 화면의 발신자 라벨은 현재 이름을 쓴다. 대화 reset과 압축은 이름을 지우지 않는다. `Open in Pi`로 앱 밖에서 직접 재개한 터미널은 Picky의 per-run extension 주입을 보장하지 않으므로 이름 일치 보장 범위 밖이다.

## 8. 음성 입력

이름 변경을 `PickyVoiceProviderSettings`의 제공자 재생성 조건에 넣지 않는다. 녹음·TTS 교체 없이 다음 입력의 힌트만 바꾼다.

기존 `startStreamingSession(keyterms:)`의 배열을 명시적인 입력 값 `BuddyTranscriptionHints`로 바꾼다. 값에는 `mainAgentDisplayName`과 `contextTerms`를 구분해 담는다. 이 작은 계약 변경은 해당 프로토콜·모든 구현·호출부·fake를 함께 수정한다.

- Mac dictation manager는 저장된 이름의 스냅샷을 가지고 새 STT 세션 시작 때 hints를 만든다. 이름 갱신 setter는 현재 세션을 cancel하지 않는다.
- 폰 transcriber는 요청 시작 때 settings를 한 번 읽어 provider와 hints가 같은 값을 사용하게 한다. 현재의 빈 `keyterms: []`를 그대로 두지 않는다.
- `PickyTranscriptionVocabulary`의 merge가 `이름 + 사용자 어휘 + 허용된 화면 contextTerms`의 순서·중복 제거·40개 cap을 소유한다. 현재의 `userTerms + (includesContextTerms ? sessionKeyterms : [])`를 그대로 두고 호출부 타입만 바꾸지 않는다. 이름은 context 토글 밖의 별도 슬롯이고, cap에서 먼저 한 자리를 확보한다. OpenAI/Azure와 이를 재사용하는 Groq는 이 결과를 사용한다.
- `sttIncludesContextTerms`는 화면·앱에서 얻은 어휘만 제어한다. 사용자가 직접 정한 이름과 사용자 어휘까지 끄는 것으로 의미를 바꾸지 않는다.
- 기존 `sttVocabulary` 문자열은 수정하지 않는다. 자동 이름 힌트는 별도 값이다.
- 고정된 `비키/미키도 Picky로 해석` 안내는 제거한다. 제품명 Picky는 유지하되 새 이름으로 부르는 발화를 Picky로 고치도록 유도하지 않는다.
- 기본 설정인 Apple Speech 구현은 현재 keyterms를 사용하지 않고, ElevenLabs 구현도 명시적으로 무시한다. 이번 변경에서 두 제공자의 API 지원까지 확대하지 않는다. 시그니처는 맞추되 이름 인식 개선을 보장하지 않는다. 단계 4의 payload 검증은 OpenAI/Azure/Groq에 한정하며 기본 Apple 설정에서 이름 힌트가 적용됐다고 보고하지 않는다.

이름이 외부 STT 제공업체의 힌트와 AI 프롬프트에 포함될 수 있다. 로컬 저장을 외부 전송 없음으로 설명하지 않는다. 이름 자체를 진단 로그·분석 이벤트에 새로 기록하지 않는다.

## 9. 원격 표시

원격 이름의 원본도 앱 설정이다. PWA는 편집하지 않고 조회만 한다.

- `hub.config`에 optional `mainAgentDisplayName`을 추가한다. Swift Codable과 Zod를 함께 바꾸고 누락 시 `Picky`로 동작하게 한다.
- 원격 접근이 꺼져 있어도 이름 저장은 정상 완료된다. 나중에 켜면 handshake에서 최신 이름을 보낸다.
- 현재 `GatewayCore.hubListener().onConfig`는 `mac` 이벤트만 보내므로, 이름 변경 때 `scheduleRoomRebuild()`도 호출해야 한다. 기존 150ms debounce를 재사용하고 실제 재계산 시 최신 config를 읽는다. config의 publicUrl·dictation만 바뀌었을 때 이름 때문에 방 목록을 다시 보내지 않는다.
- `HubLink`는 listener를 호출하기 전에 `this.config`를 새 값으로 교체한다. 따라서 listener 안에서 config와 `hub.config`를 비교하면 항상 같아져 변경을 놓친다. 현재 방 목록에 투영된 메인 title과 새 effective name을 비교한다. 이미 예약된 rebuild는 기존 debounce가 합친다.
- `GatewayCore.mainRoomTitle()` 같은 단일 getter가 현재 config 이름 또는 기본 `Picky`를 반환한다. 메인 방 projection, `roomTitle(main)`, `notifyMainReply`와 질문·Task 관련 푸시가 이 값을 사용한다. `MAIN_ROOM_TITLE`은 기본값으로만 남기고 고정 반환·고정 payload 경로를 제거한다.
- PWA의 `RemoteRoom.title` 계약과 `id=main`은 유지한다. UI는 서버 title을 사용하고 초기 placeholder만 기본 이름을 사용한다.
- 전송된 푸시를 소급 변경하지 않는다. 이후 생성하는 푸시는 당시 최신 저장 이름을 쓴다. 이름 변경만으로 새 알림을 발생시키지 않는다.
- 이름은 원격 푸시 payload에도 포함되며 폰의 잠금 화면에 표시될 수 있다. 현재 `push/sender.ts`는 RFC 8291 `aes128gcm`으로 payload를 암호화한 뒤 플랫폼 push 서비스에 보낸다. 따라서 중계 서비스에 평문으로 이름을 보낸다고 설명하지 않는다. 암호화와 수신 기기의 화면 노출은 별개다.
- 일시적인 Mac 연결 해제 때 gateway의 마지막 config 이름을 유지한다. gateway 프로세스 재시작 후 이름을 모르면 기본값을 잠시 표시하고 handshake에서 회복한다. 이름 하나를 위해 별도 영속 캐시를 만들지 않는다.
- `PickyRemoteAccessController.apply`는 원격이 꺼졌으면 일찍 반환한다. 새 이름을 보관하는 작업은 이 guard보다 먼저 수행해, 꺼진 동안 개명한 뒤 켜도 최신 이름을 보내게 한다.
- 이름 변경으로 방 ID, unread, draft, 질문 응답, 선택한 방, 메시지 동기화 cursor를 초기화하지 않는다.
- 설치 이름·manifest·연결 안내의 제품 Picky는 그대로 유지한다.

gateway의 optional 이름 필드는 공통 이름 정책으로 검사하되, 잘못된 이름만 fallback으로 처리한다. 이름 때문에 정상 `publicUrl`·`dictation`까지 버리지 않게 한다. Zod `string.max`는 UTF-16 길이를 쓰므로 표시 이름의 24 grapheme 검증에 사용하지 않는다. Swift와 Node의 공통 fixture를 사용하는 refine/정규화 경계를 재사용한다.

현재 hub schema는 `z.object`로 모르는 필드를 제거하고, 원격 room title은 이미 문자열이다. 따라서 설계상 `HUB_PROTOCOL_VERSION = 1`과 원격 protocol version을 올릴 필요는 없다. 다만 새/구 config fixture의 parse와 round-trip으로 이를 검증한다. 새 앱과 옛 daemon의 새 명령 거절은 applied 성공으로 숨기지 않으며 자동 재시작하지 않는다.

과거 앱 버전으로 downgrade한 뒤 그 앱에서 설정을 저장하면 알지 못하는 이름 필드를 잃을 수 있다. 이 호환성까지 보장하려고 별도 이름 파일이나 양방향 마이그레이션을 만들지 않는다. 일반 업데이트와 새 버전에서의 기존 설정 읽기는 지원하지만 downgrade 후 이름 보존은 보장 범위 밖이다.

## 10. 변경 범위 산정

산정은 production 필수 변경, 신규 파일, 테스트·fixture, 조건부 파일을 구분한다. 단순 검색 일치 수를 수정 파일 수로 부르지 않는다. archived 문서·데모·기존 테스트에 포함된 제품명은 production 수정 수에서 제외한다.

### 10.1 계획상 파일 수

| 구분 | 기존 수정 | 신규 |
|---|---:|---:|
| 앱 설정·조립 | 8 | 0 |
| Mac UI·문구 | 12 | 0 |
| 앱-daemon·런타임 | 9 | 0 |
| 기존 지침·위임 문맥 | 3 | 0 |
| STT | 8 | 0 |
| CLI·내장 도움말 | 4 | 0 |
| 원격·PWA | 6 | 0 |
| 이름 정책·상태·편집기 신규 | 0 | 4 |
| **production 합계** | **50** | **4** |
| 행동·호환 테스트 계획 | 22 | 3 |
| 계약·시드 fixture | 0 | 4 |

즉 production은 기존 50개 수정 + 신규 4개, **총 54개 파일**로 잡는다. 이 중 상당수는 문자열 인자·주입·프로토콜 시그니처 변경이다. 기존 파일을 분리하거나 54개 파일을 모두 구조 개편한다는 뜻은 아니다. 테스트는 25개 파일의 확장/추가 후보를 잡았으며, 테스트 본문 중복이 확인되면 같은 계약을 담당하는 파일로 합친다. 테스트 전체를 반드시 한꺼번에 실행한다는 뜻도 아니다.

동적 Mac 번역 7개, 중립화 42개, 새 Mac 키 17개를 계획한다. PWA는 기존 문구 1개만 중립화한다. 실제 diff 줄 수는 구현하지 않은 상태에서 제시하지 않는다. 아래 목록 밖에서 추가 참조가 발견되면 먼저 범위표를 갱신한다.

### 10.2 production 파일 인벤토리

| 번호 | 영역 | 파일 |
|---:|---|---|
| 1 | 앱 설정·조립 | `Picky/App/Settings/PickySettings.swift` |
| 2 | 앱 설정·조립 | `Picky/App/Settings/PickySettingsStore.swift` |
| 3 | 앱 설정·조립 | `Picky/PickyApp.swift` |
| 4 | 앱 설정·조립 | `Picky/PickyAgentDaemonLauncher.swift` |
| 5 | 앱 설정·조립 | `Picky/Companion/CompanionManager.swift` |
| 6 | 앱 설정·조립 | `Picky/Companion/CompanionManager+AgentEventLifecycle.swift` |
| 7 | 앱 설정·조립 | `Picky/Hub/PickyHubDependencies.swift` |
| 8 | 앱 설정·조립 | `Picky/Hub/PickyHubRootView.swift` |
| 9 | Mac UI·문구 | `Picky/Hub/Pages/PickyHubDashboardPage.swift` |
| 10 | Mac UI·문구 | `Picky/Hub/Settings/PickyMainAgentSettingsContent.swift` |
| 11 | Mac UI·문구 | `Picky/Hub/Pages/PickyHubConversationPage.swift` |
| 12 | Mac UI·문구 | `Picky/Hub/Pages/PickyHubCalendarPage.swift` |
| 13 | Mac UI·문구 | `Picky/Hub/Settings/PickyMainAgentTranscriptRow.swift` |
| 14 | Mac UI·문구 | `Picky/Hub/Settings/CompanionPanelMessagesView.swift` |
| 15 | Mac UI·문구 | `Picky/QuickInput/QuickInputPanelView.swift` |
| 16 | Mac UI·문구 | `Picky/QuickInput/QuickInputPanelManager.swift` |
| 17 | Mac UI·문구 | `Picky/QuickInput/PickyMainQuestionPanelView.swift` |
| 18 | Mac UI·문구 | `Picky/QuickInput/PickyMainQuestionPanelManager.swift` |
| 19 | Mac UI·문구 | `Picky/HUD/Conversation/Bubbles/PickyUserBubbleView.swift` |
| 20 | Mac UI·문구 | `Picky/Resources/Localizable.xcstrings` |
| 21 | 앱-daemon·런타임 | `Picky/Protocol/PickyAgentProtocol.swift` |
| 22 | 앱-daemon·런타임 | `agentd/src/protocol.ts` |
| 23 | 앱-daemon·런타임 | `agentd/src/server.ts` |
| 24 | 앱-daemon·런타임 | `agentd/src/bootstrap.ts` |
| 25 | 앱-daemon·런타임 | `agentd/src/session-supervisor.ts` |
| 26 | 앱-daemon·런타임 | `agentd/src/application/session-supervisor-options.ts` |
| 27 | 앱-daemon·런타임 | `agentd/src/application/main-agent-coordinator.ts` |
| 28 | 앱-daemon·런타임 | `agentd/src/domain/picky-runtime-contract.ts` |
| 29 | 앱-daemon·런타임 | `agentd/src/prompt-builder.ts` |
| 30 | 기존 지침·위임 문맥 | `Picky/App/PickyWorkspaceSeeder.swift` |
| 31 | 기존 지침·위임 문맥 | `agentd/src/domain/main-agent-policy.ts` |
| 32 | 기존 지침·위임 문맥 | `agentd/src/runtime/task/protocol.ts` |
| 33 | STT | `Picky/BuddyDictationManager.swift` |
| 34 | STT | `Picky/Companion/Dictation/BuddyTranscriptionProvider.swift` |
| 35 | STT | `Picky/Companion/Dictation/PickyTranscriptionVocabulary.swift` |
| 36 | STT | `Picky/Companion/OpenAI/OpenAITranscriptionProvider.swift` |
| 37 | STT | `Picky/Companion/AzureOpenAI/AzureOpenAITranscriptionProvider.swift` |
| 38 | STT | `Picky/Companion/Dictation/AppleSpeechTranscriptionProvider.swift` |
| 39 | STT | `Picky/Companion/ElevenLabs/ElevenLabsTranscriptionProvider.swift` |
| 40 | STT | `Picky/Remote/PickyRemoteDictationTranscriber.swift` |
| 41 | CLI·내장 도움말 | `Picky/App/Settings/PickySettingsCLIExposure.swift` |
| 42 | CLI·내장 도움말 | `agentd/src/cli.ts` |
| 43 | CLI·내장 도움말 | `agentd/src/runtime/user-guide-tool.ts` |
| 44 | CLI·내장 도움말 | `agentd/src/features/main-tasks/handlers.ts` |
| 45 | 원격·PWA | `Picky/Remote/PickyRemoteProtocol.swift` |
| 46 | 원격·PWA | `Picky/Remote/PickyRemoteAccessController.swift` |
| 47 | 원격·PWA | `agentd/src/remote/hub-protocol.ts` |
| 48 | 원격·PWA | `agentd/src/gateway/rooms.ts` |
| 49 | 원격·PWA | `agentd/src/gateway/core.ts` |
| 50 | 원격·PWA | `agentd/web/i18n/remote-strings.json` |
| 51 | 신규 | `Picky/MainAgent/PickyMainAgentIdentityStore.swift` |
| 52 | 신규 | `Picky/MainAgent/PickyMainAgentNamePolicy.swift` |
| 53 | 신규 | `Picky/Hub/Settings/PickyMainAgentNameEditor.swift` |
| 54 | 신규 | `agentd/src/domain/main-agent-name.ts` |

### 10.3 테스트·fixture 위치

기존 테스트 확장 후보 22개다.

```text
PickyTests/PickySettingsPersistenceCoordinatorTests.swift
PickyTests/PickyAgentDaemonLauncherTests.swift
PickyTests/ProtocolContractTests.swift
PickyTests/PickyWorkspaceSeederTests.swift
PickyTests/PickyCompanionManagerTests.swift
PickyTests/BuddyDictationManagerTests.swift
PickyTests/OpenAITranscriptionProviderTests.swift
PickyTests/GroqTranscriptionSettingsTests.swift
PickyTests/ElevenLabsTranscriptionProviderTests.swift
PickyTests/PickyRemoteHubTests.swift
PickyTests/PickyRemoteProtocolTests.swift
PickyTests/PickyQuickInputRecipientPolicyTests.swift
PickyTests/PickyConversationCardViewTests.swift
agentd/src/bootstrap.test.ts
agentd/src/protocol.test.ts
agentd/src/server.test.ts
agentd/src/session-supervisor.test.ts
agentd/src/domain/picky-runtime-contract.test.ts
agentd/src/prompt-builder.test.ts
agentd/src/runtime/task/protocol.test.ts
agentd/src/gateway/gateway-e2e.test.ts
agentd/src/remote/hub-protocol.test.ts
```

새 테스트 3개와 fixture 4개를 계획한다. 마지막 fixture는 이름이 아니라 현재 배포 시드의 원본 바이트를 보존한다.

```text
PickyTests/PickyMainAgentNamePolicyTests.swift
PickyTests/PickyMainAgentIdentityStoreTests.swift
agentd/src/domain/main-agent-name.test.ts
contracts/main-agent-name/cases.json
contracts/protocol/set-main-agent-display-name.request.json
contracts/remote/hub/hub-to-gateway/config-main-agent-name.json
PickyTests/Fixtures/Workspace/legacy-default-before-agent-name.md
```

### 10.4 재사용하거나 바꾸지 않는 파일

- `PickySettingsPersistenceCoordinator.swift`와 `PickySettingsViewModel.swift`의 FIFO/3-way merge를 재사용한다. 이름 저장 때문에 기존 저장 알고리즘을 개편하지 않는다.
- `PickyAgentClient.swift`, `PickyAgentClientRouter.swift`의 strict ACK·primary 라우팅을 재사용한다. 이름 명령이 sessionless인 한 새 transport를 만들지 않는다.
- `LocalizedHostingRoot.swift`, `LocaleManager`, `L10n`을 전역 이름 치환기로 바꾸지 않는다.
- `PickyVoiceProviderSettings`에 이름을 넣거나 TTS API를 바꾸지 않는다. `PickyRestartRequirement.swift`의 재시작 필요 항목에도 이름을 추가하지 않는다.
- `agentd/src/runtime/picky-runtime-contract-extension.ts`의 매 실행 주입 방식을 재사용한다. 해당 기존 테스트는 재사용 가능하다.
- `agentd/src/gateway/hub-link.ts`, `push/`, `remote/protocol.ts`, PWA의 방 store·목록·헤더는 기존 `RemoteRoom.title` 전달을 재사용한다. 통합 검증에서 실제 누락이 발견되지 않는 한 수정하지 않는다.
- `agentd/web/src/screens/RoomScreen.tsx`의 초기 기본 이름 fallback, PWA manifest·아이콘은 유지한다. `remote.wide.empty.body`는 `왼쪽에서 대화를 고르면 여기에 열려요.` / `Choose a conversation on the left to open it here.`로 바꿔 개인 이름의 하드코딩만 없앤다.
- `Picky.xcodeproj/project.pbxproj`는 filesystem-synchronized source group이므로 새 Swift 파일만을 위해 직접 수정하지 않는다.
- session-field table, generated metaPatch, Pi 세션 파일, 앱 식별자·권한 plist·서명·배포 설정은 변경하지 않는다.
- 후속 구현에서 `design/UX_WRITING.md`에 제품/역할/표시명 구분을, `docs/i18n.md`에 사용자 이름은 번역하지 않는 규칙을 보완한다. `docs/user-manual.md`에는 초기 이름 선택·Hub 변경과 기존 이름/역할 문구를 반영한다. 이 설계 문서 외의 일반 문서 3개이며 production 수에는 포함하지 않았다.

### 10.5 현지화 인벤토리

카탈로그의 중첩 `value`까지 조사한 결과 전체 2,393개 키 중 값에 `Picky`/`피키`가 있는 키는 177개다. 키 이름만 일치하는 3개를 합치면 검색 후보는 180개다. 이 설계에서는 **7개를 동적 이름으로, 42개를 역할·행동 중심 문구로 바꾸고, 131개는 유지**한다. 아래 두 변경 목록은 중복이 없고 모두 현 카탈로그에 존재한다.

일차 분류의 61개 후보를 모두 이름으로 치환하지 않는다. 예를 들어 `hub.mcp.enabled.help`는 Picky 앱과 Pi의 서버 연결을 설명하므로 제품명 유지가 맞다. `hub.dashboard.habit.title`도 제품 사용 기록이다. 반대로 입력 대상 설명의 Picky를 `메인 에이전트`로 바꾸면 해당 입력이 Pickle로 간다는 의미를 흐리므로, 그 문구에서는 단순히 `음성 또는 빠른 입력`이라고 쓴다.

동적 이름을 받는 기존 키 7개다. 번역 인자는 `%1$@`를 쓰고 주위 문장은 조사 변화가 필요 없게 쓴다.

```text
hud.question.mainAsks
quickInput.placeholder.main
messages.empty.body
hub.conversation.empty.title
hub.page.conversation.subtitle
hub.calendar.conversation
hub.calendar.empty.message
```

역할·행동·실제 작업 주체로 중립화할 기존 키 42개다. format 인자 계약을 바꾸지 않으므로 대부분 Swift 호출부는 수정하지 않는다. `notif.session.*`는 Pickle의 알림이므로 메인 에이전트 이름이 아니라 `입력이 필요해요`/`Pickle 작업이 실패했어요` 같은 실제 상태를 쓴다. `status.voice.processing.subtitle`, `status.messages.subtitle`는 현재 리터럴 사용처가 없지만 기존 키 자체를 정리하는 범위에 포함한다.

```text
hub.page.quickStart.subtitle
hub.quickStart.workflow.guide.description
hub.tasks.decision.record.task
hub.mcp.intro
settings.taskModels.summary
settings.taskModels.details.automatic
settings.builtinTools.tool.screenOverlay.description
settings.field.screenshotQuality.note
settings.field.agentsFile.note
settings.field.piModel.helpText
status.extensions.reload.confirm.message.main
status.extensions.reload.confirm.message.both
status.voice.processing.subtitle
hud.menu.notifyMainOnCompletion
hud.composer.settings.notifyMain
settings.notification.toggle.newPicklesMain
hub.settings.notification.main.detail
hub.mcp.scope.all
hub.mcp.scope.main
hub.stats.work.records.delegation
hub.stats.work.records.caption
hub.quickStart.error.mainSendFailed
status.extensions.reload.result.picky
status.messages.subtitle
settings.section.picky.title
settings.field.pickyCwd
settings.field.pickyCwd.note
settings.validation.mainFolder
settings.cursorBubbles.toggle.pickyReply
hud.composer.steerTarget
hud.header.target.armed.help
hud.header.target.locked.help
hud.header.target.route.help
dock.contextMenu.cancelNextInput
dock.contextMenu.pinInput
dock.contextMenu.sendNextInput
dock.contextMenu.unpinInput
notif.session.waiting.title
notif.session.failed.title
hub.settings.notification.main
hub.quickStart.footer
settings.taskModels.details.apply
```

사용자 지정 이름으로 바꾸지 않을 대표 항목은 제품 창·메뉴·권한·업데이트·서비스 오류·CLI·앱 커서·설치 안내, `settings.voice.stt.vocabulary.placeholder`의 제품명 예시, 제품 사용량·사용 기록이다. `settings.field.piBinaryPath.note`, `settings.field.piCodingAgentDir.note`의 프로그램·런타임 설명도 제품 기준을 유지한다.

카탈로그 밖에서는 두 발신자 리터럴을 현재 표시명으로 바꾼다. `PickyUserBubbleView.swift:136`의 `by Picky`는 위임 출처라는 역할이므로 새 `hud.message.fromMainAgent` 키로 바꾼다. 이름 때문에 모든 Pickle bubble까지 identity store를 주입하지 않는다.

새 키는 아래 17개를 계획한다. `common.save`, `common.cancel`, `hub.common.retry`는 기존 키를 재사용한다. 저장 진행은 기존 버튼의 progress·disabled 상태로 표시한다.

| 신규 키 | 한국어 | 영어 |
|---|---|---|
| `mainAgent.name.onboarding.title` | 에이전트를 뭐라고 부를까요? | What would you like to call your agent? |
| `mainAgent.name.field` | 에이전트 이름 | Agent name |
| `mainAgent.name.help` | 나중에 Hub 설정에서 바꿀 수 있어요. | You can change this later in Hub settings. |
| `mainAgent.name.onboarding.confirm` | 이 이름으로 시작 | Use this name |
| `settings.mainAgent.summary.name` | 대화와 알림에서 메인 에이전트를 이 이름으로 불러요. | The main agent goes by this name in conversations and notifications. |
| `mainAgent.name.change` | 이름 변경 | Change name |
| `mainAgent.name.reset` | Picky로 되돌리기 | Reset to Picky |
| `mainAgent.name.validation.empty` | 이름을 입력해 주세요. | Enter a name. |
| `mainAgent.name.validation.tooLong` | 이름은 24자 이내로 입력해 주세요. | Use 24 characters or fewer. |
| `mainAgent.name.validation.invalidCharacters` | 줄바꿈이나 숨겨진 제어문자 없이 입력해 주세요. | Remove line breaks and hidden control characters. |
| `mainAgent.name.validation.tooLarge` | 이 이름은 저장 길이 제한을 넘었어요. 더 짧게 입력해 주세요. | This name exceeds the storage limit. Use a shorter name. |
| `mainAgent.name.loadFailed` | 설정을 읽지 못해 이름을 바꿀 수 없어요. 설정 파일을 확인한 뒤 다시 시도해 주세요. | Could not read settings. Check the settings file and try again before changing the name. |
| `mainAgent.name.saveFailed` | 이름을 저장하지 못했어요. 다시 시도해 주세요. | Could not save the name. Try again. |
| `mainAgent.name.syncPending` | 이름을 저장했어요. 에이전트에 반영되면 다음 응답부터 사용해요. | Name saved. It will apply to new replies once the agent receives it. |
| `mainAgent.name.syncFailed` | 이름이 에이전트에 반영됐는지 확인하지 못했어요. | Could not confirm the name was applied to the agent. |
| `mainAgent.name.saved` | 이름을 저장했어요. | Name saved. |
| `hud.message.fromMainAgent` | 메인 에이전트가 전달 | From main agent |

공유 문구를 PWA의 별도 catalog로 복사하지 않는다. PWA 고유의 `remote.wide.empty.body` 1개만 메인 에이전트 이름이 없는 중립 문구로 바꾼다.


### 10.6 배포 안내와 렌더 하네스의 추가 영향

핵심 상태·화면·프로토콜에서 50개 파일을 먼저 산정한 뒤, 최종 이름 사용처 대조에서 CLI·내장 도움말 4개를 추가했다. 위 production 합계 54개는 이를 포함한다. 아래 정적 콘텐츠·렌더 산출물은 기능 코드와 별도로 관리한다.

- `docs/user-manual.md`는 `read_picky_user_guide`가 읽는 실제 제품 자료다. 이름 변경 경로를 추가하고, 1절 초기 설정·13절 설정과 8/9절 완료 보고 대상·MCP 범위 설명의 라벨을 맞춘다. 코드 구현 전인 이번 설계 단계에서는 매뉴얼을 미리 바꾸지 않는다.
- 정적 Hub 가이드에서 `notify-done`, `mcp-servers`, `quick-start`, `teach-rules`, `arm-pickle`의 이름·라벨·주체를 확인한다. 이름은 정적 예시에서 기본값 `Picky`로 나올 수 있지만 `Main Picky` 같은 설정 라벨은 실제 변경된 역할명과 맞아야 한다.
- 가이드 수정은 `docs/guides/{ko,en}/<id>.md`가 원본이다. 다섯 가이드를 모두 손보는 경우 언어쌍 10개와 언어별 README 2개, 생성된 `Picky/Resources/hub-guides.json` 1개가 최대 기본 후보 13개다. 실제 변경 필요 여부는 라벨 대조로 줄인다. JSON을 직접 수정하지 않는다.
- 이미지 밖 캡션만 바꾸면 `catalog.py` 재생성으로 충분하다. 이미지 안에 바뀐 라벨이 있으면 해당 clip의 ko/en만 다시 렌더한다. PNG/GIF를 열어 확인하지 않았으므로 미디어 변경 개수와 용량은 아직 산정하지 않았다.
- 가이드의 렌더·사용자 승인·커밋은 [Hub 가이드 런북](../runbook/hub-guides.md)을 따른다. 이 gate는 가이드 미디어/카탈로그 작업에만 해당하며 이름 기능 코드 전체의 추가 승인 gate로 넓히지 않는다.
- `PickyHubRenderGalleryTests.swift`, `tools/hub-guides/Sources/Stage/StageHub.swift`, `tools/hub-guides/Sources/Guides/Levels/IntermediatePlugins.swift`는 조립 영향 확인 대상 3개다. 새 identity store를 테스트/렌더용 임시 settings로 주입하고, 기존 화면 fixture는 setup 완료를 명시하며 별도 새 온보딩 scene만 미완료로 둔다. 새 의존성의 기본값을 실제 사용자 settings를 여는 singleton으로 만들어 컴파일을 우회하지 않는다.
- `CompanionManager`, Quick Input manager의 기존 테스트 생성 경로에도 동일한 원칙을 적용한다. 기존 호출부 호환을 위한 기본값이 필요하면 전달받은 initialSettings 기반의 읽기 전용/in-memory identity를 사용한다. 실제 앱은 AppDelegate가 만든 저장 가능한 store를 명시적으로 주입한다. Hub dependencies는 companion manager의 동일 store를 제공해 불필요한 별도 instance를 만들지 않는다.

따라서 54개는 기능 production 코드·번역의 계획 수치이지 매뉴얼·생성 미디어·렌더 하네스까지 포함한 총 diff 파일 수가 아니다. 가이드와 하네스는 별도 작업 묶음으로 완료 여부를 보고한다. 바뀐 설정 라벨의 가이드가 남아 있으면 배포 준비가 끝났다고 하지 않는다.

## 11. 구현 순서와 통과 기준

| 단계 | 범위 | 완료 기준 |
|---|---|---|
| 1 | 이름 정책·설정 필드·IdentityStore | 신규/기존/손상 설정, 정상·잘못된 입력, FIFO 동시 저장, 실패 시 보존이 검증됨 |
| 2 | launcher 초기값·프로토콜·coordinator·프롬프트 | 실제 명령 → ACK → 다음 runtime 입력과 whoami가 최신 이름을 사용함. 기존 세션 유지 |
| 3 | 온보딩·Hub 편집기·Mac 표시 | 기본값 선택/개명/취소/저장 실패/재진입을 확인. 모든 동적 화면이 같은 durable 이름을 표시 |
| 4 | STT hints | 이름만 바꿀 때 녹음·TTS를 중단하지 않고 다음 지원 제공업체 요청의 힌트에 새 이름이 들어감 |
| 5 | hub.config·gateway·PWA·푸시 | 열린 폰에서 이름이 갱신되고 이후 푸시도 일치. 방 상태와 입력 draft 유지 |
| 6 | 사용자 지침 전환·문구 정리 | 수정한 AGENTS.md 보존, 기본 시드 exact migration, ko/en·브랜드 구분·링크 확인 |

이름 필드나 온보딩 UI만 구현한 상태를 기능 완료로 보고하지 않는다. 반대로 avatar·목소리·새 온보딩 프레임워크·프로필 DB·앱 밖 Pi까지 늘리지 않는다.

## 12. 검증 계획

같은 정책을 모든 계층에서 반복하지 않는다. 아래 실제 계약에 맞춰 기존 테스트를 확장한다.

| 계약 | 가장 작은 유효 검증 경계 |
|---|---|
| 이름 NFC·trim·한글/emoji·공백·제어문자·바이트 상한 | Swift/TS 공통 입력 fixture. 정상 이름과 프롬프트처럼 생긴 이름도 포함 |
| 신규 설치·기존 설정·중간 종료 | 임시 settings 파일을 사용하는 Swift identity/settings 테스트 |
| 저장 실패·다른 설정과 동시 저장·빠른 A/B 저장 | production persistence + identity store, fake transport. 최종 파일과 화면 projection 확인 |
| 초깃값·daemon 재실행 | launcher env를 두 번 만들며 그 사이 설정 변경. child env에는 이름이 없어야 함 |
| 다음 실행 반영·현재 실행 보존 | 실제 server command/coordinator/bootstrap 경로와 fake runtime input. 기존 handle을 불필요하게 초기화하지 않고 이름·기록·작업 유지 |
| 재연결·늦은 ACK·timeout | 실제 identity sync state에 client event/ACK를 전달하여 최신 durable 값과 sync 상태 확인 |
| reset·resume·압축 | 다음 실행의 시스템 프롬프트에 이름이 다시 제공되고 대화 reset만으로 설정이 사라지지 않음 |
| 이름 전용 입력이 세션을 바꾸지 않음 | Quick Input recipient와 main question 답안/draft 보존, 기존 라우팅 테스트 재사용 |
| STT hint와 취소 방지 | provider 요청 payload 및 manager 상태. 실제 마이크·유료 API 없이 검증하고 인식률 개선으로 보고하지 않음 |
| 원격 end-to-end | `hub.config` 수신 → 방 목록 이벤트 → PWA store/rendered title, 새 푸시 payload. 순수 room helper만 검사하지 않음 |
| 호환 | 새/구 config fixture를 Swift Codable과 Zod에서 parse. 앱-daemon 명령도 공유 fixture로 확인 |
| 사용자 AGENTS.md | 기존 파일을 1바이트라도 편집했으면 보존, 정확한 이전 시드만 migration |
| UI | production component의 기본·긴 이름·오류·saving·ko/en 렌더와 IME/VoiceOver 확인. 앱 재시작은 별도 허가 없이는 하지 않음 |

문구 변경에는 `./scripts/check-localizations.sh`를 실행한다. 프로토콜과 application 코드에는 관련 Swift/TypeScript 계약·행동 테스트를 선택하고, 타입 검사만으로 동작을 증명했다고 하지 않는다. 실제 Xcode 실행은 저장소의 toolchain/DerivedData 규칙을 따른다. 이번 문서 작성에서는 제품 빌드·테스트를 실행하지 않는다.

## 13. 참고 문서

- [UX writing](../design/UX_WRITING.md), [i18n](i18n.md)
- [디자인 원칙](../design/PRINCIPLES.md), [컴포넌트 규칙](../design/COMPONENTS.md)
- [Swift concurrency](swift-concurrency.md)
- [원격 구현](remote-pwa-implementation.md), [Hub wire fixture](../contracts/remote/hub/README.md)
- [Task 라우팅](picky-task-routing-plan.md)

## 14. 구현 기록

이 절은 실제 구현 중 확인한 추가 범위와 검증 결과를 기록한다. 완료 표시는 검증 결과가 나온 뒤 갱신한다.

- Swift 정책과 TypeScript 정책은 같은 Unicode White_Space 집합을 사용한다. Foundation 공백 집합과 JavaScript `trim()`의 차이를 피하고 공통 fixture로 대조한다.
- CLI의 `whoami` 표시명은 기존 `agentd/src/cli/__tests__/cli-e2e.test.ts`에서 실제 CLI 경로로 검증한다. 역할 기반 rollover 문구는 `agentd/src/domain/main-agent-policy.test.ts`에서 확인한다.
- PWA의 `AppStore`에 이름 갱신 이벤트 후 방 ID·미전송 draft·실행 중 대화가 보존되는 회귀 테스트(`agentd/web/src/app/store.test.ts`)를 추가한다. 화면은 기존 room title projection을 그대로 사용한다.
- 문서와 가이드·렌더 하네스 변경은 10.6절의 별도 범위로 추적한다. 가이드 미디어와 카탈로그는 사용자 검수 전 커밋하지 않는다.


### 14.1 스트레스 인터뷰와 보완

`verifier`, `reviewer`, `challenger`가 독립적으로 구현을 검토했다. 세 검토 모두 첫 Swift 컴파일 실패와 그 때문에 실행되지 않은 Mac 테스트를 공통 차단 사유로 지적했다. 아래는 초기 판정을 숨기지 않고 실제 후속 조치를 정리한 것이다. 검증의 최종 판정은 다음 절의 실행 결과로 결정한다.

| 지적 | 출처·교차 판정 | 조치 |
|---|---|---|
| `Text` 값을 `Text(...)`로 다시 감싼 컴파일 오류와 Mac 증거 없음 | 세 검토 공통 | 저장된 `Text`를 직접 렌더. 후속 테스트 컴파일의 `Speech` import와 중첩 test harness의 `@MainActor` 누락도 수정. 성공 전까지 Mac 테스트는 미통과로 기록 |
| 검증 뒤 supervisor 테스트가 수정됨 | Reviewer F2 | 고정 `settle()` 두 개를 최종 저장 메시지·sessionFilePath 조건 대기로 바꾼 변경. 해당 테스트를 다시 실행해 통과 |
| 원격·PWA 통과 로그가 증거 폴더에 없음 | Verifier | 이미 완료된 도구 실행 기록에서 원문을 추출. 변경되지 않은 코드의 검증을 파일 복사 때문에 반복하지 않음 |
| 잘못된 이름이 다른 설정 저장 때 기본값으로 쓰임 | Reviewer F3, 해석 일부 불일치 | 읽기에는 파일을 보존하고, 명시적 설정 저장에는 정상 모델 전체를 쓰는 기존 계약을 유지. 그 한계를 3.2절·매뉴얼에 명시하고 파일 바이트 보존과 이후 저장을 함께 검사 |
| 이름 validation이 도달 불가능하다는 주장 | Reviewer F3 | 채택하지 않음. decoder fallback과 새 mutation은 다른 경로다. 실제 persistence에 잘못된 이름을 넣는 기존 회귀가 validation 거절·파일 보존을 확인하므로 검증을 제거하지 않음 |
| CLI·플러그인 설명의 `main Picky` 잔존 | Reviewer F4 | 역할명으로 수정 |
| 저장 버튼을 새 번역 키로 줄이자는 제안 | Reviewer F5 | 10.5절의 `common.save` 재사용을 유지. 매뉴얼을 실제 `Save changes` 라벨과 일치시킴 |
| 복합 grapheme의 24자 경계가 미검증 | Challenger Q2, 결함은 미확인 가설 | 가족 ZWJ 8개+한글 16/17개로 24/25자, 248/251바이트 사례를 공통 fixture에 추가. 가족 이모지 24개만 쓰면 바이트 한도를 넘으므로 길이 경계와 분리 |
| 전역 동기화 상태를 방금 저장한 결과처럼 표현 | Challenger Q3 | 전역 실패·재시도는 유지. pending은 연결 여부를 단정하지 않고, 실패는 실제 미적용 대신 반영 확인 실패로 표현 |

통합 검토에서도 두 순서 문제를 고쳤다. 재연결 시 이전 send의 settlement까지 기다려 전송 중첩을 막는다. 새 send를 시작하면 예전 ACK를 무효화하여 A→B→A 변경에서 B가 적용되고 ACK만 유실돼도 A를 다시 확인한다. 둘 다 실제 설정 파일과 외부 ACK 경계 fake를 사용하는 회귀 테스트로 다룬다.

문구 보완은 새 상태를 만들지 않는다.

| 키 | 이전 | 현재 |
|---|---|---|
| `mainAgent.name.syncPending` ko | 이름을 저장했어요. 연결되면 다음 응답부터 사용해요. | 이름을 저장했어요. 에이전트에 반영되면 다음 응답부터 사용해요. |
| `mainAgent.name.syncPending` en | Name saved. It will apply to new replies after reconnection. | Name saved. It will apply to new replies once the agent receives it. |
| `mainAgent.name.syncFailed` ko | 이름은 저장됐지만 에이전트에 적용하지 못했어요. | 이름이 에이전트에 반영됐는지 확인하지 못했어요. |
| `mainAgent.name.syncFailed` en | Name saved, but it could not be applied to the agent. | Could not confirm the name was applied to the agent. |


### 14.2 실행 결과와 남은 검수

| 범위 | 실제 결과 |
|---|---|
| Swift 대상 560개 | 최초 실행 557개 통과, 갤러리 명령 guard와 새 오디오 fixture 3개 실패. 테스트 fixture를 보완한 뒤 그 3개만 재실행해 모두 통과. 바뀌지 않은 production 코드의 나머지 결과는 재사용 |
| agentd 대상 783개 | 이름 정책·프로토콜·실제 WS/CLI·다음 실행 프롬프트·진행 중 대화 보존 통과. fixture 추가와 CLI 문구 수정 후 관련 42개 재실행 통과 |
| gateway 65개, PWA 1개 | 실제 Hub 소켓에서 방 제목·다음 push payload 갱신, PWA 방·메시지·질문 draft·구독 보존 통과 |
| 타입·정적 검사 | agentd/PWA/SW typecheck, oxlint, localization, architecture guard, test-environment isolation, lint suppression 검사 통과. architecture의 기존 경고 4개는 그대로 |
| 화면 | 기존 Hub 42개와 이름 전용 26개 렌더. 이름 전용 한·영·라이트/다크·좁은 대시보드의 주요 화면을 직접 확인 |
| 가이드 | Markdown 계약 22개와 catalog 검사 통과. 역할명이 바뀐 4종의 양언어 미디어는 사용자 검수 전 별도 변경으로 남김 |

제품 변경은 기존 53개와 신규 4개, 총 57개 파일이다. 설계 인벤토리 밖의 추가 연결은 `PickyHubComponents.swift`의 literal 문자열 경로, `PickyHubNavigator.swift`와 `PickyHubSettingsPage.swift`의 같은 이름 편집기 앵커, `CompanionPanelSettingsView.swift`의 identity 주입이다. 별도 이름 저장소, 계정, 원격 편집 기능은 추가하지 않았다.

정적 화면 검수를 실제 데스크톱 E2E로 보지는 않는다. 다음 실앱 사용 때 한국어 IME 조합 중 Enter/Escape와 VoiceOver를 수동 확인해야 한다. 실행 중인 Picky를 재시작하거나 signing을 바꾸지 않았다. Apple Speech·ElevenLabs의 이름 힌트 지원, 실제 음성 인식 정확도, 플랫폼 Web Push 전달은 검증 범위 밖이다.

가이드 변경은 `runbook/hub-guides.md` 5.4절에 따라 사용자 검수를 받은 뒤 제품 변경과 분리해 `e8ba862c2`로 커밋했다. 대상은 `notify-done`(초급), `arm-pickle`·`quick-start`(중급), `mcp-servers`(고급)의 한·영 미디어와 캡션이다.

### 14.3 디자인 폴리싱

구현 후 사용자 검토에서 이름 입력창의 미감이 떨어진다는 지적을 받았다. 이후 디자인 가이드와 Hub 규칙(`docs/hub-component-rules.md`)에 맞춰 이번 변경 화면 전체를 다시 감사했다. 원인은 새 화면이 Hub 공용 컨트롤 규격을 쓰지 않은 데 있었다.

| 문제 | 근거 | 조치 |
|---|---|---|
| 이름 입력창이 기본 macOS 테두리, 높이 약 22pt라 옆의 32pt 버튼과 어긋남 | Hub 컨트롤은 높이 32pt 이상, radius 8pt, 좌우 12pt | 공용 `pickyHubInputChrome`을 만들고, 잘못된 입력은 테두리를 danger 톤으로 바꾼다. 입력값은 regular 본문 굵기 |
| 같은 원인의 Hub 입력 | MCP 서버 이름·Cloudflare 주소가 `.roundedBorder`, 설정 페이지의 경로·음성·API 키 입력이 예전 HUD 필드 | Hub에서는 같은 프레임(`pickySettingsFieldChrome`)을 쓰고 독립 Companion 패널은 기존 모양을 유지한다. 플러그인 검색창은 공용 프레임으로 정리하되 기존 medium 굵기를 유지한다 |
| 대화 헤더에 `이름 변경` 알약이 추가되며 세션 버튼 두 개가 두 줄로 줄바꿈 | 세션 동작과 설정 이동이 같은 줄에서 경쟁 | 이름 변경은 이름이 들어간 부제 옆 텍스트 링크로 옮긴다. 세션 버튼은 한 줄 고유 폭을 유지하고, 링크는 공간이 없을 때만 부제 아래로 내려간다. 부제와 버튼 사이 간격이 겹친 spacing 때문에 최소 48pt가 되던 것을 16pt로 바로잡고, 영어 부제를 간결하게 다듬었다 |
| 설정 편집기가 저장할 것이 없어도 비활성 저장 버튼을 상시 표시 | 인지부하 최소화, 다른 설정의 수정 시 저장 표시 | 수정 중일 때만 저장·취소를 보인다. 가로 배치에서는 버튼 폭을 미리 확보해 첫 입력 때 입력창이 줄어들지 않는다. 쉬고 있을 때 같은 자리에 `Picky로 되돌리기`를 둔다 |
| 상태 문구가 입력창과 16pt 간격 | 관련 요소 8pt | 8pt |
| 설정 카드만 제목 구조가 다름 | 같은 페이지의 메인 에이전트 그룹은 제목과 요약 한 줄 | 기존 `settingsGroup`을 재사용하고 `settings.mainAgent.summary.name`을 추가 |
| 온보딩의 `Picky로 시작`이 주 버튼과 같은 결과 | 입력란이 `Picky`로 시작 | 주 버튼 하나로 정리하고 `mainAgent.name.onboarding.default`를 제거 |

비활성 컨트롤 투명도는 `PickyHubTheme.Control.disabledOpacity` 하나로 모았다. 정적 렌더로 확인한 범위는 한·영, 라이트·다크, 기본·좁은 폭에서의 다음 상태다.

- 편집기: 기본, 수정 중, 사용자 이름, 24자, 빈 이름, 25자, 좁은 폭, 온보딩
- 대화 헤더: 기본 이름, 24자 이름
- 설정 전체 페이지
- 원격 페이지 전체 높이
- 키·단어 힌트 입력: Hub와 독립 패널

마우스 hover, 키보드 포커스 링, IME, VoiceOver는 정적 렌더의 범위 밖이다. MCP 서버 추가 대화상자는 렌더 장면이 없어 같은 공용 프레임을 쓰는 다른 입력으로 대신 확인했다.

검증 결과는 다음과 같다. 이름 편집기, Hub 계약 스위트(페이지 마운트·설정 런타임·설정 그룹·레이아웃·모달), 가이드 카탈로그, Hub 갤러리 스위트 66개를 실행했다. 처음에는 `recommendationNoticeRendersAcrossInstalledStates`의 OCR 판정이 실패해 추천 알림과 무관하다고 기록했지만, 이는 틀렸다. 플러그인 검색창의 입력 굵기를 regular로 바꾼 것이 원인이었다. medium으로 되돌리자 통과했으므로 검색창은 기존 굵기를 유지한다. 번역 누락, UI 토큰, 아키텍처, 테스트 데스크톱 격리 가드는 통과했다. 줄어든 `CompanionPanelSettingsView.swift`의 크기 상한 고정값은 1790으로 낮췄다.
