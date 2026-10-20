# Picky 멀티 플랫폼 준비 계획

_상태: 0·1단계 완료, 2~5단계는 계획 · 작성일: 2026-10-18 · 갱신: 2026-10-20_

나중에 Electron이나 Tauri로 Windows·Linux 클라이언트를 붙일 수 있도록, Picky.app이 쥐고 있는 제어와 제품 상태를 플랫폼 중립 코어로 옮기는 단계별 리팩터링 계획이다. 기준은 안정성이다. 단계마다 따로 끝내고, 각 단계가 끝난 시점에도 Mac 앱은 지금처럼 동작해야 한다.

이 문서는 계획이다. 단계마다 사용자가 진행을 정한 뒤 시작한다. 계획에 적혀 있다는 이유만으로 다음 단계를 구현하지 않는다. 진행 상황은 5절과 로컬 그림 `.diagrams/multi-platform-client-roadmap.excalidraw`(git 제외)에 함께 적는다.

## 1. 지금 무엇이 macOS에 묶여 있나

2026-10-18 `main` 기준 측정이다.

- **화면:** Swift 614개 파일, 약 15.9만 줄. 그중 HUD와 Hub가 약 7.9만 줄이다. 폰 PWA(`agentd/web/`, Preact)는 테스트를 빼고 약 1.2만 줄이며 TypeScript 세션 리듀서를 그대로 쓴다.
- **제어:** 데몬 실행·명령 라우팅·세션 소유권 판정이 Swift 8개 파일, 4,573줄에 있다(`PickyAgentDaemonLauncher` 1,407, `PickyAgentClientRouter` 1,285, `PickyCliSessionCoordinator` 576, `PickyAgentDaemonPool` 451 등). 같은 소유권 규칙을 폰 게이트웨이가 `agentd/src/gateway/daemon-pool.ts`(267줄)에서 한 번 더 구현한다.
- **제품 상태:** `settings.json` 최상위 키 87개, UserDefaults를 쓰는 Swift 파일 19개(선택, 보관 목록, 수동 순서, 작성 중 초안 등), 메모리에만 있는 읽음 상태가 모두 Mac 앱에 있다.
- **되묻기:** 데몬이 앱에 상태나 작업을 요청하는 경로가 있다. `registerAppCapabilities` capability 7개(그중 6개가 되묻기 브리지, 1개는 프로젝션 구독), 앱이 답하는 `complete*` 명령 7개, Pickle 브리지 operation 11개다. CLI가 독 그룹을 바꾸면 데몬이 Mac 앱에 물어서 처리하는 식이다.
- **프로토콜:** zod 스키마에 명령 117종과 이벤트 73종이 있고 Swift는 손으로 따라 쓴다. 메시지 집합이 어긋나면 `checkProtocolMessageSetParity`가 잡는다.

agentd 자체는 대부분 플랫폼 중립이다. Mac 전용 코드는 앱 지원 폴더 기본 경로 세 벌(0단계에서 하나로 모음), Cron 확장용 launchd 확인, `darwin-arm64` 전용 Node 런타임 패키징 정도였다.

## 2. 목표 구조: 헥사고날(포트와 어댑터)

가운데 코어는 TypeScript이고, OS와 Pi를 직접 모른다. 코어가 포트(인터페이스)를 정하고, 바깥 어댑터가 포트를 구현한다. 의존은 바깥에서 안쪽으로만 향한다. 프로세스가 다르면 포트는 WebSocket 프로토콜로 오간다.

```mermaid
flowchart LR
  subgraph driving[구동하는 쪽]
    mac[macOS 앱 화면<br/>SwiftUI 유지]
    desk[Windows·Linux 앱 화면<br/>웹 UI]
    pwa[폰 PWA<br/>원격 엣지 경유]
    cli[picky CLI<br/>Pi 핸드오프]
  end
  subgraph core[Picky Core · Host 프로세스 · TypeScript]
    uc[유스케이스와 도메인 정책]
  end
  subgraph driven[구동되는 쪽]
    agentd[agentd + Pi SDK<br/>primary · Pickle별 child]
    store[JSON 저장소<br/>OS별 앱 데이터 폴더]
    secret[OS 비밀값 보관소]
    voice[클라우드 STT/TTS]
    os[데스크톱 기능 어댑터<br/>오버레이·알림·재생·터미널]
  end
  mac & desk & pwa & cli -->|세션 제어 · 요청 입력 포트| uc
  uc -->|Agent 실행 포트| agentd
  uc -->|저장소 포트| store
  uc -->|비밀값 포트| secret
  uc -->|음성 포트| voice
  uc -->|데스크톱 기능 포트| os
```

- **코어가 맡을 것:** 세션 모으기와 소유권 판정, 명령 라우팅, Pickle 수명주기(child 데몬 생성·해제), 설정·독 그룹·읽음 상태, 완료 알림 라우팅, capability 라우팅, 음성 provider 선택. 순수 TS 정책은 가짜 어댑터로 OS와 Pi 없이 테스트한다.
- **Mac 앱의 두 역할:** 화면으로는 코어를 부르는 쪽이고, 오버레이·알림·TTS 재생으로는 코어가 부르는 쪽이다. 데스크톱 기능 포트의 실제 형태는 앱이 선언하는 capability와 `DESKTOP_ONLY_EVENT_TYPES` 같은 이벤트다.
- **컨텍스트는 지금처럼:** 데스크톱 앱이 단축키와 화면 캡처를 직접 하고, 중립 컨텍스트 패킷으로 넘긴다. 의도 해석은 계속 Pi가 한다(`ARCHITECTURE.md` 1절).
- **로컬 우선 유지:** 코어도 사용자 컴퓨터에서 돈다. 실행을 원격으로 옮기지 않는다.

## 3. 단계

| 단계 | 하는 일 | 끝났다고 보는 기준 |
|---|---|---|
| 0. 결합이 늘지 않게 막기 | 가드로 현재 결합을 고정하고, agentd의 Mac 전용 경로를 한 모듈로 모은다. 4절 | 가드가 pre-push에서 돌고, agentd가 Linux에서 타입체크·테스트를 통과하거나 실패 목록이 기록된다 |
| 1. 제품 상태를 TS로 | 설정 키마다 주인을 정한다. 읽음 상태와 코어 설정을 agentd가 저장한다. API 키는 비밀값 포트(Keychain) 뒤로 보낸다. 새 프로토콜 메시지부터 zod에서 Swift 모델을 생성한다. 세부 순서와 진행은 5절 | CLI와 폰이 Mac 앱에 묻지 않고 코어 설정과 읽음 상태를 읽고 쓴다. `settingsControl`은 Mac 화면 설정 3개만 맡는다. `settings.json`에 API 키가 남지 않는다 |
| 2. 코어(Host) 세우기 | 게이트웨이의 데몬 모으기·라우팅 코드를 코어로 올린다. child 생성·해제, 소유권 판정, 완료 알림 라우팅을 코어 정책으로 옮긴다. primary가 child 세션까지 나열하는 겹침을 없앤다. 독 그룹·순서와 `host`로 분류한 설정도 이때 코어로 옮긴다(5.2) | 소유권 규칙이 한 벌만 남는다. Swift 풀·라우터·원장이 빠지고 Mac 앱은 세션 제어 포트에만 붙는다. `manageGroups` operation이 기준선에서 빠진다 |
| 3. OS 쪽 포트 정의 | `desktop` 프로필을 기능별 capability(오버레이·알림·PTT)로 나눈다. 클라우드 STT/TTS를 음성 포트 어댑터로 옮긴다(Apple 온디바이스 인식은 Mac 어댑터). git 리뷰 계산을 agentd 한 곳으로 모은다. 음성·PTT 상태 머신은 시나리오 fixture로 동작을 고정한다 | 새 OS 앱이 채워야 할 포트 목록이 테스트로 정해진다 |
| 4. 공유 웹 UI 기반 | `agentd/web`을 독립 패키지로 떼고 전송 계층에 로컬 코어 연결을 추가한다. 디자인 토큰 원본을 Swift에서 중립 JSON으로 옮긴다. 상태 표시 같은 화면 규칙은 TS 원본과 공용 fixture로 둔다 | 셸 없이 브라우저 데스크톱 모드로 Linux·Windows에서 Picky를 쓸 수 있다 |
| 5. 멀티 플랫폼 셸 | Electron과 Tauri를 포트 위에서 1~2주 스파이크로 비교해 고른다. OS별 Node 런타임·서명·자동 업데이트를 만든다. OS 어댑터는 트레이·알림, PTT·마이크, 화면 캡처, 오버레이 순서로 붙인다 | Windows·Linux 사용자에게 배포한다. macOS는 Swift 앱을 유지한다 |

3단계와 4단계는 함께 진행해도 된다. 4단계의 패키지 분리와 디자인 토큰 작업은 코어 완성을 기다리지 않는다.

모든 단계에 공통으로 적용하는 규칙:

- 옮기기 전에 그 동작을 지키는 테스트를 먼저 확인한다. 없으면 필요한 경우만 추가한다(`docs/refactoring-principles.md`).
- 한 커밋에는 동작을 바꾸지 않는 이동 하나만 담는다. 동작 변경은 따로 한다.
- HUD 이벤트 경로가 바뀌면 바꾸기 전후 지연을 `docs/perf-profiling.md` 방식으로 잰다.
- 실행 중인 Picky 앱은 다시 시작하지 않는다. 런타임 확인은 별도 포트의 mock 데몬으로 한다(`AGENTS.md`).

## 4. 0단계: 결합이 더 늘지 않게 막기 (완료)

### 4.1 agentd의 앱 지원 폴더 기본값

`PICKY_APP_SUPPORT_DIR`가 없을 때 쓰는 폴더를 `agentd/src/platform/app-support-dir.ts` 한 곳에서 정한다. 전에는 `artifact-store.ts`, `gateway/config.ts`, `cli/connection-loader.ts`가 `~/Library/Application Support/Picky`를 각자 하드코딩했다. 환경 변수를 어떻게 읽을지는 호출부마다 그대로 두고, 기본값만 이 모듈에 묻는다.

| OS | 기본 폴더 | 비고 |
|---|---|---|
| macOS | `~/Library/Application Support/Picky` | 설치된 빌드의 데이터가 이미 여기 있다. 바꾸면 안 된다 |
| Windows | `%LOCALAPPDATA%\Picky` | 데몬 포트·토큰과 이 컴퓨터의 경로가 들어 있어 Roaming이 아닌 Local을 쓴다. 잠정 |
| Linux 등 | `$XDG_DATA_HOME/Picky`, 없으면 `~/.local/share/Picky` | XDG 규약. 상대 경로 값은 무시한다. 잠정 |

Windows·Linux 값은 5단계에서 셸을 고를 때 다시 정한다. 그 셸도 Picky.app처럼 `PICKY_APP_SUPPORT_DIR`를 데몬에 넘기므로, 기본값은 CLI가 연결 파일을 찾을 때 주로 쓰인다.

### 4.2 결합 ratchet 가드

`scripts/architecture-rules/platform-coupling.js`가 오늘의 결합을 기준선으로 고정한다. `node scripts/check-architecture-rules.js`(pre-push 첫 단계)가 이 모듈을 함께 실행한다. 새로 생기면 실패하고, 기준선 항목이 사라지면 기준선에서도 지우라고 실패한다. 그래서 결합은 줄 수만 있다.

| 규칙 | 고정하는 것 | 허용되는 곳 |
|---|---|---|
| agentd macOS 가정 | `"Application Support"`, `"LaunchAgents"`, `launchctl`·`osascript`·`open` 같은 Mac 전용 명령, `/opt/homebrew`, `process.platform === "darwin"` 분기 | `agentd/src/platform/`, Cron launchd 어댑터, fd 탐색 경로 목록 |
| 앱 되묻기 | capability 7개, `complete*` 명령 7개, `pickleBridgeRequested.operation` 11개 | `APP_ASK_BACK_EXCEPTIONS`에 이유와 없앨 단계를 적은 항목 |
| Swift 영속 상태 | `PickySettings` 최상위 CodingKey 87개(키마다 주인을 적은 `SETTINGS_KEY_OWNERS`, 5.1), UserDefaults를 쓰는 Swift 파일 19개 | `SWIFT_STATE_EXCEPTIONS`에 `mac-app` 또는 `core-pending`으로 분류한 항목 |

가드가 실패하면 이렇게 판단한다.

1. CLI, 폰, 앞으로 생길 Windows·Linux 클라이언트도 알아야 하는 상태라면 agentd에 둔다.
2. 그런 상태지만 agentd 쪽 저장소가 아직 없다면(1단계 전 설정 등) `core-pending`으로 예외에 올리고 옮길 단계를 적는다. 빚을 숨기지 않고 목록으로 남기는 방식이다.
3. 이 Mac의 창·패널 위치처럼 이 앱에만 필요한 상태라면 `mac-app`으로 올린다.
4. 기준선 항목을 없앴다면 기준선에서도 지운다.

`node scripts/check-architecture-rules.js --print-platform-coupling`은 가드가 지금 감지하는 집합을 출력한다. 기준선을 고칠 때 이 출력과 비교한다.

가드가 못 잡는 것:

- `notifications` 같은 설정 값 안쪽 필드가 늘어나는 경우. 최상위 키만 고정한다.
- 기준선에 있는 Swift 파일 안에 UserDefaults 키가 하나 더 생기는 경우. 파일 단위로만 본다.
- 앱이 답하는 명령 이름을 `complete*`가 아닌 이름으로 새로 만드는 경우. 이름 관례에 기대고 있다.

이 경우들은 리뷰에서 본다.

### 4.3 Linux에서 agentd 확인

`scripts/check-agentd-linux.sh`는 Docker 컨테이너(`node:<engines.node>-bookworm`, 비 root 사용자)에 소스 복사본을 넣고 타입체크와 `test:ci`를 실행한다. 호스트의 `node_modules`는 건드리지 않는다. 인자를 주면 그 vitest 대상만 돌린다(`scripts/check-agentd-linux.sh src/platform`). 로그는 `build/linux-check/`에 남는다.

pre-push에는 넣지 않았다. 모든 push에 Docker를 요구하게 되기 때문이다. agentd에서 경로, 프로세스 실행, 파일 시스템을 다루는 코드를 바꿨을 때 직접 실행한다.

기준선(2026-10-18, Node 24.18.1, Linux aarch64): 타입체크와 `test:ci`가 모두 통과했다. 병렬 단계는 파일 191개, 테스트 2,192개였고 직렬 단계(서버·supervisor)는 테스트 473개였다. 건너뛴 테스트 6개는 macOS에서도 기본으로 건너뛰는 옵트인 테스트다. 설치된 확장 경로나 실시간 TTS·실제 Pi 연동용 환경 변수가 있어야 돈다. 컨테이너 의존성 설치부터 끝까지 약 2분 30초가 걸렸다. Linux x86_64와 Windows에서는 아직 돌려 보지 않았다.

### 4.4 이미 있던 경계

헥사고날 구조의 일부는 0단계 전부터 가드로 지켜지고 있었다.

- `checkAgentdDomainImports`: `agentd/src/domain/`은 `fs`, `child_process`, `http`, `ws`를 import하지 못한다.
- `checkPiSdkImportBoundary`: Pi SDK는 `agentd/src/runtime/`과 `bootstrap.ts`에서만 import한다.
- `agentd/src/domain/client-profile.ts`: `core` 프로필 클라이언트에는 오버레이·내레이션·터미널 이벤트를 보내지 않는다.

2단계에서 코어 패키지를 만들면 같은 방식으로 "코어는 어댑터를 import하지 않는다" 가드를 추가한다.

### 4.5 1단계로 옮긴 것

처음 계획에는 "새 프로토콜 메시지부터 zod에서 Swift 코드를 생성"이 0단계에 있었다. 1단계로 옮겼다. 지금은 생성기를 써 볼 새 메시지가 없어서, 만들면 실제 메시지로 검증하지 못한 코드가 Swift 디코딩 경로에 들어간다. 1단계는 설정·독 그룹 동기화 메시지를 새로 만들어야 하므로, 생성기를 그 메시지와 테스트로 함께 검증한다. 기존 `gen:contracts`(`agentd/src/codegen/session-field-contracts.ts`)처럼 순수 렌더러, 쓰기 스크립트, 커밋된 생성물과의 차이를 잡는 vitest 구성을 따른다. 그때까지 메시지 집합이 어긋나는 문제는 기존 parity 가드가 막는다.

## 5. 1단계: 제품 상태를 TS 코어로 (완료)

조사해 보니 처음 계획의 1단계에는 2단계 없이는 안전하게 옮길 수 없는 것이 섞여 있었다. 그래서 하위 단계를 다시 나눴다. 하나가 끝날 때마다 검증하고 커밋한 뒤 다음으로 넘어간다.

| 하위 단계 | 내용 | 상태 |
|---|---|---|
| 1a | `settings.json` 키마다 주인을 정하고 가드로 강제한다 | 완료 |
| 1b | 읽음 상태를 세션을 가진 데몬이 저장한다 | 완료 |
| 1c | 코어 설정을 agentd가 저장한다. 새 메시지에 zod → Swift 생성을 처음 적용한다 | 완료 |
| 1d | `settings.json`에 남은 API 키 6개를 Keychain으로 옮긴다 | 완료 |

### 5.1 설정 소유권 분류 (1a, 완료)

`settings.json` 최상위 키 87개마다 주인을 정했다(1d에서 API 키 6개가 빠져 지금은 81개다). 표는 `scripts/architecture-rules/platform-coupling.js`의 `SETTINGS_KEY_OWNERS`에 있고, 가드가 다음을 강제한다.

- 모든 키에 알려진 주인이 있어야 한다.
- 표는 기준선(`SETTINGS_KEY_BASELINE_SIZE`, 지금 81개)보다 커질 수 없다. 새 키는 이유를 적어 `SWIFT_STATE_EXCEPTIONS`에 올린다. 키를 없애면 이 숫자도 낮춘다.
- `unused`로 분류한 키를 설정 모델(`PickySettings.swift`)과 저장소(`PickySettingsStore.swift`) 밖에서 읽기 시작하면 실패한다. 분류가 사실과 어긋나지 않게 하는 장치다.

| 주인 | 개수 | 옮기는 때 | 예 |
|---|---|---|---|
| `core` | 10 | 1c | 메인·Pickle 모델과 사고 수준, 빠른 모드, 기본 cwd, 내장 도구 끄기, Task 모델 프리셋, 메인 이름, 새 Pickle 알림 기본값 |
| `host` | 5 | 2단계 | 독 레이아웃과 그 펼침 이전 표시, 최근·고정 폴더, 원격 접속 |
| `launcher` | 4 | 2단계 | Pi 실행 파일 경로, Pi 에이전트 폴더, 메인 cwd, 보관 Pickle 자동 삭제. 데몬을 띄울 때 읽고 실행 중에는 바꾸지 않는다 |
| `voice` | 24 | 3단계 | 음성 인식·합성 provider와 그 모델·음성·주소·언어, 단어 힌트 |
| `secret` | 6 | 1d (완료) | Azure·OpenAI·ElevenLabs API 키. Keychain으로 옮기면서 표와 분류에서 지웠다 |
| `mac-app` | 33 | 옮기지 않음 | HUD 위치·크기·표시, 단축키, 화면 캡처 범위, 커서·말풍선, 글자 크기, 업데이트, 로그인 항목, 온보딩 |
| `unused` | 5 | 정리 때 삭제 | `worktreeParent`(저장 때 검증만 함), `preferredToolVisibility`, `readOnlyInvestigationPreference`, `daemonPath`, `logPath` |

`notifications`는 값 하나에 두 종류가 들어 있다. 새 Pickle 알림 기본값 두 개는 코어 설정이고, `notifyOnFailed`·`notifyOnWaitingForInput`은 macOS 알림을 띄울지 정하는 Mac 앱 설정이다. 1c에서 키를 나눈다.

CLI에 노출된 설정 10개(`PickySettingsCLIExposure.swift`) 중 7개가 `core`이고, `hud.dockVisible`·`hud.dockSizePreset`·`cursor.visible` 3개가 `mac-app`이다. 그래서 1c가 끝나도 `settingsControl` 브리지는 이 3개를 위해 남는다. 3단계에서 데스크톱 기능 포트의 capability로 정리한다.

### 5.2 2단계로 옮긴 것: 독 그룹·순서

처음 계획은 1단계에서 독 그룹·순서를 primary agentd로 옮기려 했다. 두 가지 이유로 2단계로 미뤘다.

1. 독 레이아웃에는 모든 활성 Pickle이 들어 있어야 하고, 새 Pickle은 아래에 붙고 없어진 Pickle은 빠진다(`PickySessionDockLayoutController.reconcile`). primary는 시작할 때만 공유 세션 저장소를 읽어서, 그 뒤 child 데몬이 만든 수동 Pickle을 모른다(`docs/remote-pwa-implementation.md` 2.5). primary로는 이 목록을 맞출 수 없다.
2. 그룹 보관(`archiveGroup`)은 멤버마다 실행을 멈추고 보관한 뒤 child 데몬을 해제한다. 이 수명주기는 2단계 전까지 Mac 앱이 가진다.

두 조건 모두 모든 데몬을 모아 보고 child 수명주기를 가지는 2단계 Host에서 풀린다. 그 전에 primary로 옮기면 앱과 데몬이 같은 레이아웃을 함께 쓰는 두 쓰기 주체가 생긴다. 독 레이아웃은 이미 `PickyDockLayoutStoring` 포트 뒤에 있어서, 2단계에서 Host 어댑터를 끼우면 된다.

### 5.3 남은 하위 단계 설계

**1b 읽음 상태 (완료).** 전에는 Mac 앱이 메모리에서 계산하고(`updateUnreadStateIfNeeded`), 폰은 앱의 overlay와 `session.markRead` hub 요청을 거쳤다. 세 커밋으로 옮겼다.

- 1b-i: 세션을 가진 데몬이 `unread` 필드를 정하고 저장한다(`agentd/src/domain/session-unread.ts`). 완료·실패·입력 대기로 바뀔 때만 켜고, 그 상태를 벗어나거나 `markSessionRead`를 받거나 보관하면 끈다. 턴이 끝나도 백그라운드 작업이 Pickle을 계속 실행 중으로 두면 켜지 않고, 그 작업이 끝날 때 켠다. 모든 커밋이 지나는 `aggregateSession`과 종료 계획기가 같은 규칙을 쓴다. 데몬 재시작 복구가 잠깐 둔 상태에서 벗어나 이미 끝난 턴의 결과로 돌아가는 것은 새 결과가 아니므로 저장된 표시를 그대로 둔다. 재시작 뒤에 생긴 질문이나 실패는 새 결과라서 켠다. 읽음은 활동이 아니어서 `updatedAt`을 바꾸지 않는다. 처음 구현에는 재시작 규칙과 읽음 규칙이 빠져 있었다. 그래서 1b 뒤 첫 재시작에서 독의 완료된 Pickle이 모두 읽지 않음이 됐고, 누르면 시각이 "조금 전"으로 바뀌었다. 종료 계획기가 미리 켠 표시를 집계가 지우지 않아, 백그라운드 작업이 남아 실행 중인 Pickle에도 점이 뜨는 경우도 있었다.
- 1b-ii: Mac 앱은 모든 투영 프레임(부트스트랩 포함)에서 데몬의 값을 보여 준다. 읽으면 점을 바로 숨기고 소유 데몬에 `markSessionRead`를 보낸다. 데몬의 해제가 올 때까지 옛 값이 실린 프레임이 와도 숨긴 채로 두고, 전송이 실패하면 다시 보여 준다(`PickySessionUnreadController`).
- 1b-iii: 게이트웨이는 방 목록의 읽지 않음을 세션 투영에서 읽고, 폰의 읽음을 소유 데몬의 `markSessionRead`로 보낸다. hub overlay의 `unreadSessionIds`와 `session.markRead` hub 요청을 없앴다.

앱을 다시 켜도 읽지 않음 표시가 남는 것은 의도한 변화다. 이제 CLI도 세션 JSON에서 같은 값을 본다.

**1c 코어 설정 (완료).** 지금은 앱이 정본이고, 데몬을 띄울 때 환경 변수로, 연결 뒤에는 `syncDaemonSettings`의 `set*` 명령으로 값을 밀어 넣는다. CLI가 Pickle을 만들 때는 데몬이 설정 브리지로 앱에 Pickle 모델·사고 수준과 알림 기본값을 되묻는다(`readNewPickleRuntimeDefaults`).

앱 설정 화면은 약 20개 파일에서 `PickySettings`를 직접 바인딩한다. 이 바인딩을 모두 새 저장소로 바꾸지 않고, 데몬을 정본으로 두고 앱의 `PickySettings`를 화면용 사본으로 남긴다. 데몬 스냅샷이 오면 사본을 갱신하고, 사용자가 바꾸면 앱이 데몬에 변경 명령을 보낸다. 쓰는 주체는 primary 데몬 하나다.

- 1c-i (완료, `868863fdb`): primary 데몬이 `<app support>/Core/settings.json`에 코어 설정을 저장한다(`agentd/src/features/core-settings/`). 키는 CLI 키 그대로이고, 앱만 첫 값을 넘기거나(`seedCoreSettings`) 바꾼다(`updateCoreSettings`). 바뀌면 모든 클라이언트에 `coreSettingsSnapshot`을 보낸다. 데몬이 가지는 키 목록은 zod 스키마에서 Swift `PickyCoreSettingKey`로 생성한다. 아직 아무도 쓰지 않아 동작은 그대로다.
- 1c-ii (완료, `93e2590ca`): 앱이 연결할 때 데몬에 값이 없으면 지금 값을 넘기고, 이후 스냅샷을 사본에 반영한다. 사용자가 바꾼 값은 데몬으로 보내고, 데몬은 저장소 값을 메인 에이전트에 적용한다. 앱의 해당 `set*` 밀어 넣기는 없앤다.
- 1c-iii (완료, `f1f5577eb`): CLI·메인 에이전트의 코어 키 get/set과 CLI Pickle 생성의 기본값을 데몬이 직접 처리한다. 접근 규칙, 오류 코드, 결과 모양은 앱의 `PickySettingsCLIExposure`에서 그대로 옮겼다(`agentd/src/features/core-settings/cli-exposure.ts`). 앱 목록에는 Mac 화면 설정 3개만 남는다. 앱이 처음 값을 넘기기 전에 들어온 요청은 처음에 앱에 넘겼는데, 앱은 코어 키를 더 이상 몰라서 실패했다. `5dce7cbce`에서 앱의 첫 값을 최대 3초 기다리게 했고, 1c-v부터는 데몬이 기본값으로 바로 답한다.
- 1c-iv (완료): 나머지 코어 키를 옮긴다. 인코딩과 정규화 규칙이 키마다 달라 세 커밋으로 나눴다.
  - 1c-iv-a (`41be6db00`): 저장소가 파일을 키 단위로 읽는다. 읽을 수 없는 값과 모르는 키만 버리고 나머지는 지킨다. 키가 하나라도 비면 스냅샷에 값을 싣지 않고, 앱이 넘긴 값으로 빈 키만 채운다(1c-v부터는 빈 키도 기본값으로 답한다). 전에는 스키마가 모든 키를 요구해서, 키를 추가한 릴리즈가 기존 파일 전체를 옆으로 치웠다. 메인 cwd와 보관 Pickle 자동 삭제는 `launcher`로 다시 분류했다. 메인 cwd는 데몬을 띄울 때 메인 에이전트 준비에 쓰이고 실행 중에는 바뀌지 않는다. 자동 삭제는 시작할 때 되돌릴 수 없는 삭제를 정하고, 저장소가 없는 child 데몬도 읽는다.
  - 1c-iv-b (`8f8362bdd`): 메인 이름(`mainAgent.displayName`)과 끈 내장 도구(`mainAgent.disabledBuiltinTools`)를 옮긴다. 두 키는 `picky settings`에 노출하지 않는다. CLI에 보이는 코어 키는 `cli-exposure.ts`에 항목이 있는 키뿐이다. 데몬은 이름을 앱과 같은 규칙으로 정규화해 저장하고, 도구 이름은 정렬해 중복 없이 저장한다. 모르는 도구 이름도 지우지 않는다. 시작할 때 저장된 도구 설정은 바뀐 값이 아니라 복원으로 적용한다. 도구를 끄면 새 메인 세션을 시작하는데, 저장된 세션은 이미 그 설정으로 만들어졌기 때문이다. 전에는 데몬이 모든 도구를 켠 채 시작하고 앱이 연결한 뒤에 이 값을 보냈다. 그래서 사용자 가이드 도구를 끈 사용자는 앱을 켤 때마다 메인 에이전트가 이전 Pi 세션 없이 새로 시작했다(화면의 대화 기록은 남는다). 앱의 이름 편집기는 적용 확인용으로 `setMainAgentDisplayName`을 계속 보낸다. 앱이 보내는 변경분은 이제 데몬 값을 앱이 읽은 결과와 비교한다. 그래서 다른 설정을 저장해도, 앱이 표현하지 못하는 값(새 버전이 저장한 사고 수준이나 도구 이름)은 덮어쓰지 않는다. 1c-v에서 비교 대신 쓰기가 실제로 바꾼 키만 보내게 바꿨고, 이 성질은 그대로다. 다만 이전 버전으로 돌아간 앱에서 도구를 직접 켜고 끄면, 그 버전이 모르는 도구 이름은 빠진다.
  - 1c-iv-c (`a959ba81c`): Task 모델 프리셋(`mainAgent.taskModelPresets`)과 Pickle 기본 폴더(`pickleAgent.defaultCwd`)를 옮긴다. 프리셋은 Task 엔진이 읽는 wire 모양(`provider`/`id`, 사고 수준)으로 저장하고, 자동인 단계는 빼고 저장한다. 앱은 `setMainTaskModelPresets`와 `setDefaultCwd`를 더 보내지 않고, 자동 단계가 무엇으로 풀리는지 묻는 `getMainTaskModelPresets`만 남긴다. 적용 대상(메인 에이전트, Task 모델, 기본 폴더)은 `apply-core-settings.ts`의 `CoreSettingsTargets` 하나로 묶어, 시작할 때와 바뀔 때 같은 함수가 적용한다. 기본 폴더가 바뀌면 `agentd-connection.json`도 다시 쓴다. 쓰기는 한 번에 하나씩 최신 값으로 하고, 종료가 파일을 지우기 시작한 뒤에는 다시 만들지 않는다. 데몬은 기본 폴더가 실제로 있는지 확인하지 않는다. 지금은 확인하는 Mac 앱만 이 값을 쓰기 때문이다. CLI나 다른 클라이언트에 쓰기를 열기 전에 데몬에도 확인을 넣어야 한다.
- 1c-v (`5d5883fc4`, `695233f77`): 데몬이 키마다 기본값을 가진다(`agentd/src/features/core-settings/defaults.ts`). 그래서 저장소는 언제나 모든 키의 값을 내준다. 클라이언트가 정한 값이 있으면 그 값이고, 없으면 기본값이다. 아무도 정하지 않은 키는 스냅샷의 `unsetKeys`로 알린다. 데몬은 시작할 때 이 값을 적용하므로, 보고하는 값으로 실제로 동작한다. 앱의 시드는 일회성 이관이 된다. 정해지지 않은 키만 앱 사본의 값으로 채우고, 데몬이 쓸 수 없는 값이면 기본값을 두고 로그만 남긴다. 데몬이 이관을 저장하지 못하면 앱은 다음 스냅샷 때 다시 넘긴다. 이미 정해진 키는 그대로라서, 이관 전에 CLI로 정한 값이 이긴다. 기본값은 앱의 `PickySettings.defaults`와 같아야 한다. `contracts/core-settings/defaults.json`을 데몬 기본값에서 생성하고, Swift 테스트가 앱 기본값과 비교한다. 변경은 저장, 적용, 브로드캐스트를 한 단위로 도착 순서대로 처리한다. 같은 키를 두 클라이언트가 거의 동시에 바꾸면 나중에 도착한 값이 이기고, 실행 중인 데몬도 그 값으로 끝난다. 충돌을 감지해 알리지는 않는다.

  앱은 편집을 추측하지 않는다. 설정 저장 코디네이터가 쓰기마다 전후 값을 넘기고(`PickySettingsCommit`), 미러는 그 쓰기가 실제로 바꾼 코어 키만 데몬에 보낸다. 미러가 데몬 값을 쓴 쓰기는 출처(`coreSettingsMirror`)로 구분해 편집으로 보지 않는다. 전에는 저장할 때마다 사본과 데몬 값을 비교했다. 그래서 다른 설정 저장이 미러 쓰기보다 먼저 처리되면, 방금 CLI가 바꾼 값을 옛 값으로 되돌려 보냈다. 데몬이 아직 받지 않은 편집은 메모리 대기열에 두고, 스냅샷이 그 키를 덮지 않는다. 데몬은 시드·업데이트 명령이 만든 스냅샷에 그 명령의 id(`commandId`)를 싣고, 앱은 자기 편집의 스냅샷을 받으면 대기열에서 지운다. 거부된 편집은 데몬 값으로 되돌린다. 보내지 못한 편집은 다시 연결되거나 데몬이 다음 스냅샷을 보낼 때 다시 보낸다. 앱을 끌 때는 연결된 데몬에 아직 닿지 않은 편집을 최대 1.5초 기다리고, 데몬이 답하지 않아도 종료를 막지 않는다. 데몬이 끊긴 사이에 앱까지 끄면 그 편집은 사라진다. 이전 버전으로 돌아간 앱이 도구나 Task 모델을 고치면, 그 버전이 모르는 도구 이름이나 단계 설정은 빠진다(1c-iv-b와 같은 한계). 사본(`settings.json`)을 손으로 고친 값은 편집으로 보지 않고, 다음 미러 쓰기에 덮인다.

  0.17 이하에서 업데이트하면, 첫 실행에서 앱이 사본을 넘기기 전 1~2초 동안 데몬이 기본값으로 동작한다. 0.18.0 사용자는 모든 키가 이미 정해져 있다.

먼저 옮기는 7개는 CLI에 노출된 코어 키다(메인 모델·사고 수준·빠른 모드, Pickle 모델·사고 수준, 새 Pickle 알림 기본값 2개). 값이 문자열·enum·불리언이라 이관이 단순하고, CLI가 Pickle을 만들 때 앱에 되묻는 값도 이것들이다. 앱의 `settings.json` 키는 지우지 않는다. 사본으로 계속 맞춰 두므로 이전 버전으로 돌아가도 값이 남는다.

**1d API 키 (완료).** `checkSecretCodingKeys`가 경고하는 6개를 Keychain으로 옮긴다. 전에는 Groq 키만 Keychain(`PickySecretStore`)에 있었고, 다른 provider는 `settings.json` 값을 쓰다가 그 값이 비었을 때만 환경 변수와 예전 통합 Keychain 항목(`AzureOpenAIKeychainStore`)을 읽었다. 이 키들은 Mac 앱 밖(데몬, 게이트웨이, 폰, CLI)으로 나가지 않는다.

- 1d-i (`62b00a600`): 키마다 `PickySecretStore` 항목 하나(서비스 `com.jonghakseo.picky.secrets`)에 저장한다(`Picky/App/Settings/PickyVoiceSecrets.swift`). 항목 하나로 묶는 방식도 검토했다. 허용 창 수 차이는 서명이 빌드마다 바뀌는 ad-hoc 개발 빌드에서만 생기고, 실제로 쓰는 provider의 키만 읽으므로 키마다 항목을 택했다. 앱을 켜면 `settings.json`에 남은 키를 Keychain에 쓰고, Keychain이 그 값을 돌려줄 때만 파일에서 지운다. `setSecret`은 캐시를 거치지 않고 다시 읽어 확인한다. Keychain이 거부하면 키는 파일에 남아 계속 쓰이고, 다음 실행 때 다시 옮긴다(1d-ii부터는 거부된 키도 파일에서 빠진다). 설정 화면도 같은 규칙으로 저장한다. 키를 읽을 때는 파일에 남은 값을 먼저 본다. 아직 옮기지 못했거나 이전 버전에서 다시 입력한 값이라 가장 최근 값이기 때문이다(1d-ii부터는 Keychain의 키가 이긴다). 음성 provider 팩토리와 `PickyVoiceProviderSettings`는 이렇게 고른 키를 쓴다. 그래서 TTS 키가 비면 STT 키를 쓰는 규칙이 그대로이고, Keychain에만 저장한 키도 음성 스택을 다시 만든다. `PickySettings` 필드는 이 릴리즈에 남겨 둔다. 옮기기 전의 파일이나 이전 버전이 쓴 파일을 그대로 읽기 위해서다. 이전 버전으로 돌아가면 그 버전에서는 키가 비어 보인다. 다시 입력하면 다음 업데이트 때 Keychain으로 옮겨진다(1d-ii부터는 Keychain에 그 키가 없을 때만).
- 1d-ii (`dbe16cf0b`, 0.18.0 배포 뒤): 필드 6개를 `PickySettings`에서 지웠다. 음성 provider 팩토리, `PickyVoiceProviderSettings`, 설정 화면은 키를 Keychain에서만 읽고 쓴다. 0.17 이하가 쓴 파일과 이전 버전으로 돌아갔을 때 쓴 파일에는 키가 평문으로 남아 있다. 앱은 시작할 때 다른 설정 저장보다 먼저 원본 JSON에서 그 키를 읽어 Keychain에 쓰고 파일을 다시 쓴다(`PickyVoiceSecrets.moveKeysOutOfSettingsFile`). 필드가 없으니 다시 쓴 파일에는 키가 없다. 먼저 읽어야 하는 이유는 필드가 없어진 뒤에는 어떤 설정 저장이든 키를 지우기 때문이다. Keychain이 유일한 원본이라, 파일의 키는 Keychain에 키가 없는 계정만 채우고 나머지는 버린다. 처음에는 파일의 키가 Keychain을 덮게 했다. 이전 버전에서 다시 입력한 값이 가장 최근 값이라고 봤기 때문이다. 그런데 이제 어떤 빌드도 파일에 키를 쓰지 않으므로, 다시 쓰지 못한 파일이나 복원한 옛 백업이 그사이 저장한 키를 되돌렸다. 셀프힐링 리뷰 뒤 사용자가 Keychain 우선을 택했다. Keychain이 거부한 키도 파일에서 빠지고, 사용자가 다시 입력한다. 평문을 남겨 다음 실행에 다시 시도하려면 설정 저장소가 이 키만 살려 두는 경로를 계속 가져야 해서 택하지 않았다. 설정 화면에서 Keychain이 키 저장을 거부하면 입력한 값과 음성 섹션의 저장 버튼이 남는다. 전에는 평문으로 남아 키가 계속 동작했으니, 이제는 저장된 것처럼 보이면 안 된다. 가드는 `SETTINGS_KEY_OWNERS`에서 6개와 `secret` 분류를 지웠고(87 → 81), `PickySettings`에 비밀값처럼 보이는 CodingKey가 생기면 실패한다. 이 버전에서 0.18.0~0.18.2로 돌아가면 그 버전은 Keychain의 키를 읽는다. 0.17 이하로 돌아가면 키가 비어 보인다. 거기서 다시 입력한 키는 Keychain에 그 키가 없을 때만 옮겨지고, 있으면 Keychain의 예전 키가 쓰인다.
  알려진 한계:
  - `settings.json`을 다시 쓰지 못하면 평문 키가 파일에 남는다. 예를 들어 기본 Pickle 폴더가 지워지면 `PickySettingsStore.validate`가 모든 설정 저장을 막는다. Keychain이 원본이므로 그사이 저장한 키가 되돌아가지는 않는다.
  - Keychain이 거부해 버린 키는 로그에만 남는다. 사용자는 음성 provider가 설정되지 않은 것을 보고 알게 된다.
  - 설정 화면에서 거부된 키는 저장 버튼만 남고, 이유는 보여 주지 않는다. 입력한 값도 음성 섹션을 떠나면 저장된 값으로 돌아간다.

## 6. 단계 전에 확인할 것

- **2단계 전:** 코어 프로세스를 한 번 더 거치면 HUD 이벤트가 늦어지는지 잰다. Mac 앱이 지금처럼 데몬에 직접 붙는 경로를 남길지도 이 측정으로 정한다.
- **3단계 전:** 음성 인식을 코어 경유로 바꿀 때 첫 부분 결과가 늦어지는지 잰다.
- **3단계 전(비밀값):** 클라우드 STT/TTS를 음성 포트로 옮기면 API 키도 같이 움직여야 한다. 지금 키는 앱의 Keychain 항목(서비스 `com.jonghakseo.picky.secrets`)에만 있고, 서명이 다른 agentd는 이 항목을 확인 창 없이 읽지 못한다. 앱이 키를 넘길지, 비밀값 포트를 코어에 둘지 그 전에 정한다.
- **5단계 전:** Windows에서 Pi SDK와 도구(셸, 경로, 프로세스 그룹)가 동작하는지 확인한다. 아직 확인하지 않았다.

## 7. 하지 않는 것

- 지금 Electron과 Tauri 중 하나로 정하는 것. 4단계가 끝나면 셸이 할 일이 화면과 OS 어댑터만 남아 비교가 쉬워진다.
- HUD와 Hub를 웹으로 다시 쓰는 것. macOS는 Swift 앱을 유지한다.
- 음성·PTT 상태 머신을 TS로 옮기는 것. 3단계에서 fixture로 동작만 고정한다.
- agentd와 Pi의 실행 구조를 바꾸거나 실행을 원격으로 옮기는 것.
