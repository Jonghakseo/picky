# Picky 멀티 플랫폼 준비 계획

_상태: 0~2단계 완료, 3단계 진행 중, 4단계 시작(폰 웹 앱 분리), Windows 이식 시작(10절) · 작성일: 2026-10-18 · 갱신: 2026-12-24_

나중에 Electron이나 Tauri로 Windows·Linux 클라이언트를 붙일 수 있도록, Picky.app이 쥐고 있는 제어와 제품 상태를 플랫폼 중립 코어로 옮기는 단계별 리팩터링 계획이다. 기준은 안정성이다. 단계마다 따로 끝내고, 각 단계가 끝난 시점에도 Mac 앱은 지금처럼 동작해야 한다.

이 문서는 계획이다. 단계마다 사용자가 진행을 정한 뒤 시작한다. 계획에 적혀 있다는 이유만으로 다음 단계를 구현하지 않는다. 진행 상황은 단계별 절(1단계는 5절, 2단계는 6절, 3단계는 7절)과 로컬 그림 `.diagrams/multi-platform-client-roadmap.excalidraw`(git 제외)에 함께 적는다.

## 1. 지금 무엇이 macOS에 묶여 있나

2026-10-18 `main` 기준 측정이다.

- **화면:** Swift 614개 파일, 약 15.9만 줄. 그중 HUD와 Hub가 약 7.9만 줄이다. 폰 PWA(`web/phone/`, Preact)는 테스트를 빼고 약 1.2만 줄이며 TypeScript 세션 리듀서를 그대로 쓴다.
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
| 2. 코어(Host) 세우기 | 게이트웨이의 데몬 모으기·라우팅 코드를 코어로 올린다. child 생성·해제, 소유권 판정, 완료 알림 라우팅을 코어 정책으로 옮긴다. primary가 child 세션까지 나열하는 겹침을 없앤다. 독 그룹·순서와 `host`로 분류한 설정도 이때 코어로 옮긴다(5.2). 설계와 하위 단계는 6절 | 소유권 규칙이 한 벌만 남는다. Swift 풀·라우터·원장이 빠지고 Mac 앱은 세션 제어 포트에만 붙는다. `manageGroups` operation이 기준선에서 빠진다. Swift 없이 Node만으로 Host를 띄워 Pickle을 만들고, 대화하고, 보관하는 종단 테스트가 통과한다 |
| 3. OS 쪽 포트 정의 | `desktop` 프로필을 기능별 capability(오버레이·알림·PTT)로 나눈다. 클라우드 STT/TTS를 음성 포트 어댑터로 옮긴다(Apple 온디바이스 인식은 Mac 어댑터). git 리뷰 계산을 agentd 한 곳으로 모은다. 음성·PTT 상태 머신은 시나리오 fixture로 동작을 고정한다. 순서와 진행은 7절 | 새 OS 앱이 채워야 할 포트 목록이 테스트로 정해진다 |
| 4. 공유 웹 UI 기반 | 브라우저 코드를 `web/` 아래 패키지로 나누고(폰 앱은 `web/phone`으로 옮겼다. 함께 쓰는 화면은 [`web/ui`](../web/ui/README.md)에 둔다. 여기에 `web/client-core`, `web/desktop`을 더한다) 전송 계층에 로컬 코어 연결을 추가한다. 디자인 토큰 원본을 Swift에서 중립 JSON으로 옮긴다. 상태 표시 같은 화면 규칙은 TS 원본과 공용 fixture로 둔다 | 셸 없이 브라우저 데스크톱 모드로 Linux·Windows에서 Picky를 쓸 수 있다 |
| 5. 멀티 플랫폼 셸 | Electron과 Tauri를 포트 위에서 1~2주 스파이크로 비교해 고른다. OS별 Node 런타임·서명·자동 업데이트를 만든다. OS 어댑터는 트레이·알림, PTT·마이크, 화면 캡처, 오버레이 순서로 붙인다 | Windows·Linux 사용자에게 배포한다. macOS는 Swift 앱을 유지한다 |

3단계와 4단계는 함께 진행해도 된다. 4단계의 패키지 분리와 디자인 토큰 작업은 코어 완성을 기다리지 않는다.

2026-12-24에 사용자가 Windows 이식을 시작하기로 정했다. 그 작업의 확인 결과, 바뀐 순서, 클라이언트 구조는 10절에 있다. 5단계의 "스파이크로 비교"는 10.2의 위험 시험으로 진행 중이다.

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

두 조건 모두 모든 데몬을 모아 보고 child 수명주기를 가지는 2단계 Host에서 풀린다. 그 전에 primary로 옮기면 앱과 데몬이 같은 레이아웃을 함께 쓰는 두 쓰기 주체가 생긴다. 독 레이아웃은 이미 `PickyDockLayoutStoring` 포트 뒤에 있어서, 2단계에서 Host 어댑터를 끼우면 된다. 2e에서는 어댑터만 끼우지 않고 규칙까지 Host로 옮겼다(6.7).

### 5.3 하위 단계 1b~1d 설계와 기록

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

## 6. 2단계: 코어(Host) 세우기 (완료)

2026-10-20에 8절의 2단계 전 확인 항목인 지연 측정을 하고, 옮길 코드를 Swift와 TypeScript 양쪽에서 조사했다. 이 절은 그 결과와 설계, 진행 기록이다. 사용자가 6.4의 결정 세 가지를 모두 추천안으로 정했고(2026-10-20), 2a부터 차례로 진행한다.

### 6.1 2단계 전 구조 (2026-10-20 조사)

데몬을 띄우고 세션 주인을 정하는 일을 Mac 앱과 게이트웨이가 따로 한다.

- **Mac 앱:** 데몬 풀(`PickyAgentDaemonPool`, 451줄), 명령 라우터(`PickyAgentClientRouter`, 1,285줄), 소유권 원장(`PickyProjectionOwnershipLedger`, 201줄)이 child를 띄우고 해제하며, 연결마다 들어오는 프로젝션의 주인을 정한다. 이 동작을 지키는 라우터 테스트가 4,726줄(약 110개)이다. CLI 요청 처리(`PickyCliSessionCoordinator`, 576줄), 독 레이아웃 컨트롤러(`PickySessionDockLayoutController`, 301줄), 완료 알림 라우팅(`PickyCompletionNotificationCoordinator`, 100줄)도 정책이라 함께 옮긴다. 런처(`PickyAgentDaemonLauncher`, 1,407줄)는 거의 줄지 않는다. Node 찾기, PATH 보강, 로그, 진단은 Host를 띄울 때도 필요하고, child 역할과 그 환경 변수 조립만 빠진다.
- **게이트웨이:** 테스트를 뺀 5,452줄 중 데몬 모으기·소유권·fold·명령 라우팅이 1,460줄이고, 나머지 3,478줄은 인증·페어링·푸시·업로드 같은 원격 전용 코드다. `daemon-pool.ts`와 `daemon-link.ts`(550줄)는 원격 타입을 쓰지 않아 그대로 옮길 수 있다. 두 묶음은 `core.ts` 한 곳에서 만난다.

두 구현의 소유권 규칙이 다르다. 앱은 연결이 보고한 첫 스냅샷으로 주인을 정하고, bootstrap 세대와 epoch로 지우기 범위를 지킨다. 게이트웨이는 앱이 알려 준 "세션 → child 주소"로 주인을 정하고, 주인이 아닌 연결의 프레임은 버리며, bootstrap 완료와 지우기 규칙이 없다. 그래서 같은 순간에 다른 결정을 내리는 경우가 있다. child 소켓이 끊긴 세션에 follow-up이 오면 HUD는 그 child로 보내거나 child를 다시 띄우고, 둘 다 안 되면 오류를 낸다(`PickyAgentClientRouter.connectedClient`). 폰은 같은 요청을 primary로 보낸다(`daemon-pool.ts`의 `ownerFor`). primary는 child 세션에 쓰지 못하게 막혀 있어서(`session-store.ts`의 `adoptedScopedSessions`) 폰의 follow-up은 실행되지 않고 오류로 끝난다.

원장 규칙 중 지우기 범위, 부팅 중인 child 보호, 해제 직후 보호는 한 데몬의 bootstrap 목록이 다른 데몬의 세션을 지우지 못하게 하려고 있다(세대와 epoch 확인은 재연결 때문에도 필요하다). 이런 겹침은 primary가 child 세션까지 나열해서 생긴다. primary는 시작할 때 한 번(`SessionSupervisor.load`) 공유 저장소 전체를 읽는다. 실행 중이던 child 세션은 "Picky를 다시 켠 뒤 child가 붙지 않았으니 follow-up을 보내라"는 요약과 함께 막힘 상태로 바꾸고, 그 뒤에 child가 만든 세션은 모른다.

앱에 되묻는 경로(capability 7개, 응답 명령 7개, bridge operation 11개)는 이렇게 나뉜다.

| 분류 | 경로 |
|---|---|
| Host로 옮김 | capability `pickleHandoff`, `pickleBridge`, `sessionProjectionV2`(여러 데몬의 프로젝션 모으기), bridge operation 10개(`listSessions`, `resolveCaller`, `rename`, `steer`, `followUp`, `abort`, `setArchived`, `setNotifications`, `delete`, `manageGroups`), 독 그룹 조회(`dockGroupsRequested`), 각각의 응답 명령 |
| 나눔 | `notifyMainOfPickleCompletion`: 목적지 결정과 중복 제거는 Host로, macOS 알림 표시는 앱에 |
| 앱에 남음 | `externalEntry`(화면 캡처), `pushToTalkControl`(마이크·단축키), `settingsControl`(Mac 화면 설정 3개), `debugControl`(개발용)과 각각의 응답 명령 |

완료 알림도 앱을 거친다. 모든 데몬이 `notifyMainOfPickleCompletion`으로 자기 소켓에 붙은 앱에 묻는다(`bootstrap.ts`의 `forwardPickleCompletionToPrimary`이고, 이름과 달리 primary로 가지 않는다). 앱은 macOS 알림을 직접 띄우고, 메인 에이전트 전달은 primary로 보낸다. 앱이 없으면 완료 알림은 실패한다. child의 `PICKY_AGENTD_PRIMARY_URL`은 파싱해서 로그에 남길 뿐 아무도 그 주소로 연결하지 않는다.

### 6.2 측정: Host를 한 번 더 거치는 비용

**실사용 부하.** 이 Mac의 데몬 로그 53.5시간치(2026-10-18~20)에서 프레임 전송 기록만 셌다. 화면으로 가는 프로젝션 트랜잭션은 활동이 있는 초 기준 중앙값 1개, p99 10개, 최대 151개였다. 최대인 1초에는 세션 23개가 함께 움직였다. 로그는 구독자마다 한 줄이라, 앱과 게이트웨이가 함께 붙어 있던 시간은 둘로 나눠 셌다.

**방법.** 별도 포트에 띄운 mock 데몬이 원본이다. 같은 프레임을 바로 받는 구독자와 중간 Node 프로세스를 거쳐 받는 구독자를 한 측정 프로세스에 두고, 도착 시각 차이를 쟀다. 중간 프로세스는 두 가지다. R1은 프레임마다 JSON을 풀고 다시 묶기만 한다. R2는 게이트웨이처럼 `session-projection-reducer.ts`로 fold한 뒤 다시 보낸다. mock이 낼 수 있는 것보다 센 부하는 녹화한 프레임을 다시 보내는 합성 원본으로 쟀다. Apple M4 Pro, Node 24.18.1에서 실행 중인 앱과 데몬은 건드리지 않았다.

| 부하(초당 프레임) | 경로 | 늘어난 지연 p50 | p99 | 최대 | 중간 프로세스 CPU |
|---|---|---|---|---|---|
| 150 (실사용 최대) | R1 | 0.13 ms | 0.53 ms | 4.3 ms | 3% |
| 150 | R2 | 0.11 ms | 0.38 ms | 1.0 ms | 3% |
| 1,500 (10배) | R1 | 0.06 ms | 0.09 ms | 0.7 ms | 6% |
| 1,500 | R2 | 0.05 ms | 0.23 ms | 5.0 ms | 6% |
| 48,000 (합성) | R2 | | 2.8 ms | | 63% |

- 큰 프레임: 500 KB 스냅샷 하나가 p99를 2.7~3.9 ms 늘렸다. 시작할 때의 bootstrap은 50 KB 세션 200개에서 18 ms, 500 KB 세션 50개에서 25 ms 늘었다. mock 데몬의 세션 10~200개 bootstrap에서는 차이가 측정 오차 안이었다.
- 포화: R2는 초당 약 5만~6만 프레임에서 밀리기 시작했다. 실사용 최대의 약 300배다. 중간 프로세스의 메모리는 94~118 MB였다(tsx로 실행한 값).
- CPU가 바쁠 때: 모든 코어를 꽉 채우면 중앙값은 그대로였지만 꼬리가 늘었다. R1 기준으로 실사용 최대 부하에서 p99 6 ms·최대 31 ms, 10배 부하에서 p99 43 ms·최대 96 ms였다. 이때는 직접 경로의 데몬과 화면도 같은 이유로 늦는다.
- 한계: Swift 쪽 디코딩과 렌더링은 재지 않았다. mock 프레임은 약 450 B라 실제보다 작을 수 있어서, 크기는 합성 원본으로 따로 키워 봤다. 칸마다 8초씩 한 번 돌린 값이라 최대값은 흔들린다. 스크린샷과 도구 이미지는 파일 경로로만 오가므로 큰 이진 데이터가 소켓을 지나지 않는다.

**결론.** 한 번 더 거치는 비용은 실사용 부하에서 1 ms보다 훨씬 작고, 60 Hz 화면 한 프레임(16.7 ms)의 몇 %다. Mac 앱이 데몬에 직접 붙는 경로는 남기지 않고 Host 하나에만 붙인다. 직접 경로를 남기면 Host가 알려 주는 주인 정보와 데몬이 직접 보내는 프레임의 순서를 맞춰야 하는데, 지금 원장이 풀고 있는 문제가 바로 그것이다. 앱을 Host로 옮기는 2d에서 실제 Host로 HUD 지연을 다시 재고, 기준을 넘으면 멈춘다.

### 6.3 목표 구조

```mermaid
flowchart LR
  app[Picky.app<br/>화면 · 데스크톱 기능]
  cli[picky CLI · Pi 핸드오프]
  gw[게이트웨이<br/>원격 접속을 켤 때만]
  host[Host · TypeScript<br/>세션 위치 · 명령 라우팅 · 프로젝션 모으기<br/>Pickle 수명주기 · 독 레이아웃 · 완료 알림 라우팅]
  primary[primary agentd<br/>메인 에이전트 · CLI Pickle]
  child[child agentd ×N<br/>Pickle마다 하나]
  app -->|세션 제어 포트| host
  cli --> host
  gw --> host
  host -->|데스크톱 기능 요청| app
  host --> primary
  host --> child
```

- Host는 데몬을 띄우고 해제하는 부모 프로세스이고, 어느 데몬이 어느 세션을 맡는지 정하는 유일한 곳이다. 앱, CLI, 게이트웨이는 데몬에 직접 붙지 않는다. primary와 Pickle마다 child를 두는 실행 구조는 그대로이고 부모만 앱에서 Host로 바뀐다(8절의 "실행 구조를 바꾸지 않는다"와 맞다).
- Host는 데몬들의 프로젝션을 리듀서로 모아, 클라이언트에게 데몬 하나처럼 다시 보낸다. epoch는 Host 프로세스 하나에 하나다. 어떤 세션의 주인이나 그 데몬의 epoch가 바뀌면 그 세션만 새 스냅샷으로 보낸다. 그래서 앱은 지금 primary 하나에 붙을 때와 같은 규칙만 알면 된다.
- 앱에 남는 것: Host 프로세스 실행(번들 Node, PATH, 로그, 진단), 화면 캡처·푸시투토크·Mac 화면 설정·디버그 capability, macOS 알림 표시, 보관 취소 토스트 같은 화면 동작.
- 코어 설정 저장소는 primary에 둔다. Host는 클라이언트 요청을 primary로 전달하고, 연결 파일과 Pickle 생성에 필요한 기본 폴더는 primary의 스냅샷을 구독해 안다. 저장소를 Host로 옮기면 메인 에이전트 prewarm 전에 Host 왕복이 생겨, 1c-iv-b와 1c-v가 고친 시작 순서를 다시 건드린다.
- `launcher`로 분류한 설정 4개는 앱이 Host를 띄울 때 넘기고, Host가 데몬을 띄울 때 쓴다.
- 주인 데몬이 잠시 끊긴 세션의 명령은 그 데몬으로만 보낸다. 다시 연결하거나 다시 띄울 때까지 기다리고, 그래도 안 되면 모든 클라이언트가 같은 오류를 받는다. primary는 child 세션에 쓰지 못하므로, 지금 게이트웨이처럼 primary로 보내도 오류로 끝날 뿐이다.

### 6.4 결정 (2026-10-20, 셋 다 추천안)

| # | 결정 | 선택지 | 정한 것(유지보수 최선안) |
|---|---|---|---|
| 1 | Host를 어디에 두나 | A. 새 전용 프로세스 / B. primary 안에 / C. 게이트웨이를 늘 켜 두고 그 안에 | A. Pi SDK를 쓰지 않는 작은 프로세스라 가짜 데몬으로 테스트할 수 있고, 메인 에이전트가 멈추거나 다시 떠도 라우팅은 살아 있다. B는 프로세스가 하나 줄지만 Pi 런타임 장애가 모든 Pickle의 라우팅을 함께 멈춘다. C는 바깥 입력을 받는 유일한 프로세스에 로컬 제어를 섞는다 |
| 2 | Host가 죽으면 Pickle은 | A. 데몬은 지금처럼 앱 pid를 감시하고, 다시 뜬 Host가 살아 있는 데몬을 되찾는다 / B. 데몬이 Host와 함께 끝난다 | A. Host는 지금 없는 새 장애 지점이라, B면 Host 오류 하나가 실행 중인 Pickle을 모두 멈춘다. A에는 데몬 목록 파일과 "되찾거나 끝내기" 규칙이 필요하다(2b). 앱이 꺼지면 모두 끝나는 지금 계약은 같다 |
| 3 | 원격 접속을 어디까지 옮기나 | A. 게이트웨이가 Host에 붙는 것까지 / B. 게이트웨이 실행·터널·`remoteAccess` 설정까지 Host로 | A. 2단계 종료 기준에 없고, 터널(`tailscale serve`, `cloudflared`) 관리는 OS 쪽 일이라 3단계 데스크톱 기능 포트와 함께 정한다. 그때까지 `remoteAccess`는 앱에 남는다 |

### 6.5 하위 단계

1단계처럼 하나가 끝날 때마다 검증하고 커밋한 뒤 다음으로 간다. 2b부터는 앱과 함께 배포되는 프로토콜이 바뀌므로 Swift와 TS 계약 테스트를 같은 커밋에서 맞춘다. 2c는 2d 다음에 한다(6.7의 순서 변경). 2d를 마치면 push하고 베타로 내서 하루 쓴 뒤 2c로 넘어간다(6.7의 중간 회고).

| 하위 단계 | 내용 | 끝났다고 보는 기준 |
|---|---|---|
| 2a 동작 고정 | 세션이 보이고 사라지는 시나리오와 명령이 가는 데몬을, 사용자가 보는 결과 단위의 fixture로 만든다. child 생성·해제·재시작, primary 재시작, 소켓 끊김, 같은 id로 다시 만들기, 지난 실패 다섯 가지(6.6의 8번)를 넣는다. 지금 Swift 라우터·원장으로 통과시키고, 토폴로지 문서의 틀린 설명을 고친다 | fixture가 `contracts/`에 있고 Swift 테스트가 지금 코드로 통과한다. 뒤 단계의 Host 테스트가 같은 파일을 읽는다 |
| 2b Host와 데몬 수명주기 | 새 Host 프로세스(`agentd/src/host/`)가 primary와 child를 띄우고 해제한다. 환경 변수 조립, 준비 신호, 재시작과 백오프, 해제 절차, 데몬 목록 파일과 Host가 다시 뜬 뒤 되찾기를 옮긴다. 앱은 Host를 띄우고, 데몬 주소를 Host에게 받아 지금처럼 직접 붙는다 | 앱 동작이 그대로이고 Swift 풀은 Host 클라이언트로 줄어든다. 실제 child 프로세스로 띄우기·해제·Host 재시작을 돌리는 TS 통합 테스트가 통과한다 |
| 2c 겹침 없애기와 child 수명주기 | 설계는 아래 "2c 설계". Host가 세션 위치 목록을 가진다. 어느 Pickle이 child 것인지는 세션 파일의 저장 위치로 알고, 앱을 다시 켜도 남는 기록으로 둔다. primary는 자기 세션만 읽고 보고하며, child가 해제되면 Host가 그 세션을 primary에 넘긴다. 앱을 다시 켰을 때 실행 중이던 child Pickle은 지금처럼 마지막 상태와 안내로 보인다. 지금은 그 follow-up을 primary가 이어서 실행하는데(2a 시나리오), 2c부터는 Host가 그 Pickle의 child를 다시 띄워 거기서 잇는다. 해제되거나 끝난 child의 Pickle에 명령이 오면 child를 다시 띄우는 판단, 해제 승인 확인, child 세대 추적도 Swift 풀과 라우터에서 Host로 옮긴다 | primary가 child 세션의 flat 사본을 만들거나 child의 런타임을 자기 프로세스에 붙이는 경로가 없어지고, flat 저장은 가드가 막는다(`adoptedScopedSessions`를 이 가드로 넓힌다). 다시 켠 뒤 child Pickle 카드는 지금처럼 막힘 상태와 안내로 보인다. `PickyAgentDaemonPool`과 라우터의 child 상태가 없어진다. Host 시나리오 실행기가 child 재생성 단계를 건너뛰지 않고 15개 시나리오를 모두 통과한다. child가 끝난 직후 그 Pickle에 온 명령은 primary로 가지 않고 다시 띄운 child에 전달된다. 보관된 Pickle의 복원이 실패해도 그 복원을 위해 띄운 child가 남지 않는다. 같은 실행 안에서 해제된 child Pickle을 영구 삭제하면 재실행 뒤에도 다시 나타나지 않는다 |
| 2d 프로젝션 모으기 | Host가 데몬 프로젝션을 모아 데몬 하나처럼 다시 보낸다(Host epoch, 세션별 새 스냅샷, Host가 정하는 bootstrap 목록, `desktop` 프로필). 게이트웨이를 먼저 Host에 붙여 `daemon-pool.ts`·`daemon-link.ts`를 Host 연결 하나로 줄이고, 앱의 원격 토폴로지 보고를 Host 주소 하나로 바꾼다. 그다음 Mac 앱을 Host 하나에 붙이고 Swift 소유권 원장과 child 직접 연결을 지운다. child를 다시 띄울지 정하는 판단과 해제 승인 확인은 2c까지 Swift 풀과 라우터에 남고, child는 Host를 통해 띄운다 | 6.2 방식으로 실제 Host를 쟀을 때 실사용 최대 부하에서 p99 증가가 5 ms 이하이고 프레임 손실이 없다. 앱의 데몬 연결이 Host 하나뿐이다. 소유권 규칙이 Host에 한 벌만 남는다(원장 삭제) |
| 2e 독 레이아웃과 host 설정 | 독 레이아웃, 그룹 펼침, 최근·고정 폴더를 Host 저장소로 옮긴다. 1c처럼 앱 사본을 한 번 넘기고, 이후 앱은 사본만 둔다. 첫 화면 순서는 Host가 bootstrap에서 세션보다 레이아웃을 먼저 보내 맞춘다 | HUD와 CLI가 모두 Host의 레이아웃 하나를 쓴다. 첫 화면의 독 순서가 저장된 순서와 같다 |
| 2f 외부 요청과 연결 파일 | Host가 `agentd-connection.json`을 쓰고, CLI와 핸드오프 요청, 폰의 Pickle 만들기와 보관을 직접 처리한다. 새 Pickle은 어디서 만들든 Host가 그 Pickle의 child에서 만든다(2026-10-22 사용자 결정). 앱에 남는 capability 4개의 요청은 지금도 Host의 중계로 앱에 닿으므로, Host가 직접 넘기는 일은 그것이 필요한 단계에서 한다. child를 띄울 때 쓰는 값(Pi 경로, 보관 Pickle 자동 삭제, Pickle 모델과 사고 수준)을 Host가 직접 읽는다. Pickle 모델과 사고 수준의 원본은 1c부터 primary의 코어 설정이고, 나머지는 Host가 받은 실행 환경에 있다. 그래서 child 생성 요청은 실행 값을 싣지 않는다. 연결 파일이 Host를 가리키게 되면 앱의 Edge TTS HTTP 요청(`/v1/edge-tts/*`)은 Host가 primary로 넘기거나, 연결 파일이 primary의 HTTP 주소를 함께 싣는다. 지금 Host는 한 클라이언트가 세션을 지우면 다른 클라이언트 연결을 4000으로 끊어 다시 bootstrap하게 한다. CLI 삭제가 Host를 거치면 삭제할 때마다 앱 연결이 끊기므로, 연결을 끊지 않고 삭제를 알리는 방법을 정한다 | `pickleHandoff`와 operation 10개가 기준선에서 빠진다. `manageGroups`가 빠지면서 2단계 종료 기준을 채운다. child 생성 요청에 실행 값이 없다. 다른 클라이언트가 세션을 지워도 앱 연결이 끊기지 않는다. 모든 생성 경로의 새 Pickle이 child 폴더를 갖고 첫 턴을 child에서 돈다 |
| 2g 완료 알림 라우팅 | 목적지 결정과 중복 제거를 Host로 옮기고, macOS 알림은 데스크톱 capability로 앱이 띄운다 | `notifyMainOfPickleCompletion`이 기준선에서 빠진다 |

#### 2c 설계 (2026-10-21, 반대 검토 반영)

조사(agentd·Host와 Swift 앱 양쪽)에서 확인한 지금의 문제는 이렇다. 코드 위치는 하위 단계 명세에 둔다.

- primary는 시작할 때 child 세션 파일(`sessions/<id>/<id>.json`)까지 모두 읽고, 그 세션에 쓰면 flat 사본(`sessions/<id>.json`)을 새로 만든다. 이 Mac에는 그런 사본이 58개 있다. 다시 켠 뒤 child Pickle의 follow-up은 primary가 child의 Pi 세션을 자기 프로세스에 붙여 실행하고, 두 번째 재실행부터는 저절로 붙인다.
- primary가 시작한 뒤 child가 만든 세션은 primary가 모른다. 그 세션의 명령은 `Unknown session`으로 실패하고, 삭제만 아무것도 지우지 않은 채 성공한다(6.7의 삭제 누락).
- child가 세션을 만들기 전에 온 명령은 Swift 라우터의 부팅 대기열만 막는다. Host의 대기는 child의 준비 신호에서 끝난다.
- 해제 승인 확인과 종료는 Swift 풀이 MainActor의 한 차례 안에서 한다(24가지 비교). 소켓을 사이에 두면 이 성질을 지킬 수 없다. child의 종료 경로에는 세션 파일 쓰기를 기다리는 장벽이 없다(6.6의 위험 3).

원칙은 하나다. 한 세션은 언제나 데몬 하나만 들고 있다. primary 세션은 primary가, child Pickle 세션은 child가 떠 있으면 child가 든다. child가 떠 있지 않으면 primary가 원래 파일 자리에서 맡아 둔다. 언제 넘기는지는 Host가 정하고, 넘기기 전에 내놓는 쪽의 쓰기가 끝났는지 확인한다. 반대 검토(challenger)에서 나온 지적은 아래 항목에 반영했다.

1. **자리 표.** Host는 세션마다 자리를 안다. primary 세션인지, child 세션이면 child가 실행 중인지, primary가 맡아 두었는지, 넘기는 중인지다. child 세션인지는 child 파일이 있는지로 안다(Host가 시작할 때 훑고, 만들고 지울 때 고친다). 저장 위치가 이미 그 사실을 기록하므로 목록 파일을 따로 두지 않는다. 세대는 지금처럼 레지스트리에 둔다.
2. **맡아 두기(쓰기 임대).** primary는 실행 중인 child의 세션을 뺀 모든 child 세션을 기억하고 화면에 보고한다. 런타임은 어떤 경로로도 붙이지 않는다. 비동기 제어 조회와 보관이 부르는 `resumeDetached`, 복원의 `resumeReleased`, 일반 resume, 시작할 때의 재부착이 모두 child 세션이면 거절한다. 그 세션의 런타임은 언제나 child 안에만 있다. 쓰기는 쓰기 권한을 가진 쪽만 한다. child가 실행 중이면 child가, 아니면 primary가 갖는다. flat 저장은 2c-2b-1의 저장 위치 규칙이 막는다. 배경 작업(제목 새로 읽기, 예약 추적)도 권한이 없으면 하지 않는다.
3. **넘기기.** Host 프로세스에 하나뿐인 세션별 상태기가 쓰기 권한을 옮긴다. 런타임이 필요한 명령이 오면 primary에게서 권한을 거둔다. primary는 그 세션의 쓰기 체인을 비운 뒤 쓰기를 멈추고 답하지만, 세션을 잊지 않고 계속 보고한다. 그다음 Host가 child를 띄운다. child가 끝나면(해제, 충돌, Host가 내려가 있던 사이에 끝난 것 모두) Host는 프로세스가 끝난 것을 확인한 뒤 권한을 primary에 돌려준다. primary는 그 세션을 파일에서 다시 읽는다(처음 보는 세션이면 시작할 때와 같은 세션별 적재 과정을 거친다). 실행 중이던 세션이면 지금과 같은 막힘 상태와 안내를 쓰고, 해제가 끝난 보관 세션은 고치지 않는다. 앱과 폰이 같은 세션에 동시에 명령을 보내도 child는 한 번만 띄우고, 붙잡은 명령은 Host에 도착한 순서대로 보낸다. 넘기는 동안 그 세션은 다른 클라이언트의 bootstrap 결과로 화면에서 지워지지 않는다(Host의 세션 표가 넘기는 세션을 고정한다). 권한을 거두고 돌려주는 명령은 Host만 보내고, 클라이언트가 보내면 거절한다.
4. **명령 종류.** 명령 이름이 아니라 효과로 나눈다. 소유자로 가는 명령 44개와 primary로 가는 세션 명령 9개, `asyncTaskCommand`의 안쪽 종류를 모두 표에 적고, 표에 없는 명령이 생기면 테스트가 실패한다. 오프라인 이름 바꾸기(`renameStoredPickle`)는 권한을 가진 데몬의 이름 바꾸기가 됐고, `renameSession`과 하는 일이 같아져 2c-3에서 지웠다.
   - 런타임: 맡아 둔 세션이면 child를 띄운다. follow-up, steer, 모델·사고 수준·빠른 모드, 대기열, 예약 메시지, 되감기, slash와 자동 완성, 터미널 동기화, 작업 폴더 복구, 복원(`setSessionArchived` false), 비동기 제어 가운데 새 런타임이 필요한 것이 여기 든다.
   - 기록: 쓰기 권한을 가진 데몬으로 가고 child를 띄우지 않는다. 넘기는 중이면 끝날 때까지 붙잡는다. 붙잡지 않는 것은 도구 기록 읽기, 해제 확정 둘뿐이다. 읽음, 알림 설정, 이름 바꾸기, 보관, 도구 기록·diff·git 요약, 스냅샷, 비동기 제어 조회, 삭제가 여기 든다. 맡아 둔 세션에서 런타임을 전제하는 요청은 child를 띄우지 않고 분명한 결과로 끝낸다. 멈출 것이 없는 중단은 성공이고, 이미 취소된 질문의 답은 만료 오류이며, 소유자가 없는 해제 명령은 오류다. `asyncTaskCommand`는 안쪽 명령 종류별로 나눈다.
   - 생성: 새 Pickle의 생성 명령은 그 child가 준비되면 바로 보낸다. 복제는 child를 띄우지 않고 언제나 primary가 세션 파일을 읽어 새 Pickle로 만든다. child의 세션 id는 한 번만 쓸 수 있어서 지금은 실행 중인 child의 Pickle을 복제하면 실패한다.
5. **보고 전 대기.** Host는 child가 그 세션을 처음 보고할 때까지 그 세션의 명령을 붙잡는다. 지금은 준비 신호까지만 붙잡는다. 그래서 Swift의 부팅 대기열이 필요 없어진다. 한도는 지금처럼 35초다. 넘기면 붙잡은 명령을 같은 오류로 실패시키고, 그 child를 멈춘 뒤 primary에 맡긴다. 완료 대기(`awaitPickleSessionTerminal`, CLI `--wait`)는 데몬 안의 구독이라, 권한이 옮겨 가면 Host가 원래 요청을 새 보유자에게 다시 보내고 같은 요청의 첫 답만 전한다.
6. **해제.** 승인 확인과 종료를 child 안으로 옮긴다. `commitRuntimeRelease`에는 승인 토큰과, 승인한 데몬 인스턴스 id와 런타임 id를 싣는다. child는 셋이 자기 자신과 저장된 승인에 모두 맞을 때만 끝난다. 그래서 복원하려고 다시 띄운 child는 같은 토큰을 가진 예전 요청을 다시 받아도 끝나지 않는다. child는 세션 쓰기 체인을 비우고 런타임을 정리한 뒤 답하고 끝난다. Host는 그 답을 붙잡아 두었다가 프로세스가 끝나고 세션이 넘어간 뒤에 클라이언트에 보낸다. 답한 뒤 정한 시간 안에 끝나지 않으면 SIGTERM, 그다음 SIGKILL로 끝내고, 답하기 전에 끝나면 오류로 알린다. 승인 없이 끝나는 경로(런타임이 없는 child, SIGTERM)도 쓰기 체인을 비운 뒤 끝난다(위험 3). 언제 해제할지는 지금처럼 앱이 정한다(보관 취소 토스트, 위험 6). 복원이 실패하면 앱이 같은 해제를 다시 요청해, 복원하려고 띄운 child가 남지 않게 한다. 지운 세션의 child는 Host가 삭제 응답을 본 뒤 멈추고, primary에 맡기지 않는다.
7. **소유자 식별.** 앱의 비동기 제어가 비교하던 라우터의 child 세대는 데몬이 이미 돌려주는 `daemonInstanceId`로 바꾼다. 다시 띄운 child는 새 값을 가진다.
8. **다시 띄울 때 실행 값.** 모델과 사고 수준은 다시 띄울 때 쓰이지 않는다. Pi 기록이 우선이고, 이 값은 새 Pickle에만 적용된다. Pi 경로 두 개는 Host가 받은 실행 환경에서 쓴다(2f와 같은 결정). child는 보관 Pickle 자동 삭제를 하지 않는다. 자기 세션 하나만 든 child가 그 세션을 지울 일은 없고, 맡아 둔 세션의 정리는 primary가 시작할 때 한다. 그래서 Host는 앱 없이도 child를 다시 띄울 수 있다. 새 Pickle을 만들 때는 2f까지 지금처럼 앱이 값을 보낸다.
9. **시간으로 깨우기.** 예약 메시지는 런타임 안에서 발화한다. child가 떠 있지 않은 child 세션의 예약 메시지는 다음 런타임 명령으로 child가 다시 뜰 때까지 발화하지 않는다. 지금도 앱을 다시 켠 뒤에는 런타임이 붙기 전까지 발화하지 않으므로, 깨우는 장치는 만들지 않고 알려진 한계로 둔다.
10. **남은 flat 사본.** 새 버전으로 처음 켤 때 primary는 flat 사본과 child 파일이 함께 있는 세션을 정리한다. 그 세션의 child가 실행 중이 아니면 둘 중 하나를 child 자리에 쓴다. 해제 근거가 온전한 쪽(`hasQuiescentReleasedAsyncOwner`)이 이기고, 둘 다 온전하거나 둘 다 아니면 `updatedAt`이 새로운 쪽이 이긴다. c0bcd1943 전에 primary가 런타임 없이 저장해 근거가 깨진 사본이 child 파일을 덮지 않게 하려는 것이다. 고른 결과는 로그에 남기고, flat 사본은 지우지 않고 `sessions/` 밖의 `backups/sessions-pre-2c-<날짜>/`로 옮겨 되돌릴 수 있게 둔다. 그 Pickle을 지우면(30일 자동 삭제 포함) 백업도 함께 지우고, 남은 백업 폴더는 30일 뒤 정리한다. 지운 Pickle의 대화가 백업에 남지 않게 하려는 것이다.
11. **Host나 primary만 다시 뜰 때.** child가 실행 중인 채로 primary만 다시 뜨면, Host가 실행 중인 child의 세션 목록을 넘기고 primary는 그 세션을 읽지 않는다(2c-2b-1). 나머지 child 세션은 primary가 읽고 권한을 가진다. 그래서 넘기는 순간에 primary가 다시 떠도 주인이 비거나 둘이 되지 않는다. Host만 다시 뜨면, 되찾기를 마친 뒤 살아 있지 않은 child의 세션 권한을 primary에 돌려준다(이미 가졌으면 아무 일도 없다).

하위 단계는 다섯이다(2c-2b는 2c-2a 뒤에 나눴다가 반대 검토 뒤 둘로 정했다). 각각 검증하고 커밋한 뒤 다음으로 간다.

| 하위 단계 | 내용 | 끝났다고 보는 기준 |
|---|---|---|
| 2c-1 child가 스스로 해제 | 6의 `commitRuntimeRelease`와 종료 경로의 쓰기 장벽. 앱의 해제가 이 명령을 쓰고, 풀의 승인 비교를 지운다 | 해제 직전에 쓴 내용이 파일에 남는지 실제 프로세스로 확인한다. 복원하려고 다시 띄운 child에 예전 해제 요청을 보내도 끝나지 않는다. 앱의 보관·해제·복원 흐름 테스트가 통과한다 |
| 2c-2a 다시 띄우기를 Host로 | 3의 상태기, 5, 7. 무엇을 언제 다시 띄우는지는 지금 앱이 하는 그대로다. 대상은 이번 Host가 띄웠거나 되찾은 child의 세션이고, 도구 기록 읽기와 삭제 말고는 모든 명령에서 띄운다. 앱 라우터의 다시 띄우기와 부팅 대기열을 지우고, 복원 실패 뒤 해제를 넣는다. child가 떠 있는데 오프라인 이름 바꾸기나 삭제가 오면 Host가 child로 보낸다 | 사용자가 보는 동작은 그대로다. child가 끝난 직후 그 Pickle에 온 명령이 다시 띄운 child로 간다. 두 클라이언트가 동시에 보내도 child는 한 번만 뜬다. 복원이 실패해도 child가 남지 않는다 |
| 2c-2b-1 제자리에 쓰기 | 2의 flat 저장 가드, 10, 11의 primary 재시작. primary는 child 세션 파일이 있는 세션을 그 파일에 쓰고 flat 사본을 만들지 않는다. 새 버전으로 처음 켤 때 남은 flat 사본을 정리해 `sessions/` 밖에 백업한다. 앱 실행 중에 primary만 다시 뜨면 Host가 살아 있는 child의 세션 목록을 넘기고, primary는 그 세션을 읽지도 쓰지도 않는다. Host는 primary가 세션을 다 읽을 때까지 child를 띄우지 않는다. 라우팅은 바꾸지 않는다(지난 실행의 child Pickle은 여전히 primary가 실행한다) | flat 사본이 새로 생기지 않는다. 남은 사본이 정리되고 고른 결과가 로그에 남는다. 사용자가 보는 동작은 그대로다 |
| 2c-2b-2 쓰기 임대 | 1, 2, 3, 4, 5의 완료 대기, 6의 삭제, 8, 11의 Host 재시작. primary는 child 세션에 런타임을 붙이지 않고, 지난 실행의 child Pickle도 런타임 명령이 오면 child를 다시 띄운다(2a 시나리오가 바뀐다). 기록 명령은 권한을 가진 데몬이 처리한다. 처음에는 이번 실행분과 지난 실행분을 나눠 두 단계로 했지만, 반대 검토에서 primary가 넘기는 순간에 재시작하면 주인이 둘이 되는 빈틈이 나와 합쳤다 | 다시 켠 뒤 follow-up이 다시 띄운 child에서 실행된다. 기록 명령이 child를 띄우지 않는다. 같은 실행 안에서 해제된 child Pickle을 영구 삭제하면 재실행 뒤에도 다시 나타나지 않는다. primary가 child 세션에 런타임을 붙이는 경로가 없다. 소유자 명령 표와 테스트 가드, 15개 시나리오 |
| 2c-3 Swift 정리 | 풀을 Host 요청 몇 개(생성, 해제)로 줄이고, 라우터와 CLI 코디네이터의 child 상태와 이제 쓰이지 않는 코드를 지운다 | 풀과 라우터의 child 상태가 없다. 6.7의 줄 수 표를 고친다 |

### 6.6 위험과 대응

1. **HUD 지연:** 6.2의 측정은 Node 구독자 기준이다. 2d에서 실제 Host와 Swift 클라이언트로 `docs/perf-profiling.md` 방식에 따라 다시 재고, 모든 코어가 바쁠 때의 꼬리도 함께 본다.
2. **첫 화면의 독 순서:** 앱은 화면 모델을 만들 때 독 레이아웃을 동기로 읽는다(`PickySessionViewModel`). Host로 옮기면 비동기가 되어 시작할 때 순서가 한 번 바뀔 수 있다. 2e에서 Host가 레이아웃을 세션보다 먼저 보내게 했고, 테스트로 지킨다. 앱이 자기 사본을 보여 주는 것은 seed하는 실행 한 번뿐이다.
3. **해제 절차:** 지금 풀은 마지막 확인과 종료 사이에 기다림이 없고, 종료 중인 Node가 세션 파일을 다 쓸 때까지 기다린다. Host에서는 기다림이 기본이라 같은 성질을 따로 지켜야 한다. 파일 경쟁은 프로토콜 테스트로 잡히지 않으므로 실제 프로세스 테스트로 본다.
4. **이름 바꾸기 잠금:** 소켓이 끊겨도 쓰기가 아직 진행 중일 수 있어서 잠금을 풀지 않는 규칙(`commitRenameThroughPrimary`)을 그대로 옮긴다. 2f Phase 3에서 옮기는 대신 지웠다. 쓰기 임대와 데몬 하나의 쓰기 순서가 같은 보장을 준다는 것을 실제 프로세스 테스트로 확인했다.
5. **capability 등록 순서:** 지금은 소켓 하나의 전송 순서에 기댄다. 홉이 늘면 Host는 등록을 마친 클라이언트에게만 프레임을 보낸다.
6. **보관 취소와 child 해제:** 취소 토스트가 끝나야 child를 끝낸다. Host가 해제를 맡아도 해제 요청은 토스트가 끝난 뒤에 보낸다.
7. **전환 중 두 주인:** 2b에서 2d 사이에는 Host와 앱이 모두 데몬 목록을 안다. 2b부터 Host를 데몬 목록의 원본으로 정하고, 앱의 원격 토폴로지 보고는 게이트웨이를 Host에 붙이는 2d에서 지운다.
8. **지난 실패의 재발:** `docs/archive/cross-daemon-session-ownership.md`의 다섯 실패는 TS로 옮겨도 모양만 바꿔 다시 나온다. 빈 스냅샷이 다른 카드를 지움, primary 재연결이 살아 있는 child의 세션을 가져감, 해제 뒤 남은 캐시, 잠깐의 재연결로 주인이 너무 일찍 바뀜, 버려진 스트림 소비자가 새 이벤트를 삼킴이다. 마지막 것은 TS에서 지우지 않은 리스너나 남은 async iterator가 된다. 그래서 2a fixture를 먼저 만든다.
9. **완료 알림 중복 제거:** 지금은 앱 메모리에 있어 앱을 다시 켜면 사라진다. 2g에서 Host가 저장할지 정한다. 2g는 저장하지 않기로 했다. 다시 불러올 때 완료를 다시 알리던 경로를 막았으므로, 중복 제거는 Host 메모리(완료 id와 채널)와 primary의 메인 전달 기록으로 충분하다.

### 6.7 진행 기록

- 2a (`b5516b234`): `contracts/session-routing/`에 시나리오 15개를 두었다. 화면에 보이는 세션, 카드가 보여 주는 데몬의 상태, follow-up이 도착하는 데몬을 사용자가 보는 결과로 적고, child 생성·해제·종료, 소켓 끊김, 재연결, 재시작을 섞었다. 원장 규칙 8개와 지난 실패 다섯 가지가 모두 들어 있다. Swift 실행기(`PickyTests/PickySessionRoutingScenarioTests.swift`)는 실제 라우터·풀·세션 목록 화면 모델로 이 파일들을 돌리고, 가짜는 소켓과 Node 프로세스뿐이다. 기대값 하나를 일부러 틀리게 바꾸면 그 시나리오만 실패하는 것도 확인했다. TS 테스트(`agentd/src/domain/session-routing-scenarios.test.ts`)는 형식만 고정하고, 2b 이후의 Host 실행기가 같은 파일을 읽는다. 돌려 보며 두 가지를 새로 알았다. 소켓이 끊긴 child로 가는 follow-up은 다른 데몬으로 가지 않고 그 소켓이 돌아올 때까지 보류된다(최대 10초). 그리고 앱을 다시 켜면 앱은 어느 child가 세션을 맡았는지 기억하지 못해서, 막힘 상태로 보이는 child Pickle의 follow-up이 primary로 가고 primary가 그 Pickle을 이어서 실행한다. 이 절의 2c 설명에 처음 적은 "자기 child에서 이어진다"는 지금 동작이 아니라 2c에서 바꿀 동작이라 고쳤다.

- 2b (`9b5aa18c8`, `ed92aff48`): 새 Host 프로세스(`agentd/src/host/`, Pi SDK 없음)가 primary와 Pickle child를 띄우고 해제한다. 앱은 primary 대신 Host를 띄우고, child는 Host에 요청한다(`PickyHostClient`). 앱은 아직 각 데몬에 직접 붙는다. child의 환경 변수는 Swift 런처의 규칙대로 TS가 만든다. 풀이 child마다 설정에서 새로 읽던 값(Pi 경로, 보관 Pickle 자동 삭제, Pickle 모델과 사고 수준)은 생성 요청에 실어 보낸다. 자동 삭제는 되돌릴 수 없어서 Host가 시작할 때 받은 값으로 대신하면 안 되기 때문이다. 해제는 세션별 세대를 확인하고 같은 차례에 신호를 보낸 뒤, 프로세스가 실제로 끝나면 답한다. Host는 데몬을 띄우자마자 `Host/daemons.json`에 적고, 다시 뜨면 `hello.instance`(pid, 모드, 세션)가 맞는 데몬만 되찾는다. 준비 전이던 데몬은 끝내고, 확인하지 못한 프로세스는 건드리지 않는다. 되찾기가 끝나기 전에는 명령을 처리하지 않는다.

  처음 구현은 Host가 데몬 출력을 받아 다시 썼다. 그러면 Host가 죽을 때마다 데몬 로그가 끊기는데, primary가 끝날 때도 Host가 끝나므로 드문 일이 아니었다. 그래서 데몬이 Host의 stdout·stderr를 물려받게 바꿨다. 그 파이프의 읽는 쪽은 앱이고, 준비 신호만 fd 3(`PICKY_AGENTD_READY_FD`)으로 Host에 간다. 앱은 Host가 바뀐 뒤에도 옛 파이프를 EOF까지 읽되, 옛 세대의 출력은 로그 파일에만 쓰고 준비 줄·주소 줄·오류 분류에는 넣지 않는다. primary가 끝나면 Host도 같은 종료 코드로 끝나서, 앱 런처의 재시작·백오프·실패 분류가 그대로 쓰인다. 앱 종료와 업데이트 재시작 때는 Host가 모든 데몬에 한꺼번에 신호를 보내고 1.5초 뒤 남은 것을 끝낸다. 앱이 Host에 주는 유예 2초 안이다. 같은 세션의 child를 다시 띄울 때는 이전 child가 끝나기를 기다린다. 전에는 끝나는 중인 child와 새 child가 잠깐 함께 떠 있을 수 있었다. child 상태 스냅샷 파일 대신 `Host/daemons.json`이 진단 번들에 들어간다.

  검증: Host 단위·종단 테스트(실제 mock 데몬으로 생성, 해제, Host `kill -9` 뒤 되찾기, 로그 유지, 시작 중 종료), `test:ci`, `PickyTests` 전체, 2a 시나리오 15개, 실제 런처로 Host → primary → child를 거치는 옵트인 통합 테스트(`TEST_RUNNER_PICKY_HOST_INTEGRATION=1`). 독립 리뷰가 찾은 일곱 가지(세대 사이 출력 섞임, stderr 오분류, 종료 대기, 오류 문장 해석, 진단, EOF 테스트, 종료 API 이름)는 커밋 전에 고쳤다.
- 순서 변경: 2c는 2d 다음에 한다. 2c의 "다시 켠 뒤 child Pickle의 follow-up을 자기 child에서 잇는다"는 Host가 그 follow-up을 받아야 할 수 있는데, 그건 클라이언트가 Host에 붙는 2d부터다. 2c를 먼저 하면 2d에서 지울 Swift 라우터에 같은 규칙을 한 번 더 구현해야 한다. 2b부터 Host가 child를 직접 띄우므로 세션의 주인은 Host의 목록으로 정해지고, 겹침이 2d의 이식을 어렵게 하지도 않는다.
- 2d-1 (`0b9af24ea`, `e990d3fc5`): Host에 세션 연결 지점을 두고 게이트웨이를 거기에 붙였다. Host의 루트 경로가 데몬 하나처럼 동작하고, 수명주기 프로토콜은 `/host`로 옮겼다. 데몬 주소를 받는 곳(게이트웨이의 주소 검사, 2f의 연결 파일, picky-debug)이 경로 처리 없이 Host 주소를 그대로 쓰게 하려는 선택이다. Host는 프로젝션을 접지 않고, 클라이언트 연결마다 데몬별 소켓을 하나씩 열어 프레임을 중계한다. 그래서 데몬이 한 구독자에게만 보내는 응답, 프로필별 이벤트, 되묻기가 Host가 뜻을 몰라도 그대로 동작한다. 세션의 주인은 Host가 띄운 child, 없으면 primary이고, 주인이 아닌 데몬의 프레임은 버린다. 클라이언트는 Host 프로세스마다 epoch 하나를 본다. 리비전은 주인 세그먼트마다 오프셋을 둬서 거꾸로 가지 않게 한다. 처음 구현은 세그먼트를 처음 볼 때 오프셋을 고정해서, primary → child → primary로 주인이 돌아오면 primary의 옛 오프셋을 다시 썼다. 그러면 리비전이 거꾸로 가고 Swift 리비전 커서는 그 스냅샷을 버린다. 커밋 전에 검토에서 찾아 고쳤다. 데몬의 bootstrap 완료는 그 데몬이 주인이고 같은 epoch에 보고한 세션만 지울 수 있다. 그래서 child가 해제된 세션을 모르는 primary가 그 세션을 지우지 못한다. 프로토콜에 세션 삭제 이벤트가 없어서, 나중에 목록이 줄면 Host가 클라이언트 연결을 4000으로 닫아 다시 bootstrap하게 한다. Host가 살아 있는 데몬 모두의 완료를 받지 못한 채 bootstrap을 마치면(재연결 중, 응답 없음, 종료), 완료 프레임에 `partial: true`를 싣고 클라이언트는 그 프레임으로 아무것도 지우지 않는다. 데몬은 bootstrap에 실패하면 연결을 끊는데, Host가 그렇게 하면 멈춘 데몬 하나 때문에 모든 클라이언트가 30초마다 전체 스냅샷을 다시 받게 된다. 클라이언트의 등록 ack는 primary의 ack로 정해서, 느린 child가 등록을 막지 못하게 했다. 되묻기 응답은 세션 id보다 요청 id로 먼저 보낸다. `completePickleHandoff`가 새 세션의 id를 싣기 때문이다. 2a 시나리오 15개를 TS Host 실행기로도 돌리고, child를 다시 띄우는 단계 두 개만 2d-2까지 건너뛴다.

  게이트웨이는 `hub.host { token, url? }`로 Host 주소만 받는다(허브 프로토콜 버전 2). 소유권 판단은 하지 않는다. 연결이 끊기거나 Host가 다시 뜨거나 앱이 사라져도 방의 내용을 지우지 않고, 폰에는 Mac 연결 안 됨이 보인다. 전에는 primary 연결이 끊기면 모든 세션을 지웠다. 지울 세션은 Host의 bootstrap 완료가 정한다. 소켓이 잠시 끊긴 child의 세션으로 가는 폰의 follow-up은 이제 primary에서 오류로 끝나지 않고 그 child에 닿는다. Host가 끝내 전달하지 못한 명령은 전처럼 폰에 Mac 연결 안 됨으로 보인다. 커밋 전 독립 리뷰가 찾은 두 가지, 일부 데몬만 답한 bootstrap이 살아 있는 세션을 지울 수 있던 문제와 Host 전달 오류가 폰에 "거부됨"으로 보이던 문제를 고쳤다. 알려진 한계도 하나 있다. primary가 모르는 해제된 child 세션은 새 게이트웨이나 다시 뜬 Host에 붙은 게이트웨이에서 앱을 다시 켤 때까지 보이지 않는다(2c에서 없앤다).

  2d-2에서 풀 것: `createEmptyPickleSession`에는 세션 id가 없어서(child가 자기 세션 id로 만든다) Host를 거치면 primary로 간다. 지금 앱과 개발용 대역 허브는 child에 직접 붙어 만든다. 앱이 Host에만 붙기 전에 Host가 보낼 곳을 알 수 있게 해야 한다. 플러그인과 OAuth 인증 재로드는 앱이 모든 데몬에 한꺼번에 보내고 응답 수를 센다. Host가 나눠 보내고 기다릴 응답 수를 알려 줘야 한다. 삭제한 세션은 Host 표에서 바로 빠져야 한다. 그러지 않으면 다음 bootstrap이 다른 클라이언트까지 4000으로 닫는다. 이 세 가지는 2d-2a에서 풀었다.

- 2d-2a (`16e252a7c`): Mac 앱을 Host에 붙이기 전에 Host 세션 연결 지점에 필요한 것을 채웠다. 앱은 아직 데몬에 직접 붙는다.
  - 2d-1 뒤 실사용 확인에서, 게이트웨이가 primary가 준비되기 전에 Host에 붙었다. Host는 등록을 14초 붙잡아 두었고, 게이트웨이는 10초 만에 명령 시간 초과로 다시 접속했다. 이제 Host는 primary가 준비될 때까지 접속을 HTTP 503으로 거절한다. 데몬이 준비 전에는 아예 듣지 않는 것과 같고, 두 클라이언트 모두 실패한 접속을 원래 하던 대로 다시 시도한다.
  - 세션 id를 싣지만 primary로 가야 하는 명령이 있다. `notifyMainOfPickleCompletion`은 child Pickle의 id를 싣고 메인 에이전트로 가고, CLI 진입 명령은 primary의 브리지가 처리한다. 세션 id가 있는 명령 모두를 주인 데몬과 primary 중 어디로 보낼지 `agentd/src/host/command-routing.ts`에 적었다. 표에 없는 명령은 타입 검사와 zod 스키마를 훑는 테스트에서 걸린다.
  - `createEmptyPickleSession`에 세션 id를 실을 수 있게 해서, Host가 그 child로 보낸다. child는 자기 id와 같은지 확인하고, primary는 클라이언트가 정한 id를 거절한다.
  - `reloadPlugins`와 `reloadPiAuthentication`은 모든 데몬에 보내고, Host가 `commandFanout { commandId, daemonCount }`로 답할 데몬 수를 먼저 알린다. 앱이 데몬마다 오는 답을 세기 때문이다.
  - 데몬이 `deleteSession`에 ack하면 Host는 그 세션을 표에서 지우고, 다른 클라이언트 연결을 4000으로 닫아 다시 bootstrap하게 한다.
  - 남은 빈틈 두 가지는 2d-2b에서 메운다. `asyncTaskCommand`는 세션 id를 명령 안쪽에 싣고, `createPickleFromHandoff`는 세션 id가 없다.

- 2d-2b-1 (`211fab83e`): 앱을 Host에 붙이기 전에 남은 라우팅 빈틈 두 가지를 메우고, 실제 Host로 지연을 다시 쟀다. 앱은 아직 데몬에 직접 붙는다.
  - `asyncTaskCommand`는 세션 id를 명령 안쪽(`command.sessionId`)에 싣는다. 라우팅 모듈에 안쪽 세션 id 목록을 두고, 스키마를 훑는 테스트가 목록에도 없고 "라우팅에 쓰지 않음"으로 검토되지도 않은 안쪽 `sessionId`·`piSessionId`를 찾으면 실패하게 했다.
  - `createPickleFromHandoff`도 `createEmptyPickleSession`처럼 Pickle의 세션 id를 실을 수 있다. child는 자기 id와 같은지 확인하고, primary는 클라이언트가 정한 id를 거절한다. id가 없으면 지금처럼 primary로 간다.
  - 실제 Host(mock 런타임, child 하나, 세션 20개)와 데몬 직접 구독을 세 번씩 비교했다. 초당 약 150 프레임에서 p99 증가는 0.83, 0.51, 0.53 ms였고, 같은 조건에서 직접 구독 두 개 사이의 차이(측정 잡음)는 0.14~0.17 ms였다. 초당 약 1,500 프레임에서는 0.1 ms 정도였다. 프레임 손실은 없었고, bootstrap은 2.4~3.2 ms 늘었다. 6.5의 2d 기준(실사용 최대 부하에서 p99 증가 5 ms 이하, 손실 없음)을 채운다. 모든 코어를 바쁘게 하면 p99가 6 ms까지 늘었는데, 6.2의 대역 relay에서도 같았다. Swift 쪽 디코딩과 렌더링은 이 측정에 들어 있지 않다.
- 2d-2b-2 (`e0897d269`): Mac 앱이 Host 연결 하나만 쓴다. 2d를 마쳤다. 6.5의 2d 기준인 지연(2d-2b-1), 앱의 데몬 연결 하나, 소유권 규칙 한 벌을 모두 채웠다.
  - Host가 앱이 늘 쓰던 17631을 맡고(`PICKY_AGENTD_PORT`, 테스트는 `PICKY_HOST_PORT`), primary는 무작위 포트를 쓴다. primary는 연결 파일에 자기 포트를 계속 쓰므로 CLI, `picky-debug`, Pi 핸드오프 확장, Edge TTS는 2f까지 primary에 직접 붙는다.
  - 라우터는 API를 그대로 두고 Host 클라이언트 하나만 쥔다. child 생성과 해제, follow-up 전 재생성, 해제 승인은 2c까지 `PickyAgentDaemonPool`을 거친다. 비동기 소유자 제어(정지, 보관, 삭제)는 클라이언트 객체 대신 소유자 식별값(child 세대와 생존 여부)을 비교한다.
  - Swift 소유권 원장과 그 테스트, Swift 시나리오 실행기를 지웠다. 시나리오는 TS Host 실행기가 돌리고, 그 실행기가 건너뛰는 child 재생성 경로 두 개는 Swift 라우터 테스트가 맡는다. 한 연결에서도 의미가 남는 완료 확인만 `PickyProjectionBootstrapTracker`에 남겼다.
  - 독립 리뷰에서 막아야 할 결함은 없었다. child가 끝난 순간과 앱이 그 사실을 아는 순간 사이에 온 follow-up은 child 종료 안내 대신 primary로 간다. primary가 그 세션을 모르면 오류가 나고, 알면 primary가 실행한다(앱을 다시 켰을 때의 2a 시나리오와 같은 동작). 재생성 판단을 Host로 옮기는 2c에서 이 틈이 없어지므로, Swift에 임시 처리를 넣지 않고 2c 통과 기준에 넣었다.
  - Host가 다른 클라이언트의 bootstrap에서 사라진 세션을 알게 되면 앱 연결도 4000으로 끊긴다. 세션 VM의 `lastError`를 그리는 HUD 뷰가 없어서 화면에는 드러나지 않지만, 그 순간 진행 중이던 요청은 실패하고 앱은 전체 bootstrap을 다시 한다. 지금은 CLI가 primary에 직접 붙어서 드물다. CLI 삭제가 Host를 거치는 2f에서는 삭제마다 생기므로 2f 범위에 넣었다.
  - 2d-2b-1 직후 Linux 컨테이너에서 Host를 포함한 agentd 타입체크와 `test:ci`가 통과했다. 실제 프로세스를 띄우는 종단 테스트 4개(`host-e2e`, `session-endpoint-e2e`, 게이트웨이 2개)도 들어 있어, Host의 `ps` 확인, 신호, fd 3 준비 신호가 Linux에서도 돈다.
  - 검증: agentd `test:ci`(2,545개와 481개), Host·게이트웨이·원격·프로토콜 묶음(682개), `PickyTests` 전체(3,536개), 실제 런처·라우터·풀로 실제 Host에서 Pickle 생성, follow-up, 해제, 종료까지 하는 opt-in 통합 테스트. 아키텍처 가드의 라우터 줄 수 상한은 실측값 1,219줄로 낮췄다.
  - 2단계 종료 기준(3장) 다섯 가지 가운데 소유권 규칙 한 벌과 앱이 Host에만 붙는 것, 두 가지를 채웠다.
  - 이 커밋에서 Swift 앱 코드는 175줄, 테스트는 840줄 줄었다. 2단계 커밋 전체로 보면 Swift 앱 코드 순증가가 752줄(2d-2a까지)에서 578줄로 줄었다. 남은 증가분은 대부분 Host 연결용 새 파일이고, 2c에서 풀과 라우터의 child 로직이 빠지면서 더 줄어야 한다.
- 2d 실사용 확인 (2026-10-21, 사용자가 `e0897d269` 빌드로 재시작한 뒤): 실제 앱에서 Host가 17631을, primary가 무작위 포트를 쓰고 게이트웨이가 Host에 붙은 것을 확인했다.
  - CLI와 디버그 도구로 primary가 Host를 거쳐 앱에 되묻는 경로를 돌렸다. 목록 질의, Pickle 생성·follow-up·이름 바꾸기·보관·복원·중단·알림 설정이 모두 앱 독에 맞게 반영됐다. 앱 입력에서 보낸 메인 대화와 Edge TTS(연결 파일의 primary 주소)도 정상이었다.
  - 사용자가 HUD에서 만든 빈 Pickle로 child 경로를 확인했다. Host가 child를 띄웠고, 앱의 생성 명령과 CLI follow-up이 Host를 거쳐 그 child에 갔다. 보관하자 child가 1초 안에 해제됐다.
  - 재시작 전 child가 실행하던 Pickle에 재시작 후 보낸 follow-up은 primary가 이어서 실행했다(2a 시나리오). 2c에서 child를 다시 띄워 잇게 바뀐다.
  - 해제된 child Pickle의 복원이 실패하는 기존 버그를 찾았다. 0.18.2에도 들어 있다. 다시 띄운 child가 세션을 불러오며 제목을 저장할 때 런타임이 없어 비동기 작업 요약이 `reconciling`으로 바뀌었고, 그 바람에 해제 근거가 깨져 복원이 거절됐다. `c0bcd1943`에서 런타임 없는 저장이 해제 근거를 건드리지 않으면 요약을 그대로 두게 고쳤다. 그래도 복원이 실패하면 그 복원을 위해 띄운 child가 남는데, 이 처리는 재생성 판단이 Host로 옮겨 가는 2c 통과 기준에 넣었다.
  - 체크포인트(6.7 중간 회고): main을 push하고 `0.18.3-beta.1`을 내서 하루 쓴 뒤 2c로 넘어간다.
- 베타 뒤 재실행 검증 (2026-10-21, 빌드 2330과 2331): `0.18.3-beta.1`(빌드 2330, `3e5a15827`)을 게시했고, 같은 커밋이 다른 세션에서 정식 `0.18.3`으로 나갔다. 사용자가 두 번 재실행해 실제 앱에서 확인했다.
  - 보관 → 재실행 → 복원: `c0bcd1943` 뒤로는 primary가 불러올 때 제목을 저장하지 않아 해제 근거가 남았고, 복원 뒤 follow-up에 답했다.
  - 복원은 됐는데 CLI `pickle-unarchive`가 `archive_projection_owner_changed`로 실패를 보고하는 기존 문제(9월 `a4bab795b`부터)를 찾아 `56a77d9c1`에서 고쳤다. 복원 전의 런타임 없는 상태가 아니라 복원 직후의 상태와 비교한다. 빌드 2331에서 수정 전에 실패하던 두 경우(재실행 뒤 primary가 맡은 보관 Pickle, 같은 실행에서 해제된 child Pickle)가 모두 exit 0으로 끝났다. HUD 복원 버튼은 이 확인을 거치지 않아 영향이 없었다.
  - 메인 에이전트 핸드오프로 만든 child, 다시 띄운 2세대 child의 질문 폼(답이 Host를 거쳐 그 child에 도착), 이름 바꾸기(child가 살아 있을 때와 해제 뒤), 정상 종료 정리, 시동 중 HUD 표시를 확인했다. 사용자가 보관함을 모두 지웠을 때 삭제 65건이 7 ms 안에 Host를 거쳐 모두 승인됐고, 게이트웨이는 한 번 끊겼다가 0.8초 뒤 다시 붙었다.
  - 같은 실행 안에서 child가 만들고 해제된 Pickle을 영구 삭제하면, primary는 그 세션을 몰라 삭제를 건너뛰고도 승인한다(`deleteSession skipped: unknown session`, 5월 `36bc56d9d`부터). child 쪽 파일이 남아 다음 재실행 때 보관함에 다시 나타난다. 남아 있는 로그에서는 테스트 Pickle 한 건에서만 일어났다. 2c에서 Host가 해제된 child의 세션을 primary에 넘기면 구조적으로 없어지므로 2c 통과 기준에 넣었다.
  - 확인하지 못한 것: 앱 강제 종료 뒤 Host 종료, 0.18.2-beta.1에서 Sparkle로 업데이트한 뒤 첫 실행, HUD 입력창과 멈춤·실행 중 보관, child가 떠 있을 때 플러그인 재로드, 폰, 음성.
- 2c 착수 (2026-10-21): 사용자가 베타를 하루 쓰는 체크포인트를 건너뛰고 바로 2c로 가기로 했다. 삭제 누락도 2c에서 고친다. 읽기 전용 조사 둘(agentd·Host, Swift 앱)로 지금 코드를 정리하고, 6.5에 "2c 설계"를 적었다. 반대 검토가 막는 결함 셋(기록 명령인 비동기 제어 조회가 런타임을 붙임, 복원하려고 다시 띄운 child가 예전 해제 요청에 끝남, 넘기기 판단이 클라이언트 연결마다 생김)과 작은 결함 열둘을 찾았고, 모두 설계에 반영했다. 하위 단계는 넷(2c-1, 2c-2a, 2c-2b, 2c-3)으로 나눴다.
- 2c-1 (`6e5c77519`): child가 스스로 해제한다. `commitRuntimeRelease`는 해제 토큰과 승인한 데몬·런타임 id를 싣는다. child는 저장된 승인과 자기 자신이 모두 맞고 정지 조건이 그대로일 때만 한 차례 안에서 받아들이고, 세션 쓰기 체인을 비운 뒤 답하고 끝난다. 그래서 복원하려고 다시 띄운 child는 같은 토큰을 가진 예전 요청에 끝나지 않는다. Host는 child가 끝난 뒤에 그 답을 전한다. 모든 데몬 종료 경로가 1초 안에서 쓰기를 먼저 비운다(위험 3).
  - 앱은 풀의 24가지 비교 대신 이 명령을 쓰고, 풀은 593줄에서 511줄이 됐다.
  - 리뷰 지적 7건을 반영했다. 해제 명령은 child를 다시 띄우지 않고, child의 확인을 통과한 뒤 실패하면 남은 승인을 비운다. primary는 메인 Task를 닫기 전에 쓰기부터 비운다. 줄 수 상한을 피하려고 줄을 합치는 대신 Pi OAuth 모델을 별도 파일로 옮겨 `PickyAgentProtocol.swift`를 1,325줄에서 1,288줄로 줄이고 상한도 낮췄다.
  - `prepareRuntimeRelease`의 `childGeneration`은 이제 쓰는 곳이 없다. 저장된 값은 해석하지 않고, 2c-3에서 필드를 정리한다.
  - 검증: 해제 직전에 쓴 내용이 파일에 남는지 실제 프로세스로 확인했다(장벽을 빼면 실패한다). agentd `test:ci`(2,576개와 481개), `PickyTests` 전체(3,542개)가 통과했다.
- 2c-2a (`37555fe03`): child를 언제 다시 띄울지 Host가 정한다. Host 전체에서 하나뿐인 세션별 상태기(`host/child-lifecycle.ts`)가, 이번 앱 실행에서 띄운 child의 세션에 소유자 명령이 오면 child를 다시 띄운다. 도구 기록 읽기, 삭제, 해제 확정은 예외다. 앱이 하던 규칙 그대로다. 여러 클라이언트가 동시에 보내도 child는 한 번만 뜬다. 명령은 child가 그 세션을 처음 보고할 때까지 붙잡는다(35초 한도). child가 끝난 직후 온 명령은 primary가 아니라 다시 띄운 child로 간다.
  - 앱 라우터의 다시 띄우기와 부팅 대기열을 지워 라우터가 1,218줄에서 998줄이 됐다. 비동기 제어는 소유자를 데몬 인스턴스 id로 비교하고, 복원이 실패하면 그때 띄운 child를 다시 해제한다. 오프라인 이름 바꾸기는 child가 떠 있어 Host가 거절하면 소유자 경로로 다시 보낸다.
  - 리뷰가 찾은 회귀 셋을 고쳤다. 다시 띄울 때 작업 폴더는 세션 파일에서 읽어, 폴더를 옮긴 Pickle이 지워진 옛 폴더에서 뜨지 않는다. child는 보관 Pickle 자동 삭제를 하지 않아, 오래된 설정 값으로 다시 뜬 child가 보관 기록을 지우지 않는다. 이번 실행은 앱 pid 대신 실행마다 만드는 id로 구분한다.
  - 의도한 차이: 삭제는 소유자가 바뀌었는지 확인하지 않는다(확인하려면 child를 띄워야 한다). `childGeneration`은 2c-3까지 0을 보낸다.
  - 검증: 실제 프로세스 테스트(해제 뒤 follow-up이 2세대 child로 감, SIGKILL 직후 follow-up이 primary가 아닌 새 child로 감, 두 클라이언트가 동시에 보내도 한 번만 띄움), 다시 띄우기 둘을 포함한 시나리오 17개, agentd `test:ci`(2,607개와 481개), `PickyTests` 전체(3,535개), 실제 런처로 생성·해제·다시 띄우기를 거치는 통합 테스트가 통과했다.
- 2c-2a 실사용 확인 (2026-10-21, 빌드 2337): 메인 에이전트로 만든 child를 보관하자 `commitRuntimeRelease`를 받은 child가 0.5초 뒤 스스로 끝났고, 앱의 응답은 그 뒤에 나갔다. CLI 복원은 exit 0으로 끝났고 Host가 2세대 child를 띄워 이어 말하기에 답했다. 지난 실행의 child Pickle은 child 없이 primary가 복원하고 답했다(2c-2b까지 유지). Host 기록에는 이번 실행 id만 남았다. 지난 실행에서 지운 테스트 Pickle은 예상대로 다시 나타났다(삭제 누락).
  - 2c-2b 분할을 다시 정했다. 처음 나눈 2c-2b-1은 지난 실행의 child Pickle까지 맡아 두면서 기록 명령도 child를 띄우게 했다. 앱은 카드를 보기만 해도 읽음 표시, slash 목록, git 요약 같은 소유자 명령을 보내므로, 그 커밋에서는 재실행 뒤 오래된 Pickle 카드를 볼 때마다 child가 뜬다. 맡아 두기와 명령 분류는 함께 들어가야 해서, 매 커밋이 지금보다 나빠지지 않게 셋(제자리에 쓰기, 이번 실행 child의 맡아 두기, 지난 실행 child의 맡아 두기)으로 나눴다.
- 2c-2b-1 (`be7b32014`): primary가 child 세션을 그 child의 파일에 쓰고 flat 사본을 만들지 않는다. 라우팅은 그대로라, 지난 실행의 child Pickle은 여전히 primary가 실행하되 이제 제자리에 쓴다. 처음 켤 때 남은 사본 쌍을 한 번 정리한다. 해제 근거가 온전한 쪽, 그다음 새로운 쪽이 이기고, 진 쪽은 `backups/sessions-pre-2c-<날짜>/`로 옮긴다. 그 Pickle을 지우면 백업도 지우고, 백업 폴더는 30일 뒤 정리한다.
  - 리뷰가 확인한 P1: 앱 실행 중 primary만 다시 뜨면(알려진 데몬 크래시) 새 primary가 살아 있는 child의 세션을 읽어 막힘 상태를 그 child의 파일에 덮어쓸 수 있었다. 설계 11번의 이 부분을 당겨, Host가 살아 있는 child의 세션 id를 `PICKY_AGENTD_LIVE_CHILD_SESSION_IDS`로 넘기고 primary는 그 세션을 읽지도 정리하지도 않는다. Host는 primary가 세션을 다 읽을 때까지 child를 띄우지 않는다.
  - 그 보류를 worker는 8초로 묶었는데, 이 Mac에서 primary 준비는 11.6~14.4초라 앱을 켠 직후 Pickle을 만들면 실패했을 것이다. 요청마다 30초 기한 하나를 보류와 child 시작이 나눠 쓰게 바꿨다. 앱의 40초보다 항상 먼저 끝나고, 보통의 시작에서는 성공한다.
  - 검증: 저장 위치, 정리 규칙, 중단 뒤 복구, 백업 정리, 살아 있는 child 건너뛰기, 생성 보류 테스트와, 실제 primary 프로세스가 살아 있는 child의 파일을 건드리지 않고 사본 쌍을 정리하는 e2e. 제자리 쓰기나 건너뛰기를 빼면 실패한다. agentd `test:ci`(2,636개와 483개)가 통과했다.
- 2c-2b-2 명세 반대 검토 (2026-10-21): 처음 명세는 child가 끝나면 primary가 세션을 읽어 맡고, 다시 띄울 때 잊게 했다. 반대 검토가 막는 결함 넷을 찾았다. 넘기는 도중의 기록 명령(비동기 제어 조회)이 primary에 닿아 복원이 실패하고 방금 띄운 child를 다시 해제한다. 넘기는 순간에 primary가 다시 뜨면 그 세션이 평범한 세션으로 읽혀 primary가 child의 Pi 세션을 붙인다(주인 둘). 넘기는 동안 카드를 지키는 장치가 없다. 해제가 끝난 보관 세션에 복구를 잘못 적용하면 복원이 거절된다. 그래서 설계 2·3을 쓰기 임대로 바꿨다. primary는 child 세션을 잊지 않고 기억·보고하되 런타임은 붙이지 않고, 넘길 때는 쓰기 권한만 옮긴다. 이 방식은 지난 실행의 child Pickle에도 같은 규칙이 필요해 2c-2b-2와 2c-2b-3을 합쳤다. 예약 메시지를 깨우는 장치는 만들지 않고 알려진 한계로 뒀다.
- 2c-2b-2 (`b071b6aa5`): child 세션은 child 데몬에서만 실행되고, 쓰기 권한은 데몬 하나만 갖는다. primary는 실행 중인 child의 세션을 뺀 모든 child 세션을 기억하고 보고하되 런타임은 붙이지 않는다. Host는 child를 띄우기 전에 권한을 거두고, child 프로세스가 끝난 뒤 돌려준다. 명령 분류는 `host/command-classes.ts`가 정본이다. 런타임 명령은 지난 실행의 Pickle에도 child를 띄우고, 기록 명령은 권한을 가진 데몬이 처리하며 넘기는 동안 기다린다. 그래서 카드를 보기만 해서는 child가 뜨지 않는다.
  - 넘기는 동안 Host가 세션을 고정해 카드가 사라지지 않고, 완료 대기는 새 보유자에게 다시 보낸다. 보류 한도는 권한 거두기 5초와 시작 30초를 더해 40초로, 앱의 follow-up 확인 창 45초 안에 든다. Host가 다시 뜨면 primary에 거둔 세션을 물어 살아 있는 child가 없는 것을 돌려준다.
  - 리뷰 P1 둘을 고쳤다. 돌려받을 때 읽을 수 없는 파일을 "지워진 세션"으로 보고 폴더와 백업을 지우던 경로는 격리 사본을 남기게 했다. Host가 권한을 거둔 뒤 child가 뜨기 전에 죽으면 권한이 영영 돌아오지 않던 경로는 위의 조회와 끝없는 재시도로 막았다. 실행 중이 아닌 추적 Pickle을 멈추면 앱이 30초를 기다리다 실패하던 것은, 앱이 런타임이 없으면 멈춤을 보내지 않고 바로 끝내게 했다.
  - 사용자에게 보이는 변화: 지난 실행의 child Pickle에 이어 말하면 primary가 아니라 child가 뜬다. child가 죽으면 권한이 돌아오는 즉시 카드가 막힘과 안내로 바뀐다. child가 떠 있지 않은 Pickle의 예약 메시지는 다음 런타임 명령까지 발화하지 않는다(알려진 한계). 실행 중인 child의 Pickle도 복제할 수 있게 됐다.
  - 검증: primary, Host, 권한 클라이언트 테스트와 실제 프로세스 테스트(지난 실행 세션에 child가 뜸, 기록 명령은 child를 띄우지 않음, 지운 Pickle의 폴더가 사라짐, 앱식 복원이 새 child의 소유자를 읽음, Host를 죽여도 거둔 권한이 돌아옴), 가드마다 대조 실행. agentd `test:ci`(2,755개와 483개), `PickyTests` 전체(3,535개, 멈춤 처리 변경 전)와 그 뒤 라우터 스위트(108개)가 통과했다.
- 2c-2b-2 실사용 확인 (2026-10-22, 빌드 2343·2345): 재실행 뒤 Pickle 27개 중 19개가 막힘으로 보였다. 모두 끝난 child Pickle이었고, 답과 기록은 남아 있었다. primary는 시작할 때 추적 세션을 일단 막힘으로 바꾸고 런타임을 다시 붙여 되돌렸는데, 2c-2b-2가 child 세션에 런타임 붙이기를 막자 되돌릴 쪽이 없어졌다. 작업이 실제로 끊긴 경우에만 막힘으로 표시하게 고쳤다(`03f8b1ffb`). 빌드 2345에서 막힘 0개를 확인했다.
  - Host가 다시 띄운 child에 보낸 첫 메시지가 "Async input admission is fenced"로 거절됐다. child는 준비를 알린 뒤 시작 시 입력 재개를 뒤에서 돌리는데, Host는 준비 직후(42~316 ms) 메시지를 넘긴다. 입력이 데몬 자신의 재개 작업을 기다리게 했다(`e90acb129`, 재시작 뒤 실사용 확인 전).
  - Pickle 셸에서 돌린 `test:ci`에서 실제 프로세스 테스트 8개가 실패했다. Host가 자기를 띄운 셸의 `PICKY_AGENTD_MODE=child`를 primary에 그대로 넘겼다. 이제 Host가 primary의 역할을 직접 정한다(`8cc907a0c`). Mac 앱이 아닌 셸이 Host를 띄울 때도 필요한 일이다.
  - 셋 모두 지운 코드나 다른 쪽이 우연히 덮어 주던 가정에서 나왔다(primary의 런타임 다시 붙이기, primary가 시작할 때 미리 입력을 열어 두던 순서, 앱의 환경 정리). 2c-3 명세의 반대 검토에 이 유형을 먼저 찾게 했다.
- 2c-3 (`558fbee49`~`884d19ec1`, 커밋 8개): Swift에 남은 child 상태를 지웠다. 읽기 전용 조사로 남은 조각을 분류하고, 반대 검토를 거친 명세로 진행했다. 반대 검토가 막는 결함 둘을 찾았다(아래 풀과 `childGeneration` 항목).
  - 이름 바꾸기 경로가 하나다. 앱은 언제나 `renameSession`(`--self`면 caller context 포함)을 Host로 보내고, Host는 쓰기 권한을 가진 데몬에 넘기며, 그 데몬이 live 경로와 저장 경로를 고른다. 앱의 child 판정(`liveChildClient`, `isChildOwnedSession`, `requireNoChildRuntime`, 프로세스 종료 대기)과 `renameStoredPickle` 명령을 지웠다. 세션 작업 게이트와 결과를 모르는 이름 바꾸기의 잠금(위험 4)은 모든 이름 바꾸기에 그대로 두고, 작업 이름만 `offlineRename`에서 `rename`으로 바꿨다. 복원·해제·삭제 중 거절(`blocksInput`)은 child 상태가 아니라 비동기 제어 규칙이라 남겼다.
  - 그 전에, child가 런타임 없이 자기 세션의 이름을 바꾸면 파일을 기준으로 메모리를 덮어쓰던 문제를 고쳤다(`b8c06d055`).
  - `releaseChild`는 언제나 풀을 거쳐 Host에 묻는다. 전에는 앱이 이번 실행에서 띄우지 않은 child(예: 지난 실행 Pickle에 Host가 다시 띄운 child)에는 보관·삭제 때 해제를 요청하지 않았다.
  - 플러그인 재로드는 Host가 알려 준 데몬 수를 받은 뒤에만 끝난다(`4c42bc841`). 라우터가 풀 기록으로 세던 수(`broadcastTargetCount`)는 지웠다.
  - 풀에는 앱이 직접 띄우는 child(수동 Pickle, 핸드오프)의 기록만 남았다. 죽은 child를 지우는 처리와 Host 재연결 뒤 대조는 남겼다. 처음 명세는 이것까지 지워, 그 세션에 다시 띄우기가 앱을 끌 때까지 `duplicateSessionId`로 막힐 뻔했다. 풀의 `activeChildSessionIds`와 `PickyChildDaemonExit`의 종료 코드 필드는 이제 테스트만 읽는다. 풀은 생성이 Host로 가는 2f에서 함께 지운다. 라우터는 Host 연결 하나를 감싼 클라이언트로 남았다(940줄). 2단계 종료 기준의 "풀·라우터가 빠진다"는 2f 뒤에 다시 본다.
  - `childGeneration`을 지웠다. 이 값은 해제 근거(`asyncControl.releasePrepared`)와 비동기 제어 기록(`asyncControlJournal`)에 저장되어 있어, 읽을 때 마이그레이션으로 벗긴다. 실제 세션 파일 36개 중 해제 근거에 6개, 기록에 7개가 있었다. 처음 명세는 해제 근거만 벗겨 7개가 다음 실행 때 격리될 뻔했다. 디스크의 세션 파일을 읽는 모든 경로를 같은 마이그레이션 함수로 모았다. Hub 통계는 마이그레이션 없이 읽고 있었다(`ab452921e`). 실제 세션 폴더의 사본에서 36개를 모두 읽었고 새 격리 파일은 없었다. 구버전 앱은 새 파일을 읽지 못한다(downgrade는 보장하지 않는다).
  - 사용자에게 보이는 변화: CLI의 작업 중 오류가 `(offlineRename)` 대신 `(rename)`으로 나온다. `--self` 이름 바꾸기도 같은 세션의 생성·삭제·미확정 이름 바꾸기 중에는 `sessionOperationBusy`를 받는다. 비동기 복원·해제·삭제 중에도 `picky whoami`가 거절되지 않는다. 지난 실행 Pickle의 child도 보관·삭제 때 끝난다.
  - 알려진 한계: child가 뜨는 중에 온 이름 바꾸기는 Host가 최대 40초 붙잡는다. 앱은 4초 뒤 결과 미확정으로 보고하고, Host가 답할 때까지 그 세션의 생성·삭제·이름 바꾸기를 막는다. 느린 child 시작은 실측하지 않았다. child 폴더의 세션 파일은 다음 저장 전까지 읽을 때마다 메모리에서만 벗긴다.
  - 검증: 새 테스트는 모두 변경 전 코드에서 실패했다. agentd `test:ci`(2,764개와 483개), `PickyTests` 전체(3,535개), 실제 Host 통합 테스트, 아키텍처 가드가 통과했다. 라우터 줄 수 상한은 999에서 941로 낮췄다. 커밋 리뷰는 막는 결함 없이 지운 확인을 전제로 쓴 주석 하나를 고치게 했다.
- 2e (`5ad528d14`~`4aca96e17`, 커밋 8개): 독 레이아웃(그룹, 순서, 색, 펼침 기본값)과 최근·고정 폴더의 원본이 Host로 옮겨 갔다. `<app support>/Host/dock-layout.json`과 `pickle-folders.json`에 저장한다. 조사 하나, 명세 반대 검토 하나, 커밋 리뷰 하나를 거쳤다.
  - 사용자 결정 두 가지(2026-10-22). 레이아웃 규칙은 Host에만 둔다. 앱은 변경 요청을 보내고 Host가 돌려준 스냅샷으로 그린다. 보관했다 복원한 최상위 Pickle은 보관 전 자리로 돌아온다.
  - Swift의 레이아웃 컨트롤러(301줄)와 모델 변경 함수가 빠졌다. Swift에 남은 배치 코드는 드래그 미리보기와 아직 Host에 반영되지 않은 그룹 지정의 표시뿐이다. 둘 다 표시용이며, Swift와 TS가 함께 읽는 이동 fixture(`contracts/dock-layout/moves/`)로 Host 결과와 같게 묶었다. 이동 요청은 인덱스가 아니라 이웃 항목 id(앵커)로 보낸다. 그 사이 Host가 레이아웃을 바꿔도 놓은 자리가 어긋나지 않는다.
  - Host는 어떤 클라이언트가 세션 프레임을 처음 받을 때 그 세션을 맨 아래에 붙이고, 존재하는 세션은 늘 레이아웃에 둔다. 레이아웃에서 빼는 경우는 두 가지다. 삭제 확인이 왔을 때, 그리고 완전한 뷰에 그 세션이 없을 때다. 완전한 뷰는 지금 살아 있는 모든 데몬이 Host 시작 뒤 완전한 bootstrap을 마쳤고, 넘기는 중인 세션이 없고, Host 재시작 뒤 맡긴 세션 돌려받기가 시작된 상태를 말한다. 보관된 세션도 데몬 목록에 남으므로 자리를 지킨다. 실제 프로세스 e2e가 이를 확인한다. 그룹 삭제는 언제나 멤버를 그룹 자리에 남기고, "그룹 삭제와 보관"은 멤버를 보관한 뒤 그룹을 지운다.
  - 처음 켤 때 한 번 seed한다. Host에 레이아웃이 없으면 앱은 `settings.json` 사본을 보여 주고, 첫 bootstrap이 끝나면 사본과 이전 입력을 Host에 넘긴다. 이전 입력은 펼침 이전, 그룹 이전의 수동 순서, 사본에 없는 세션을 생성 순으로 붙일 순서다. `settings.json`의 네 키는 2단계 동안 쓰기 전용 미러로 남긴다. 키를 지우고 `SETTINGS_KEY_BASELINE_SIZE`를 낮추는 일은 베타를 거친 뒤에 한다.
  - 드롭하면 Host의 응답이 올 때까지 미리보기를 유지한다. 다른 스냅샷이 먼저 와도 이전 순서가 한 프레임도 보이지 않는다. 오류가 오거나 2초가 지나면 Host의 최신 스냅샷으로 돌아간다. 연달아 보낸 요청은 보낸 순서대로 적용된다(`c7bbf9cb4`, 첫 전체 테스트에서 메뉴 동작 순서가 뒤바뀌는 것을 찾았다).
  - 폴더도 같은 방식이다. Hub 설정 화면이 목록을 직접 저장하던 경로를 Host 요청으로 바꿨다. 앱이 새로 넣는 폴더(기록, 고정)는 사본과 같은 방식으로 정규화한다.
  - 리뷰가 찾은 것. 명세 반대 검토는 Hub의 직접 쓰기, 그룹 지정 처리가 지울 reconcile에서만 실행되던 문제, 앵커 방향, 드롭 직후 미리보기 해제, 숨은 첫 항목, seed 순서를 찾았다. 2e-1b를 읽고 Host 쪽 구멍 둘을 더 찾았다. Host 재시작 직후 맡긴 세션이 잘못 빠질 수 있었고, 그룹 보관으로 빠진 멤버는 복원해도 레이아웃에 돌아오지 못했다. 커밋 리뷰는 CLI 그룹 명령의 응답 대기(5초)가 데몬의 앱 대기(5초)와 같은 것, `/private` 경로 중복, 숨은 항목을 무시하는 기본값을 찾았고, `4aca96e17`에서 고쳤다.
  - 사용자에게 보이는 변화: 그룹째 보관한 Pickle을 복원하면 그룹이 있던 자리로 돌아온다. seed하는 실행과 Host가 끊긴 동안에는 독과 폴더를 바꿀 수 없다. 드롭은 원래 자리로 돌아가고, CLI 그룹 명령은 기존의 사용 불가 오류로 끝난다. 그룹을 지정해 만든 Pickle은 처음부터 그 그룹에 그려진다.
  - 알려진 한계: 독 변경이 거절되면 로그에만 남는다. 폴더는 오류를 보여 준다. 알림을 더할지는 UX 문구와 함께 따로 정한다. primary만 죽었다 다시 뜬 실행에서 보관 자동 삭제로 지워진 세션 id는 다음 실행까지 레이아웃에 보이지 않게 남는다. 잠시 읽을 수 없던 세션 파일은 전처럼 자리와 그룹을 잃는다. 아직 없는 그룹 이름으로 지정한 Pickle은 그룹이 생기기 전까지 잠깐 맨 아래에 보일 수 있다.
  - 검증: `PickyTests` 전체(3,564개), agentd `test:ci`(2,911개와 483개), 아키텍처 가드. 드래그 미리보기를 끄면 드롭 테스트가 실패하고, 수정 전 코드에서 리뷰 수정 테스트가 실패하는 것을 확인했다. 실제 앱의 첫 seed는 재시작 뒤 백업과 비교해 확인한다.
  - 크기: 2e에서 Swift 앱 코드는 1,231줄 늘고 1,025줄 줄어 206줄 늘었고, Host는 약 1,500줄 늘었다(테스트 제외 약 5,390줄). 규칙은 Swift에서 빠졌지만 연결 코드가 생겼다. 약 150줄은 미러와 seed에만 쓰여 `settings.json` 키를 지울 때 함께 지운다. 약 420줄(Host 연결, 프로토콜 모델, 앵커 변환)은 어느 클라이언트에나 필요한 연결 코드다. 코디네이터에서 그룹 지정 대기를 맡은 맵 셋은 seed 경로를 지울 때 하나로 줄인다. 위 표의 다섯 파일은 2e에서 바뀌지 않았다.
  - 2단계 종료 기준 가운데 `manageGroups` 기준선 제거는 2f에 남는다. CLI 그룹 명령이 아직 앱을 거치기 때문이다.
- 2e 실사용 확인 (2026-10-22, 빌드 2367): 처음 켰을 때의 seed가 직전에 떠 둔 백업과 같았다. 순서, 그룹 8개의 이름·색·접힘, 멤버 순서가 모두 같았고, 백업 뒤에 만든 Pickle은 사본대로 그룹 안에 들어갔으며, 사본이 빼 두었던 보관된 최상위 Pickle 3개는 맨 아래에 붙었다. 폴더 목록과 `settings.json` 미러도 Host 값과 같았다. 사용자가 드래그, 그룹 이름·색 바꾸기와 해제, 최상위 Pickle을 보관했다 복원하면 제자리로 오는지, Hub에서 고정 폴더 해제, 이름 바꾸기 세 경로(HUD 제목, `/name`, CLI)를 확인했다. 재시작 직후 끝난 Pickle에 보낸 첫 메시지도 거절되지 않았다(`e90acb129`).
  - 2c-1의 회귀를 하나 찾았다. child 없이 primary가 실행하는 비동기 추적 Pickle을 보관하면 primary가 해제 확정을 거절한다. 화면에는 드러나지 않지만 앱은 해제가 끝나지 않은 것으로 들고 있어서, 복원하거나 앱을 다시 켤 때까지 그 Pickle의 이름 바꾸기를 거절한다. 2c-1 전에는 풀의 해제 판정이 child 없는 Pickle을 건너뛰었는데, `commitRuntimeRelease`로 바꾸면서 그 건너뛰기가 빠졌다. 지운 코드가 덮어 주던 가정이라는 점에서 2c의 회귀들과 같은 유형이다.
  - 고치는 방법은 둘이다. primary가 여기서는 해제하지 않는다고 알리고 앱이 2c-1 전처럼 건너뛰는 방법은 작다. primary도 해제 확정을 받아 자기 안의 런타임을 정리하는 방법은 더 크지만, Pickle이 어디서 돌든 해제의 뜻이 같아지고 보관된 Pickle의 메모리도 풀린다. CLI Pickle을 계속 primary에서 돌릴지에 따라 답이 달라지므로 2f 설계에서 함께 정하기로 했다(사용자 결정).
  - 실패한 명령 가운데 멈춘 primary Pickle의 모델 목록 조회(`listSessionRuntimeOptions`, "Runtime session is not attached")는 10월 19일 로그에도 있던 예전 동작이다.
- 2f Phase 1 (`7e978888e`, `2dc360b30`, `91de4713d`, 2026-10-22): 2f를 세 묶음으로 나눴다. Phase 1은 2c-1 회귀 수정, child 실행 값, 삭제 알림이다.
  - 사용자 결정 두 가지(2026-10-22). 새 Pickle은 어디서 만들든 자기 child를 갖는다(HUD, 폰, 메인 에이전트 위임, `picky pickle-create`, Pi 핸드오프, 복제). 지금 primary에서 도는 기존 Pickle 8개는 그대로 두므로 primary의 Pickle resume 경로는 남는다(알려진 한계). 2c-1 회귀는 두 방법 가운데 작은 쪽으로 고친다.
  - `7e978888e`: 비동기 제어 컨텍스트에 `releasesRuntime`을 더했다. 자기 세션을 가진 child만 true다. false면 앱은 2c-1 전처럼 해제 준비와 확정을 보내지 않고 해제된 것으로 끝낸다.
  - `2dc360b30`: Host가 child 실행 값을 스스로 읽는다. Pi 폴더와 바이너리는 자기 실행 환경에서, 새 Pickle의 모델과 사고 수준은 primary의 코어 설정에서 읽는다. 이 값을 위해 Host는 primary에 계속 붙어 있는 연결을 하나 두고, 새 Pickle을 띄우기 직전에 한 번 더 묻는다(최대 1초). 다시 띄우는 child는 Pi 세션의 값을 쓰고, child의 보관 Pickle 자동 삭제는 늘 꺼져 있다. `spawnPickleDaemon`에는 세션 id와 폴더만 남았고 Swift의 실행 값 조립이 빠졌다.
  - `91de4713d`: 한 클라이언트가 세션을 지우면 Host가 다른 클라이언트 연결을 4000으로 끊지 않고 `sessionProjectionRemoved`로 알린다. Host는 지운 id를 최대 1,024개 기억해, 이미 오던 프레임이 지운 카드를 되살리지 못하게 한다(명세 반대 검토가 찾은 경우).
  - 같은 날 고친 회귀 두 개. child가 실행하는 Pickle에서 `picky whoami`와 `--self`가 실패했다. CLI 호출자 확인이 늘 primary로 갔기 때문이다(`43a5aa73f`). 앱이 child에 직접 붙던 2d 전에는 드러나지 않던 가정이다. 멈춘 직후 보낸 메시지가 `fenced` 오류로 거절되던 문제는, 입력이 그 멈춤이 끝나기를 기다렸다 들어가게 고쳤다(`113c5564e`).
  - 검증: 새 테스트는 모두 변경 전 코드에서 실패했다. Swift 관련 묶음(184개, 361개, 624개), TS Host·게이트웨이·프로토콜·비동기 제어 묶음(67파일 1,032개), 아키텍처 가드가 통과했다. 0.18.5-beta.1에 들어갔다.
- 2f Phase 1 실사용 확인 (2026-10-22, 빌드 2374): child가 실행하는 Pickle에서 `picky whoami`가 성공했다. 새 HUD Pickle과 메인 에이전트 위임 Pickle의 child 환경에 코어 설정의 모델과 사고 수준이 들어갔다. HUD에서 Pickle 두 개를 지웠을 때 게이트웨이 재연결과 앱의 다시 등록이 없었다(전에는 삭제 0.8초 뒤 재연결). 폰 화면에서 room이 닫히는 것은 기기에서 보지 못했다. primary Pickle을 보관하고 되돌리기 토스트가 끝난 뒤 앱은 컨텍스트 조회만 보냈고, 해제 확정 거절은 없었다.
- 2f Phase 2 설계 (2026-10-22, 명세 반대 검토 반영): 막는 문제 둘을 찾았다. 복제(`duplicatePickleSession`)는 primary가 id를 정해 flat 사본을 만드는데 생성 경로 목록에 없었다. primary가 Host에 생성을 요청할 통로도 없었다. lease 연결은 클라이언트가 아니고, 데몬은 Host 주소를 모른다.
  - 복제도 생성 명령으로 바꾼다. 클라이언트가 새 id를 정하고, Host가 원본 폴더에서 child를 띄운다.
  - primary에서 시작되는 생성(메인 에이전트, CLI, Pi 핸드오프)은 F2의 Host 연결이 받는다. 이 연결이 `core` 프로필과 `pickleCreation` capability를 등록한다. 앱의 `pickleHandoff`와 이름이 달라 둘이 섞이지 않고, 앱 쪽 처리는 같은 Phase에서 지운다.
  - Host는 만든 세션의 첫 프레임이 모든 클라이언트에 나간 뒤(최대 5초) primary에 답한다. 앱이 자기 화면에 세션이 보일 때까지 기다렸다 답하던 순서를 지키기 위해서다. 이 순서가 깨지면 그룹 지정이나 브리지 요청이 세션보다 먼저 앱에 닿는다.
  - 쉬고 있는 Pi 핸드오프 고정은 프로세스를 띄우지 않고 primary가 새 child 폴더에 기록만 쓴다. child 없는 세션의 쓰기 임대는 원래 primary에 있다. 그룹 지정은 이번에는 지금 방식대로 두고, 그룹 명령을 옮기는 F9에서 Host로 옮긴다.
  - primary가 직접 만드는 경로는 둘만 남는다. 위의 고정 기록, 그리고 메인 런타임이 없을 때(모의 런타임, 테스트)의 `route`와 `createTask`다. 제품에서 후자를 쓰는 클라이언트는 없다.
- 2f Phase 2 (`df8c46cb4`~`ab7c00239`, 커밋 7개, 2026-10-22): 새 Pickle은 어디서 만들든 Host가 그 Pickle의 child에서 만든다. 2단계 종료 기준 가운데 Swift 없이 Node만으로 Pickle을 만들고 대화하고 보관하는 종단 테스트를 채웠다(`9cceafed9`). 명세 반대 검토 하나와 커밋 리뷰 하나를 거쳤다.
  - 클라이언트가 새 id를 정해 생성 명령 하나를 보내면 Host가 child를 띄우고 명령을 그 child에 넘긴다. 이미 쓰인 id(child 폴더, flat 파일, 실행 중이거나 만드는 중인 child)는 거절한다. child가 생성을 거절하거나 세션을 보고하기 전에 죽어도, 생성 명령을 보낸 클라이언트가 child가 뜨기 전에 끊겨도 child와 빈 폴더가 남지 않는다.
  - primary에서 시작되는 생성(메인 에이전트 위임, `picky pickle-create`, Pi 핸드오프)은 primary가 컨텍스트, 폴더, 알림 기본값을 정한 뒤 Host의 클라이언트 연결에 요청한다. 이 연결은 F2의 설정 연결을 넓힌 것으로, `core` 프로필과 `pickleCreation` capability를 등록한다. Host는 새 세션의 첫 프레임이 모든 클라이언트에 간 뒤(최대 5초) 답하고, 요청 한도는 60초다. Host 없이 뜬 primary는 Pickle을 만들 수 없다.
  - 복제는 생성 명령이 됐고, 새 child가 원본 기록을 읽기 전용으로 읽는다. 쉬고 있는 Pi 핸드오프 고정만 primary가 새 child 폴더에 직접 쓰고, 프로세스는 띄우지 않는다. 메인 런타임이 없을 때(모의 런타임, 테스트)의 `route`와 `createTask`, Host 없이 뜬 primary의 고정은 flat으로 남겼다. 제품에서 이 경로를 쓰는 클라이언트는 없다.
  - 앱에서 `PickyAgentDaemonPool`(383줄), `PickyHostChildSpawner`, `pickleHandoff` capability와 그 이벤트·명령, 생성 명령을 만들던 Swift 정책이 빠졌다. 앱은 보관한 Pickle의 child를 `PickyHostChildReleaser`(39줄)로 해제한다. 되묻기 기준선에서 `pickleHandoff`와 `completePickleHandoff`가 빠졌고, 래칫 상한은 프로토콜 파일 1,275에서 1,260으로, 라우터 묶음 941에서 820으로 내렸다. 라우터(811줄)는 Host 연결을 감싼 클라이언트로 남아, 종료 기준의 "Swift 풀·라우터가 빠진다"는 풀만 채웠다.
  - 커밋 리뷰가 막는 결함 하나를 찾았다. `picky pickle-create --wait`가 실패했다. CLI는 아직 primary에 붙는데 Pickle은 child에 생겨 primary가 그 세션을 모른다. 테스트용 대역이 Pickle을 primary에 만들어서 테스트는 통과했다. 지운 경로가 덮어 주던 가정이라는 점에서 앞 단계의 회귀들과 같은 유형이다. Host가 primary에 자기 주소를 넘기고 primary가 연결 파일에 `hostUrl`로 적어, `pickle-create --wait`만 Host를 거치게 했다(`448f3513d`). F10의 일부를 앞당긴 것이다.
  - 사용자에게 보이는 변화: CLI와 Pi 핸드오프로 만드는 Pickle은 child를 띄우느라 몇 ms에서 약 0.9~1.2초로 늘었다. HUD에서 만들 때는 853ms에서 894ms다(모의 런타임 중앙값). Pi 핸드오프 Pickle의 완료 알림은 이제 "새 Pickle" 알림 기본값을 따른다. 전에는 늘 꺼져 있었다. Pi 핸드오프 확장은 응답을 65초까지 기다린다.
  - 알려진 한계: Host와 primary 사이 연결이 생성 도중 끊기면 요청한 쪽은 실패를 받지만 Pickle은 만들어진다. 다시 시도하면 둘이 된다. Host가 다시 뜨면 세션 파일 없이 살아 있는 child는 정리하지 않는다. 메인 에이전트 위임은 실제 메인 에이전트로 끝까지 돌려 보지 않았고, 같은 요청 경로를 부르는 테스트로 확인했다. primary에서 도는 기존 Pickle 8개와 primary의 Pickle resume 경로는 남는다(옛 flat Pickle은 2단계 마무리에서 child 홈으로 옮겼다).
  - 검증: 새 테스트는 변형이나 수정 전 코드에서 실패했다. agentd `test:ci`, `PickyTests` 전체(3,560개), 실제 Host 통합 테스트, 아키텍처 가드가 통과했다. 전체 실행에서 실제 프로세스를 띄우는 테스트 셋이 한 번씩 실패했다. 모두 부하가 걸린 상태의 시간을 가정한 테스트 쪽 문제라 테스트를 고쳤다(`ab7c00239`).
- 2f Phase 2 실사용 확인 (2026-10-22, 빌드 2390): 사용자가 HUD 새 Pickle, 메인 에이전트 위임, `picky pickle-create --wait`, 복제를 하나씩 해 보고 네 개를 모두 보관했다. 네 Pickle 모두 Host가 child를 띄워 만들었고(child 시작에서 준비까지 1초 안팎), 세션 기록은 child 폴더에만 생겼다. 알림 플래그는 새 Pickle 기본값을 따랐다. 메인 에이전트 위임과 CLI 생성은 primary가 Host 연결(`pickleCreation`)로 요청했고, `--wait`는 Host를 거쳐 child에서 완료 답을 받았다. 복제는 원본 폴더에서 child를 띄워 원본 기록을 읽었다. 보관하자 네 child가 모두 스스로 해제되고 primary가 쓰기 임대를 돌려받았다. 메인 에이전트와 CLI로 만든 Pickle은 전에는 primary에서 돌아 해제할 child가 없던 경로다. 재시작 뒤 거절되거나 실패한 명령은 없었다. 그룹을 지정한 위임과 Pi 핸드오프는 이번에 확인하지 못했다.
  - 2g에 넘길 것: primary는 시작할 때 알림 플래그가 켜진 끝난 Pickle(이번에 21개)의 완료 알림을 앱이 붙기 전에 다시 보내려다 매번 실패한다(`Picky app handoff unavailable`). 10월 21일부터 시작할 때마다 같은 세션들이 실패했다. 이 실패 덕에 재시작마다 옛 완료 알림이 다시 뜨지 않는다. 앱의 중복 제거는 메모리에만 있기 때문이다(6.6의 9번). 2g에서 처음부터 연결된 Host가 알림을 받게 되면 이 우연한 보호가 사라지므로, 시작할 때 다시 보내지 않는 규칙이나 저장되는 중복 제거를 함께 정한다.
- 2f Phase 3 (`4cfe7e8e7`~`b283e24d1`, 커밋 4개, 2026-10-22~23): CLI의 Pickle·그룹 명령과 연결 파일이 Host로 옮겨 갔다. 앱에 되묻던 operation 11개 가운데 10개가 기준선에서 빠졌고, `manageGroups`가 빠지면서 2단계 종료 기준 하나를 채웠다. 남은 하나(`notifyMainOfPickleCompletion`)는 2g에서 뺀다. 명세 반대 검토와 커밋 리뷰를 하나씩 거쳤다.
  - F7: CLI 호출 하나가 Host를 거쳐도 지연은 같았다(모의 런타임, 5회 중앙값 23.1ms 대 23.6ms, child 10개일 때 23.0ms 대 24.1ms). Host는 연결 하나에 데몬 수만큼 링크를 열고, 호출마다 CPU를 약 12ms 더 쓴다. 차이가 잡음 범위라 링크를 필요할 때만 여는 변경은 하지 않았다.
  - F8a·F8b: CLI의 Pickle 명령(조회, 메시지, 중지, 알림 설정, 보관과 복원, 이름 바꾸기, 삭제)은 그 Pickle의 쓰기 임대를 가진 데몬이 자기 기록으로 답한다. 비동기 작업을 추적하는 Pickle의 보관·중지 규칙은 원래 데몬에 있었고, 앱이 들고 있던 오류 문구만 데몬으로 옮겼다. 목록은 Host가 데몬마다 자기 Pickle을 물어 합친다. `whoami`는 호출한 Pickle의 데몬이 확인하고 Host가 그룹을 붙인다.
  - 반대 검토가 막는 문제 둘을 찾았다. CLI의 삭제·보관이 앱을 거치지 않으면, 앱의 세션 잠금과 해제 대기가 다른 프로세스의 명령과 갈린다. 또 child가 멈추는 순간과 Host 재시작 직후에는 어느 데몬도 그 Pickle을 답하지 않아 목록에서 빠질 수 있었다. 충돌은 그 Pickle을 실행하는 데몬이 정하기로 했다. 그 데몬이 유일한 writer이고, 비동기 제어가 이미 겹치는 변경을 거절한다. 다른 클라이언트가 지우거나 복원하면 앱은 자기 대기 작업(되돌리기 확정, 보관 의도, 해제)을 정리한다(main agent 결정). 경쟁 네 가지를 실제 프로세스 테스트로 확인한 뒤 앱의 세션 잠금과 미확정 이름 바꾸기 보류를 지웠다. 쓰기 임대와 데몬 하나의 쓰기 순서가 같은 보장을 준다. 목록은 넘기는 중인 세션이 어느 답에도 없거나 Host 재시작 뒤 대조가 끝나지 않았으면 기다렸다 다시 묻고, 10초 안에 안 되면 짧은 목록 대신 다시 시도하라는 오류를 낸다.
  - F9: Host가 그룹 조회·변경에 직접 답한다. `archiveGroup`은 멤버마다 그 데몬에서 보관한 뒤 그룹을 지운다. 그룹을 지정한 새 Pickle(HUD의 "이 그룹에 새 Pickle", `pickle-create --group`, 메인 에이전트의 `group`)은 Host가 child를 띄우기 전에 레이아웃에 넣어, 첫 프레임부터 그 그룹에 그려진다. 앱이 그룹 지정을 기다리던 처리와 `announceMainPickleGroup`이 빠졌다.
  - F10: Host가 연결 파일을 쓴다. `url`은 Host이고, Edge 읽어 주기를 위해 primary의 HTTP 주소(`primaryHttpUrl`)를 함께 적는다. 기본 폴더는 Host의 primary 연결로 받아, 바뀔 때마다 다시 쓴다. Host가 띄운 primary는 파일을 쓰지 않고, Host 없이 뜬 primary는 전처럼 쓴다.
  - 커밋 리뷰는 막는 결함 없이 둘을 찾았다. 앱이 없을 때 child가 멈춘 직후의 목록이 10초를 기다리다 실패할 수 있었다. 넘기는 중 표시가 앱에 전달된 프레임으로만 일찍 풀렸기 때문이다. 2g 앞의 수정 커밋(`398b05d79`)에서, 어느 데몬의 답에 들어 있는 세션은 넘기는 중이어도 기다리지 않게 했다. 레이아웃이 아직 seed되지 않았으면 `--group`이 조용히 무시된다. 2e 뒤로는 앱이 처음 켜질 때 한 번만 생기는 상태이고, 앱이 없는 Host에는 그룹 자체가 없다. 알려진 한계로 둔다.
  - 사용자에게 보이는 변화: CLI는 모든 명령을 Host로 보낸다. Host가 일관된 목록을 10초 안에 얻지 못하면 `pickle-list`가 다시 시도하라는 오류를 낸다. `whoami`가 호출자를 알아보지 못할 때의 문구가 `This Picky session does not recognize the CLI caller context.`로 바뀌었다. 전의 문구는 앱에 아직 투영되지 않은 경우였는데, 이제 데몬이 직접 확인하므로 그 경우가 없다. 이미 보관된 Pickle을 다시 보관하면 아무것도 바뀌지 않는다. Host 없이 뜬 데몬에서는 그룹 명령이 거절된다.
  - 알려진 한계: 폰의 보관과 Pickle 만들기는 아직 앱의 원격 허브를 거친다(2단계 마무리에서 Host로 옮겼다). `whoami --self`의 실제 바인딩 경로는 모의 런타임이 바인딩을 만들지 않아 실제 프로세스로 돌리지 못했다.
  - 2단계 종료 기준(3장): 소유권 규칙 한 벌, 앱이 Host에만 붙는 것, `manageGroups` 제거, Node만으로 하는 종단 테스트를 채웠다. 풀과 원장은 지웠다. 라우터(763줄)는 Host 연결 하나를 감싼 앱 쪽 클라이언트로 남았다. capability 등록, 데스크톱 요청(화면 컨텍스트, 푸시 투 토크, 설정, 디버그) 처리, 비동기 제어 전송이 남은 일이고, child나 소유권 판단은 없다.
  - 검증: 새 테스트는 변형 코드에서 실패했다. agentd `test:ci`(3,073개와 475개), `PickyTests` 전체(3,539개), 아키텍처 가드가 통과했다. 라우터 묶음 상한은 820에서 764로, 프로토콜 파일은 1,260에서 1,253으로 내렸다.
- 2g (`bb095aedf`, `39e0c2507`, `c5904c5cd`, 2026-10-23): 완료 알림의 목적지 결정과 중복 제거가 Host로 옮겨 갔다. `notifyMainOfPickleCompletion`이 기준선에서 빠지면서 앱에 되묻던 operation이 하나도 남지 않았고, `pickleBridge` capability와 그 이벤트·명령도 지웠다. 조사 하나, 명세 반대 검토 하나, 커밋 리뷰 하나를 거쳤다.
  - G1: 저장된 세션을 다시 불러오는 커밋(primary 시작, lease 돌려받기, child가 자기 세션을 불러올 때)은 완료 알림을 보내지 않는다. 지금까지 primary는 시작할 때마다 끝난 Pickle 19~21개의 완료를 다시 보내려다, 앱이 아직 붙지 않아 실패했다(10월 21일부터 시작할 때마다). 그 실패가 재시작 뒤 중복 알림을 막는 유일한 장치였고, Host가 알림을 맡으면 사라질 보호였다. 이미 있던 "다시 불러오는 중" 표시를 넓혀 알림만 건너뛴다.
  - G2: Host가 데몬마다 자기 연결을 하나씩 두고 `pickleCompletion` capability를 등록한다. 데몬은 완료를 그 연결로 보내고, 연결이 없으면 60초까지 기다린다. 다시 불러올 때 보내던 우연한 재시도를 이 대기가 대신한다. Host는 채널을 정하고(완료일 때만, 메인·macOS 플래그대로) 완료 id와 채널로 중복을 거른다. 메인 에이전트 전달은 Host가 primary로 보내므로 앱 없이도 된다. macOS 알림은 Host가 데스크톱으로 등록한 클라이언트에만 알리고, 앱은 지금처럼 카드가 열려 있으면 띄우지 않는다. 폰은 받지 않는다.
  - 반대 검토가 막는 문제 셋을 찾았다. Host에서 child로 가는 상시 연결이 없었다. 다시 불러올 때의 재전송은 실패한 전달의 유일한 재시도이기도 했다. Host에는 클라이언트 프로필로 걸러 보내는 길이 없었다. 셋 다 위의 설계에 반영했다.
  - 커밋 리뷰는 막는 결함 없이 둘을 찾았고 `c5904c5cd`에서 고쳤다. 완료 전달이 세션의 쓰기 잠금 안에서 최대 60초 기다릴 수 있어서(전에는 5초), 그동안 그 Pickle의 다른 쓰기가 줄을 섰다. 전달을 쓰기가 끝난 뒤로 옮겼다. 또 데스크톱 클라이언트가 없을 때 macOS 알림이 전달된 것으로 처리돼 사라졌다. Host가 2분까지 들고 있다가 앱이 다시 붙으면 보낸다.
  - 폰 푸시는 그대로다. 플래그와 상관없이 방 상태가 완료로 바뀌면 보낸다. 플래그를 따를지는 사용자 결정으로 남겼다.
  - 알려진 한계: 메인 전달이 거절되거나 시간을 넘기면 다시 보내지 않는다. 모의 런타임에는 메인 에이전트가 없어서, 메인 전달이 성공하는 경로는 실제 프로세스 테스트가 없고 단위 테스트와 실사용 확인으로 본다. 되묻기 ratchet 가운데 bridge operation 목록은 이벤트와 함께 지웠다. 새 되묻기는 capability와 완료 명령 ratchet이 잡는다. 완료 전달은 쓰기가 끝난 뒤 따로 기다리므로, Host 연결이 끊긴 채 child가 해제되면 그 완료는 사라질 수 있다. Host가 다시 뜨면 들고 있던 macOS 알림도 사라진다.
  - 2g가 찾은 Phase 3의 빈틈: "이름 바꾸기와 삭제 경쟁" 테스트는 이름을 바꾸는 쪽에 capability가 없어 거절되는 바람에 경쟁을 돌리지 않고 있었다. 경쟁을 실제로 돌리자 삭제 뒤 빈 `sessions/<id>` 폴더가 남을 때가 있었다. 세션 파일은 없고 목록에도 나오지 않으며, 이 작업 전부터 있던 일이다. 폴더를 다시 만드는 곳은 찾지 못해 알려진 한계로 둔다.
  - 검증: G1의 primary 시작·lease 반환 테스트는 고치기 전 코드에서 실패했다. agentd `test:ci`(`3,121개와 479개`), `PickyTests` 전체(3,536개), 아키텍처 가드가 통과했다.
- 2단계 완료 (2026-10-23): 6.5의 하위 단계 2a~2g를 마쳤다. 3장의 종료 기준 가운데 소유권 규칙 한 벌, 앱이 Host에만 붙는 것, Swift 풀·원장 삭제, `manageGroups` 제거, Node만으로 하는 종단 테스트를 채웠다. 라우터는 앱 쪽 클라이언트(717줄)로 남았고 child나 소유권 판단은 없다. 되묻기 기준선은 capability 5개(`externalEntry`, `pushToTalkControl`, `settingsControl`, `debugControl`, `sessionProjectionV2`)와 완료 명령 4개로 줄었다. 네 capability는 3단계에서 기능별 데스크톱 포트로 나눈다. 폰의 보관과 Pickle 만들기는 아직 앱의 원격 허브를 거친다(이 항목 뒤 2단계 마무리에서 Host로 옮겼다). 3단계는 사용자가 요청할 때 시작한다.
- 2f Phase 3·2g 실사용 확인 (2026-10-23, 빌드 2404): 사용자가 다시 켠 앱에서 확인 목록을 main agent가 CLI로 직접 돌렸다. 테스트 그룹 하나와 테스트 Pickle 둘만 썼고, 끝난 뒤 그룹째 보관했다. 시작할 때 다시 나간 완료 알림은 0건이었다. 전에는 시작할 때마다 약 20건이 나가려다 실패했다. 연결 파일은 Host가 썼다(Host 주소, 읽어 주기용 primary 주소, 권한 0600). `whoami`(0.13초), 그룹을 지정한 `pickle-create --wait`(child 시작을 포함해 4.4초), 이름 바꾸기와 목록(0.1~0.2초), 그룹 삭제와 멤버 보관이 정상이었다. 새 Pickle은 만들자마자 그룹 안에 있었다. 메인 에이전트 알림을 켠 Pickle의 완료는 Host를 거쳐 메인 에이전트에 한 번 전달됐고, 메인 에이전트가 2초 뒤 답했다. 목 런타임으로는 볼 수 없던 경로다. Edge 읽어 주기 연결도 응답했다.
  - 회귀 하나를 찾았다. CLI로 보관하고 0.3초 뒤 복원하자 `Runtime release committed; this daemon is exiting`으로 실패했고, Pickle은 보관된 채 남았다. 앱은 보관된 Pickle의 child를 곧바로 해제한다. 그런데 Host는 child의 해제 응답(ack)이 와야 그 child를 떠나는 중으로 봤다. child는 런타임을 정리한 뒤에 응답하므로, 약 1초 동안 명령이 떠나는 child로 갔다. Phase 3 전에는 CLI 복원이 앱을 거쳐 앱의 해제와 한 줄로 처리됐다. 지운 경로가 덮어 주던 가정이고, 명세의 경쟁 테스트는 해제를 준비한 단계만 다뤘다. `1e0ce4335`에서 Host가 해제 확정을 넘기는 순간부터 그 세션의 명령을 붙잡게 했다. 확정이 응답 없이 끝나면(거절, 연결 끊김) 붙잡은 명령을 그 child로 보낸다. 실제 프로세스 테스트가 고치기 전 코드에서 같은 오류로 실패했다. 목 런타임은 해제된 Pickle을 다시 띄우지 못해, 새 child에서 복원이 끝나는 부분은 실제 앱에서 확인했다. 해제된 테스트 Pickle을 CLI로 복원하자 Host가 새 child를 띄워 1.5초 만에 복원했다. 다시 보관했을 때 해제 확정에서 child 종료까지 0.77초가 걸렸다. 고친 틈의 크기다. 보관 직후 복원이 성공하는지는 수정이 들어간 다음 빌드에서 다시 본다.
  - 알려진 한계: 해제 확정이 정리 도중 실패해 child가 스스로 끝나는 경우, 그 사이에 온 명령은 여전히 그 child로 갈 수 있다. 이전부터 같았다. macOS 알림 배너가 화면에 실제로 뜨는지는 로그에 남지 않아 사용자 확인으로 남겼다.
- 빌드 2407 실사용 확인 (2026-10-23): `1e0ce4335`를 실제 런타임에서 확인했다. CLI로 보관하고, 앱이 해제 확정을 보낸 직후 CLI로 복원했다. Host는 떠나는 child가 끝날 때까지 복원을 붙잡았다가 새 child에 넘겼고, 복원은 약 3초 뒤 성공했다. 테스트 Pickle의 완료로 macOS 배너가 뜨는 것도 확인했다. 06:29와 08:01 두 번 모두 앱이 Host의 알림 요청을 받았고, macOS 알림 센터 로그에 억제 없음과 배너 표시가 남았다.
  - 회귀 하나를 더 찾았다. 앱을 다시 켠 뒤 CLI(또는 메인 에이전트)로 보관된 Pickle을 복원하면, 그다음 CLI 보관에서 앱이 그 Pickle의 child를 해제하지 않았다. Host가 복원을 위해 띄운 child는 처음에 아직 보관된 상태를 보고한다. 재시작한 앱에는 그 Pickle을 해제했다는 표시가 없어서 앱이 해제를 시도했다. 이 시도는 복원이 먼저 끝나 거절됐다. 앱은 이 거절을 보관 실패로 기록했고, 실패 기록이 남은 Pickle에는 해제를 더 시도하지 않았다. 그래서 child가 앱을 끌 때까지 남았다. Phase 3 전에는 CLI 복원도 앱의 복원을 거쳤고, 앱의 복원 중 상태가 이 시도를 막았다. 지운 경로가 덮어 주던 가정이고, 앞의 회귀들과 같은 유형이다.
  - `cba1a886c`에서 다른 클라이언트가 복원하면 앱이 그 Pickle의 보관 기록을 지우고, 진행 중이던 해제 시도의 결과를 버리게 했다. `b171d2fa5`에서는 그 수정에 들어 있던 데몬의 영어 사유 문장 비교를 뺐다. 위 두 장치로 거절이 먼저 오든 나중에 오든 처리되고, 그 비교는 데몬 문구가 바뀌면 소리 없이 깨지기 때문이다. 오래된 정보로 보낸 요청이라는 거절(`stale`)은 실패로 남기지 않고 다음 화면 정보에서 다시 시도한다. 새 테스트는 고치기 전 코드에서 실패했다. 복원 때 기록을 지우는 장치를 빼면 거절이 먼저 오는 경우의 테스트가 실패한다. `PickyTests` 전체(3,539개)가 통과했다. 앱 쪽 수정이라 다음 재시작부터 적용된다.
- 빌드 2418 실사용 확인 (2026-10-23): `cba1a886c`와 `b171d2fa5`를 실제 앱에서 확인했다. 앱을 다시 켠 뒤 해제된 테스트 Pickle을 CLI로 복원하자, 2407 때처럼 앱이 복원 중에 보낸 해제 시도가 `stale`로 거절됐다. 이어서 CLI로 보관하자 앱이 해제 준비와 확정을 보냈고, child는 확정 0.54초 뒤 끝났다. 2407에서는 이 보관에 앱이 아무것도 보내지 않아 child가 남았다. 평소 보관에서도 child가 끝났다.
  - 멈춘 직후 보낸 메시지를 기다리게 한 `113c5564e`도 처음으로 실제 앱에서 확인했다. 그 수정 뒤로 실제 앱에서 멈춤을 쓴 적이 없었다. 테스트 Pickle이 `sleep 30`을 실행하는 동안 앱과 같은 `abort`를 보내고, 0.1초 뒤 `steer`를 보냈다. 2374 사건 때 HUD가 보낸 순서다. 멈춤은 0.57초 만에 끝났고, 메시지는 그동안 0.48초를 기다렸다가 들어가 답을 받았다. `Async input admission is fenced` 거절은 없었다.
- 2단계 마무리 (`6bcaf1e83`~`63cd4eeb1`, 커밋 13개, 2026-10-23): 2단계가 남긴 두 번째 경로 둘을 닫았다. 폰은 Pickle 만들기와 보관·복원을 앱의 원격 허브가 아니라 Host로 보내고, primary가 돌리던 옛 flat Pickle 11개는 child 홈으로 옮겼다. 조사 중 이 Mac(빌드 2433, 10월 23일)의 현장 버그 셋이 나와 먼저 고쳤다. 명세 반대 검토 하나와 앞 커밋 셋의 리뷰 하나를 거쳤다(명세는 `/private/tmp/picky-step2/s1-spec.md`).
  - 현장 증거: (a) child가 기존 Pickle을 다시 띄울 때 지워진 작업 폴더를 빈 디렉터리로 다시 만들었다. 보관된 `session-cd826fad`의 3세대 child가 02:31:04Z에 `~/.worktrees/product/coupon-copy-clear-code`를, 보관된 `session-b0abbc55`의 2세대가 05:58:07Z에 `~/.worktrees/product/human-review-verdict-relax`를 만들었다. 둘 다 등록된 git worktree가 아니다. 모든 child가 시작할 때 `stabilizeProcessCwd`로 `mkdir -p`를 했기 때문이고, "Picky는 폴더를 스스로 만들지 않는다"는 `WorkingDirectoryRecovery`의 계약과 어긋났다. (b) 05:58:07Z의 그 시작은 폰이 보관된 Pickle의 방을 열 때 게이트웨이가 보낸 `warmSession`(`2f9dca23e`)이 깨운 것이다. 보관된 Pickle의 child는 해제되지 않아 앱을 끌 때까지 남는다. (c) 플러그인 재로드가 앱이 본 모든 세션에 `listSlashCommands`를 다시 보내, 보관된 `session-cd826fad`가 02:31:04Z에 한 밀리초 안에 여섯 번 받았다.
  - 고친 것: `6bcaf1e83` 폰의 warm 힌트는 보관되지 않은 것으로 아는 Pickle에만 보낸다(상태를 모르면 보내지 않는다). `e9584d3c9` 플러그인 재로드 뒤 슬래시 명령은 열려 있는 composer만 다시 묻는다. `f008d9731` child는 다시 띄우는 세션의 폴더를 만들지 않는다. Host가 환경 변수로 "이어 가는 child"임을 알리고(`PICKY_AGENTD_RESUME`), 폴더가 없으면 `/`에 서서 `workingDirectoryMissing`으로 입력을 거절하며 복구를 권한다. 해제 근거가 있는 Pickle을 명시적으로 복원할 때만, 새 런타임이 폴더 없이 붙을 수 없으므로 복구의 "새로 만들기"처럼 폴더를 만들고 안내를 남긴다. 보기·힌트·follow-up은 폴더를 만들지 않는다.
  - 폰 경로: `02c21622a` 게이트웨이가 (기기 id, 명령 id)로 세션 id를 정해 `createEmptyPickleSession`을 Host로 보낸다(같은 명령의 재전송은 같은 Pickle을 찾는다). 알림 플래그 없이 보내면 Host가 새 Pickle 기본값을 child에 넘긴다. `816f9edcd` 폰의 보관과 복원은 `setPickleArchived`로 Host에 간다. `3cd301126` 허브의 Pickle 만들기·보관 요청과 그 Swift·계약·테스트를 지웠다. `hubConnected` 게이트는 그대로다. Host는 앱이 떠 있는 동안만 있으므로, 앱이 꺼지면 폰도 쓸 수 없다(6.8).
  - 옛 flat Pickle: `63cd4eeb1` Host가 띄운 primary가 시작 때(`load()` 첫 단계) `sessions/<id>.json`인 Pickle(마커 로그가 있고 id가 일치하는 파일)을 바이트 그대로 스테이징 폴더에 쓰고 폴더째 `sessions/<id>`로 이름을 바꾼 뒤 flat 파일을 지운다. 이 Mac의 11개(작업 폴더가 없는 6개, 해제 근거가 온전한 보관 2개 포함)가 대상이다. 다시 저장하면 해제 근거가 깨질 수 있어 바이트를 옮긴다. 폴더 이름 바꾸기는 Host가 폴더만 보고 배치하므로 파일 없는 홈이 보이는 틈을 막는다. 이름 바꾸기와 flat 파일 삭제 사이에 죽으면 같은 사본 둘이 남고 기존 정리가 다음 시작에 푼다. 그 뒤 primary는 이것들을 다른 child 홈 Pickle처럼 런타임 없이 들고, 다음 runtime 명령에 Host가 child를 띄운다. Host 없이 뜬 primary와 모의 런타임의 `route`·`createTask`가 쓰는 flat은 그대로다. `session-supervisor.ts`에 자리를 내려고 Pi 인증 재로드를 `application/pi-authentication-reload.ts`로 옮기고(`dccdf1605`) 상한을 1,990에서 1,965로 내렸다.
  - 리뷰가 찾아 고친 것(`f008d9731`의 리뷰): `54925cf6f` 작업 폴더가 사라진 Pickle의 복제는 폴더를 다시 만들지 않고 `workingDirectoryMissing`으로 실패한다(child도 홈도 남지 않는다). `9f9a036cc` 복원이 폴더를 만든 뒤 실패하면 폴더(비어 있을 때)를 지우고 안내를 남기지 않는다. 안내는 새 런타임이 확인을 통과한 뒤에만 한다. `8e9c4d8a8` 작업 폴더가 없다는 것만으로는 유휴 child 해제를 막지 않는다. 깨어난 child도 같은 거절·복구 안내 상태에 이른다. Pi 세션 파일 규칙은 그대로다. `e77c74e05` child의 프로세스 폴더가 세션 폴더를 따른다(복구 롤백 때 되돌리고, 사용자가 폴더를 손으로 되살린 뒤 첫 성공한 resume에서 들어간다). `186c969a7` 모의 런타임의 resume이 없는 Pi 세션 파일도 Pi처럼 거절한다.
  - 검증: 새 테스트는 변경 전 코드나 변형에서 실패했다. 폴더 비생성은 단위·실제 Host/primary/child e2e, 이동은 단위와 실제 프로세스 e2e(바이트와 해제 근거, `listPickles` 불변, 후속 메시지로 child 시작, 없는 폴더를 만들지 않음)로 확인했다. agentd `test:ci`는 커밋 3에서 3,251개와 479개가 통과했다. 커밋 7 뒤에는 첫 단계의 실패 3개(Host가 띄운 primary에 flat Pickle을 심던 `session-lease.test.ts` 케이스)를 고치고 그 파일(52개)만 다시 돌렸을 뿐, 두 번째 단계(`session-supervisor.test.ts`와 `server.test.ts`)는 돌지 않았다. 그 단계에서 `session-supervisor.test.ts`의 한 케이스(Host가 띄운 primary에 flat Pickle을 심던 `leaves the sessions of live children alone`)가 실패했고, 리뷰 수정 뒤 `test:ci`를 끝까지 돌려 첫 단계 3,297개 통과(6개 건너뜀), 두 번째 단계 479개 통과로 확인했다. 아키텍처 가드는 경고 3개로 통과했다.
  - 알려진 한계: (1) 보관된 Pickle에 가는 다른 runtime 명령(예: 실패하는 복원)은 child를 띄우고, 보관된 child는 유휴 해제 대상이 아니라 앱을 끌 때까지 남는다(idle 해제 도입 전부터 같았다). (2) 해제 근거가 있는 보관 Pickle을 복원하면 폴더가 없을 때 폴더를 만들고 안내를 남긴다. (3) 폰에는 `workingDirectoryMissing`의 복구 동작이 없다. 폴더가 없는 Pickle에 보낸 폰 메시지는 문구만 거절로 돌아오고, 복구는 Mac에서 한다. 전에는 child가 폴더를 몰래 만들어 이 거절이 없었다. (4) primary가 아직 읽는 중일 때 들어온 runtime 명령은 임대를 못 받아 실패한다. 모든 child 홈에 이미 있던 한계다(새 클라이언트는 primary가 준비될 때까지 HTTP 503을 받으므로, primary만 다시 뜬 사이에 이어져 있던 클라이언트만 겪는다). (5) `hubConnected` 게이트가 남아 앱이 꺼지면 폰에서 만들 수 없다.
  - 현장에서만 볼 수 있는 것: 다음 시작에 flat 11개가 옮겨지는지(해제 근거 둘이 복원 가능한지 포함), 로그의 `child cwd stabilized ... resume=1 missing=1`과 폴더가 다시 생기지 않는 것, 폰에서 보관된 방을 열어도 child가 뜨지 않는 것, 실제 Pi의 확장 명령이 `/`에서 서는 child에서 문제없는지. 앱 쪽 수정(슬래시 명령)은 다음 재시작부터 적용된다.
  - 리뷰 두 번을 더 거쳐 고친 것: 폰 경로 커밋 리뷰(`2cce1d14d`~`e77ef7b5e`)에서 허브 가이드 렌더 도구가 지운 인자를 아직 넘기던 컴파일 오류, 폰의 생성 실패가 "Mac 오프라인"으로 보이던 것(`rejected`로), 재시도가 Host의 child 시작 보류(40초)보다 짧게 기다리던 것, 응답 경로 안에서 기다리던 폴더 기록, 감사 기록의 방 id, 모델 키가 없으면 함께 빠지던 알림 기본값을 고쳤다. 이전 커밋 리뷰(`1633d88d7`~`d402ce383`)에서 `test:ci`의 두 번째 단계에 숨어 있던 실패(첫 단계가 실패하면 `&&` 때문에 두 번째 단계가 돌지 않는다), 첫 시도에 실패한 child의 폴더 이동, 런타임이 붙은 복원의 폴더를 지우던 경로, 복원의 안내와 정리가 복구 순서 밖에서 돌던 것, 파일을 폴더로 받던 복제 확인, 이름 바꾸기와 flat 파일 삭제 사이의 디렉터리 flush, 복제 거절의 영어 원문 표시를 고쳤다. 마지막 상태에서 `test:ci` 두 단계(3,297개, 479개)와 `PickyTests` 전체(3,559개와 XCTest 70개)가 통과했다.
  - 빌드 2472 실사용 확인 (2026-10-24): 시작 때 flat 11개가 모두 `moved`로 옮겨졌고 flat 파일은 남지 않았다. 해제 근거가 있는 보관 Pickle 둘은 재시작 전에 떠 둔 해시와 바이트가 같았고 근거 필드도 그대로였다. 나머지 아홉은 이전(00:36:24.03~.15Z)이 끝난 뒤 primary가 세션을 불러오며(.32Z~) 다시 저장했다. 해제 근거 없는 추적 Pickle을 시작 때마다 저장하는 원래 동작이다. 보관된 셋의 상태 표시가 "막힘"에서 "완료"로 바뀌었고, 대화 내용(파일 크기 차이 17바이트 이내)과 보관 시각은 그대로라 자동 삭제 일정도 바뀌지 않았다. 활성 Pickle(`session-9b1ad624`)은 primary가 런타임을 붙이지 않았다. 재시작 뒤 `~/.worktrees` 아래 새 빈 폴더는 없었다.
  - 같은 날 폰 확인(사용자의 실제 기기): 폰에서 만든 Pickle은 게이트웨이가 정한 id(UUIDv5)로 child가 새로 떴고(`resume=0`), 알림 플래그는 사용자의 새 Pickle 기본값(메인 끔, macOS 켬)과 같았다. 폰에서 보관하자 앱이 child를 해제했고, 복원 뒤 보낸 메시지에 child가 `resume=1`로 다시 떠 답했다. 백그라운드 작업이 있는 Pickle의 폰 보관은 `archive_mode_required (continue | stopThenArchive)`로 거절됐다(예전 허브 경로와 같다). 고른 폴더가 고정 폴더라 최근 폴더 목록은 규칙대로 바뀌지 않았고, 그래서 폴더 기록은 현장에서 구분하지 못했다. 새로 본 것: 보관된 Pickle에 폰에서 메시지를 보내면 `Cannot send input to an archived session`으로 거절되지만, 그 명령 때문에 child가 뜬다. 이번에는 곧바로 복원해 문제가 없었으나, 복원하지 않으면 그 child는 위 알려진 한계 (1)처럼 앱을 끌 때까지 남는다. 아직 보지 못한 것은 폴더가 사라진 Pickle이 깨어나는 경우(`missing=1`)와, 실제 Pi 확장 명령이 `/`에 선 child에서 도는 경우다.
- 중간 회고 (2026-10-21, 2d-2a 뒤): 방향은 맞다. Swift가 아닌 클라이언트인 폰 PWA가 이미 Host 연결 지점 하나만 쓰고, 사용자가 실제 폰에서 Pickle 생성과 메시지를 확인했다. Host는 Swift 없이 Node만으로도 뜬다(개발 하네스, 테스트). 동작 계약은 언어에 묶이지 않은 시나리오로 Swift와 TS 양쪽에서 돈다. 커밋 전 리뷰와 실사용 확인이 매번 실제 버그를 찾았다. 하지만 2단계 종료 기준 4개 가운데 충족한 것은 아직 없다. 지금까지는 거의 더하기였다. 2단계 커밋 13개에서 Swift 앱 코드가 752줄 늘었고, 지울 Swift 파일은 줄지 않았으며, 되묻기 기준선(7·7·11)도 그대로다. 그래서 다음을 정했다.
  - 이 절의 2d 설명이 풀과 라우터까지 2d에서 지운다고 적었는데, 2d-2b-2의 실제 설계는 child 재생성 판단과 해제 승인을 2c까지 Swift에 둔다. 2d는 원장과 child 직접 연결을 지우고, 풀과 라우터의 child 로직은 2c에서 Host로 옮기며 지우도록 6.5를 고쳤다. 2d-2b-2에서 재생성까지 옮기면 가장 위험한 변경이 더 커진다(사용자 결정).
  - 2d를 마치면 push하고 베타로 내서 하루 쓴 뒤 2c로 넘어간다. 2d-2b-2는 앱의 주 연결을 바꾸는데, 2단계 커밋이 그때까지 사용자에게 하나도 나가지 않기 때문이다(사용자 결정).
  - child 생성 요청이 Swift 설정 사본에서 읽은 실행 값을 싣는다. 새 셸이 이 일을 따라 해야 하고, 2f에서 Host가 CLI·폰 요청을 직접 처리하려면 Host가 값을 스스로 읽어야 한다. 2f 범위에 넣었다.
  - 2단계 종료 기준에 Swift 없이 Pickle을 만들고 대화하고 보관하는 종단 테스트를 더했다. 원래 목적인 다른 셸의 Picky 구동을 직접 시험한다.
  - Host는 `ps`, SIGTERM/SIGKILL, fd 3 파이프를 쓴다. 다른 OS에서 돌아야 하는 부품인데, Linux 컨테이너 확인(4.3)은 Host가 생기기 전에 마지막으로 돌렸다. 2d-2b-1 뒤에 Host를 포함해 다시 돌리고, Windows 항목은 7절에 적었다.
  - 하위 단계마다 줄이거나 지울 Swift 파일의 줄 수를 아래 표에 적는다. 2d-2b-2 뒤에도 Swift가 줄지 않으면 Host가 기존 코드를 대신한 것이 아니라 얹힌 것이므로 설계를 다시 본다.

  | Swift 파일 | 기준 `df0e75f9d` | 2d-2a `16e252a7c` | 2d-2b-2 `e0897d269` | 2c-3 전 `e90acb129` | 2c-3 `884d19ec1` | 2f Phase 2 `ab7c00239` | 2f Phase 3 `b283e24d1` | 2g `c5904c5cd` | 줄이는 하위 단계 |
  |---|---|---|---|---|---|---|---|---|---|
  | `PickyAgentClientRouter.swift` | 1,285 | 1,286 | 1,218 | 998 | 940 | 811 | 763 | 717 | 2d, 2c |
  | `PickyAgentDaemonPool.swift` | 451 | 588 | 593 | 508 | 414 | 삭제 | 삭제 | 삭제 | 2c, 2f |
  | `Sessions/Projection/PickyProjectionOwnershipLedger.swift` | 201 | 201 | 삭제 | 삭제 | 삭제 | 삭제 | 삭제 | 삭제 | 2d |
  | `Sessions/PickyCliSessionCoordinator.swift` | 576 | 576 | 577 | 585 | 520 | 520 | 329 | 273 | 2c, 2f |
  | `PickyCompletionNotificationCoordinator.swift` | 103 | 103 | 103 | 103 | 103 | 103 | 103 | 39 | 2g |
  | 합계 | 2,616 | 2,754 | 2,491 | 2,194 | 1,977 | 1,434 | 1,195 | 1,029 | |
  | Host 연결용 새 파일(`PickyHostClient`, `PickyHostChildSpawner`(2f부터 `PickyHostChildReleaser`), `PickyHostProtocol`) | 0 | 627 | 627 | 627 | 627 | 563 | 563 | 563 | |
  | 원장 대신 남은 `Sessions/Projection/PickyProjectionBootstrapTracker.swift` | 0 | 0 | 91 | 91 | 91 | 91 | 91 | 91 | |

  같은 기간 Host(`agentd/src/host`, 테스트 제외)는 2d-2a에서 2,604줄, 2d-2b-2에서 2,641줄, 2c-3 전에 3,900줄, 2c-3에서 3,897줄이 됐다. 기준과 비교해 Swift 다섯 파일은 639줄(24%) 줄었고, 2c에서 Host는 1,256줄 늘었다. 늘어난 코드는 대부분 child 수명주기 상태기(`child-lifecycle.ts`), 쓰기 임대, child가 세션을 보고할 때까지 명령을 붙잡는 처리다. 앱에 없던 보장이라 Swift에서 옮긴 양보다 많고, 다른 셸은 이것을 다시 만들지 않고 Host에서 얻는다.

  2f 뒤 Swift 다섯 파일은 1,434줄로 기준보다 1,182줄(45%) 적다. 2f에서 줄어든 것은 풀과 앱의 생성 대기·핸드오프 처리다. 같은 기간 Host(테스트 제외)는 2e 뒤 약 5,390줄에서 6,051줄로 약 660줄 늘었다. 생성 경로와 primary에 붙는 클라이언트 연결이다. 2f Phase 3과 2g 뒤 다섯 파일은 1,029줄로 기준보다 1,587줄(61%) 적다. 줄어든 것은 CLI 브리지 처리, 세션 잠금과 이름 바꾸기 보류, 그룹 처리, 완료 알림의 목적지 결정이다. Host는 7,146줄이 됐다. CLI 명령의 목록 합치기와 소유 데몬 연결, 그룹 명령, 연결 파일, 데몬별 완료 연결과 라우터가 늘었다.

### 6.8 2단계에서 하지 않는 것

- 원격 접속의 실행·터널·`remoteAccess` 설정 이전(결정 3).
- 폰의 메인 대화 경로(`main.send` 같은 허브 요청). 화면 캡처와 음성을 피하는 원격 컨텍스트 규칙이 앱에 있다.
- 코어 설정 저장소 이전.
- 앱이 꺼져도 Host와 Pickle이 계속 도는 구조. 앱을 업데이트하면 옛 Host와 새 앱의 버전이 어긋나는 문제를 먼저 풀어야 한다.

## 7. 3단계: OS 쪽 포트 정의 (진행 중)

3단계의 네 가지 가운데 다른 클라이언트 없이도 바로 이득인 두 가지를 먼저 한다(2026-10-24 사용자 결정). 3a는 git 리뷰 계산을 한 곳으로 모으는 일이고, 3b는 음성·PTT 상태 머신을 시나리오 fixture로 고정하는 일이다(7.6~7.8). 데스크톱 capability를 기능별 포트로 나누는 일과 음성 포트는 4단계 앞부분(웹 패키지 분리, 브라우저 데스크톱 모드) 뒤에 하기를 추천한다. 포트를 Swift 소비자 하나만 보고 나누면 빗나가기 쉬워서, 웹 데스크톱 클라이언트로 소비자를 둘 만든 뒤 나누는 편이 낫다.

### 7.1 3a 지금 구조 (2026-10-24 조사)

git을 실행하는 곳이 두 벌이고, 같은 값을 다르게 계산한다.

- **Mac 앱:** `Process()`로 git과 gh를 직접 실행하는 파일이 셋이다. 칩과 컨텍스트 줄(`PickyGitRepositoryStatus` 526줄과 캐시 162줄), PR 배지(`PickyGitHubPullRequestStatus` 413줄), 리뷰 창(`PickyReviewGitService` 402줄, `PickyReviewLoading` 114줄, `PickyUnifiedDiffParser` 320줄)이다. 칩은 한 번 새로 고칠 때 git 프로세스를 9개(최악 13개) 띄우고, 열린 Pickle이 스트리밍하는 동안 약 5초마다, 끝난 Pickle은 1분마다 새로 고친다. 컨텍스트 줄은 열린 Pickle 카드 하나에만 있고 메인 에이전트에는 없다. 리뷰 창은 `PickyReviewLoading`의 메서드 9개로만 git을 읽고, 창이 활성인 동안 10초마다 바뀐 것이 있는지 다시 읽는다. 창은 세션 id로 열리고 Pickle 카드가 있어야 열린다. git 저장소가 아닌 폴더는 파일 보기로 열린다. push와 pull도 앱이 실행한다.
- **agentd:** `session-git-summary.ts`(171줄)는 칩 계산을 옮겨 쓴 것이고, `session-diff.ts`(354줄)와 `domain/git-diff.ts`(123줄)는 unstaged와 staged 두 가지 diff를 만든다. 둘 다 폰만 쓴다. 명령 종류는 `record`라 Pickle의 child가 실행 중이면 child가, 잠들었으면 primary가 답하고 child를 깨우지 않는다.
- **차이:** 조사에서 17건을 찾았다. 미추적 심볼릭 링크(TS는 링크를 따라가 저장소 밖 파일까지 읽는다), 바이너리 판정 범위(TS 1 MiB, Swift와 git은 8,000바이트), 원격 웹 주소(TS에 없다), 경로 인용(`core.quotePath`), 빈 저장소, diff 상한과 타임아웃(TS diff에는 타임아웃이 없다) 등이다. cwd가 저장소의 하위 폴더이면 양쪽 모두 미추적 줄 수를 틀리게 센다.
- **죽은 코드:** Mac의 옛 변경 탭(`PickySessionChangesView`)은 `42e7b41f4`(2026-08-17)부터 호출하는 곳이 없었고, Mac에서 `getSessionDiff`를 보내는 곳은 이것뿐이었다. 3a-1에서 지웠다.

측정(같은 날, 이 Mac의 실제 저장소):

| 항목 | 결과 |
|---|---|
| 칩 계산 한 번(git 실행 시간) | 일반 저장소 77~126 ms, product 저장소 373~534 ms. 어느 프로세스가 돌려도 같은 일이다 |
| 실제 Pickle의 브랜치 diff | 0~122 KB. JSON으로 만들고 읽는 데 1 ms 미만 |
| 큰 범위 diff (picky) | 최근 100커밋 2 MB(파일 335개), 200커밋 5 MB(683개), 300커밋 31 MB(1,324개). 지금 리뷰 창은 상한 없이 전부 읽는다 |
| 큰 메시지 하나의 비용 | 5 MB diff에서 Node가 나누고 직렬화하고 파싱하는 데 약 28 ms, 앱의 Swift 디코딩 16~33 ms. Host는 모든 데몬 메시지를 파싱하고(원문은 그대로 넘긴다), 앱은 메시지를 하나씩 디코딩한 뒤 다음 것을 받으므로 그동안 HUD 이벤트가 밀린다. 앱이 받는 메시지 상한은 16 MB다 |
| 디코딩 형식 비교 (Swift, 2 MB) | 파일마다 patch 문자열 6.5~12 ms, hunk마다 줄 배열 11 ms. 경로 2.7만 개를 배열로 받으면 6.5 ms, 한 문자열로 받아 나누면 28 ms |
| 계산을 돌리는 루프의 지연 (칩 계산 5회 연속, 1 ms 타이머) | 메인 스레드에서 돌리면 p99 2.9~7.5 ms, 최대 8~40 ms. 미추적 파일 500개(각 200 KB) 최악 사례는 p99 315 ms, 최대 469 ms. 작업 스레드(worker thread)로 옮기면 p99 0.9~4.8 ms, 최대 3~15 ms이고 최악 사례도 최대 3.5 ms다. 대조로 같은 계산을 아예 다른 프로세스에서 돌려도 이 루프는 p99 2.7~4.3 ms, 최대 10~52 ms였다. 작업 스레드에서 남는 지연은 git이 코어를 쓰며 생기는 시스템 경합이다 |
| 작업 스레드가 만든 5 MB 결과를 512 KiB 조각 10개로 받기 | 받는 쪽 메인 루프 지연 최대 2 ms, 전체 42 ms |

### 7.2 3a 결정 (2026-10-24, 반대 검토 반영)

| # | 결정 | 선택지 | 정한 것(유지보수 최선안) |
|---|---|---|---|
| 1 | git을 어느 프로세스가 돌리나 | A. 세션의 쓰기 권한을 가진 데몬(`record` 명령) / B. 늘 primary / C. Host 메인 스레드 / D. Host의 작업 스레드 / E. Host가 띄우는 git 전용 프로세스 | D. 리뷰 계산은 Pi도 세션 런타임도 쓰지 않는 제품 기능이라 코어인 Host에 둔다. Host는 앱과 수명이 같아서 잠든 Pickle을 깨우지 않고, child가 유휴 해제돼도 진행 중인 push가 끊기지 않는다. git 실행, 파일 읽기, 파싱, JSON, 지문은 작업 스레드가 하고, 메인 스레드는 다 만든 조각을 소켓에 보내기만 한다. 7.1 측정대로 이렇게 하면 HUD 중계 루프가 받는 영향이 계산을 다른 프로세스에서 돌릴 때와 같다. A는 스트리밍 중인 child의 루프에서 칩을 5초마다 계산하고, 진행 중인 저장소 작업이 유휴 해제를 막아야 하며, Host가 데몬이 보낸 큰 결과를 다시 파싱한다. B는 실행 중인 child 세션의 기록이 없다. C는 HUD 중계 루프를 최대 수십 ms, 최악 469 ms 멈춘다. E는 D와 같은 격리를 얻으려고 프로세스 수명 관리를 하나 더 만든다 |
| 2 | 저장소를 무엇으로 가리키나 | A. 세션 id(답하는 쪽이 기록에서 작업 폴더를 찾음) / B. 작업 폴더 | B. 칩 캐시는 지금도 작업 폴더 단위이고, 클라이언트는 카드의 작업 폴더를 이미 안다. Host가 세션 기록을 따로 들고 있을 필요가 없다. 로컬 클라이언트(앱, CLI, 게이트웨이)는 이미 같은 사용자 권한으로 무엇이든 실행할 수 있어 접근 범위가 넓어지지 않는다. 폰에는 폴더와 파일 질의를 열지 않고, 게이트웨이가 방의 작업 폴더로만 묻는다(3a-5) |
| 3 | 큰 결과를 어떻게 보내나 | A. 메시지 하나와 상한(지금 폰의 2 MiB) / B. 파일 몇 개씩 다시 요청 / C. 결과 문서를 512 KiB 조각으로 나눠 보내고, 받는 쪽이 다 모은 뒤 수신 루프 밖에서 디코딩 / D. 별도 HTTP 채널 | C. A는 큰 리뷰에서 지금보다 덜 보여 준다. B는 조각마다 git을 다시 돌리고, 그사이 작업 트리가 바뀌면 조각끼리 맞지 않는다. D는 두 번째 전송 경로와 인증이 생긴다. C는 지금 보이는 내용을 그대로 두면서 메시지 하나의 처리 시간을 몇 ms로 묶고, 큰 디코딩을 HUD 이벤트 경로 밖으로 뺀다. 문서 전체 상한은 64 MiB(측정한 최대 31 MB의 두 배)이고, 넘으면 `resultTooLarge`로 답한다. Host는 앞 조각의 소켓 전송이 끝나야 다음 조각을 보내서, HUD 이벤트가 조각 여러 개 뒤에 줄 서지 않게 한다. 취소 명령이 있고, 연결이 끊기면 진행 중인 요청은 모두 실패로 끝난다. diff, 파일 목록, 파일 내용에 같은 방식을 쓴다 |
| 4 | 명령 모양 | A. 읽을 것마다 명령 하나 / B. 읽기 명령 하나(`queryRepository`, 안쪽 `kind`로 나눔), 취소 명령, push·pull 명령 하나(`runRepositoryRemote`) | B. Host 명령 표와 Swift 명령 목록이 몇 줄만 는다. 읽을 것이 늘어도 Host의 라우팅은 고치지 않는다. 읽기와 저장소를 바꾸는 일은 명령을 나눠 둔다 |
| 5 | diff를 어떤 모양으로 보내나 | A. git patch 원문(클라이언트마다 파서) / B. 파일과 hunk로 나눈 구조, 줄은 표시 문자(`+`, `-`, 공백)가 붙은 문자열 배열 / C. 줄마다 번호까지 단 객체 | B. 파일 머리, 경로 인용, 이름 바꾸기, 바이너리 표시, `@@` 줄 수 같은 어려운 해석은 TS 한 곳에 남고, 클라이언트는 줄 번호만 센다. 디코딩 비용은 원문과 비슷하다(7.1). C는 줄마다 객체가 생겨 메시지가 커진다. 같은 경로의 두 항목(파일 종류가 바뀐 경우)은 TS가 하나로 합친다. 사이드바 순서는 화면 규칙이라 앱에 남긴다 |
| 6 | 리뷰 창의 10초 확인 | A. 지금처럼 다시 다 받아 비교 / B. 결과마다 지문(sha256)을 붙이고, 확인할 때는 지문만 받는다 | B. A면 열린 리뷰 창이 10초마다 diff 전체를 소켓으로 받는다. 지금처럼 다섯 가지(저장소 정보, 커밋 목록, 작업 트리 diff, 파일 목록, 열린 파일)를 따로 비교하고, 각각 지문만 달라고 같은 질의를 보낸다. 바뀌지 않은 저장소를 두 번 읽으면 지문이 같아야 하므로, 문서의 키 순서와 항목 순서를 고정한다(완료 순서가 아니라 git 출력 순서) |
| 7 | 파일 읽기(작업 트리와 커밋의 파일, 파일 목록) | A. 앱에 남긴다 / B. 같은 읽기 명령으로 옮기고 요청한 폴더의 저장소 안으로 막는다 | B. 커밋 시점의 파일은 git으로 읽으므로 어차피 옮겨야 하고, 새 클라이언트도 같은 것을 받는다. 경로는 지금 Swift처럼 realpath로 저장소 안인지 확인한다(저장소가 아닌 폴더는 그 폴더 안). 게이트웨이에는 열지 않아서 폰은 지금처럼 대화에 나온 파일만 본다 |
| 8 | 범위 | A. 리뷰 창과 칩만 / B. push·pull, PR 배지(gh), 폰까지 | B. 끝나면 `Picky/`가 git과 gh를 실행하지 않고, 가드로 이것을 고정한다. 폰의 요약과 diff도 같은 Host 질의로 옮기고 데몬 명령 `getSessionDiff`·`getSessionGitSummary`를 지워서 TS 구현도 한 벌만 남긴다 |

옮기는 규칙: Mac의 지금 동작을 기준으로 TS를 맞춘다. 예외는 둘이다. 원격이 웹 주소가 아닐 때 저장소 이름은 TS처럼 원격 이름을 쓴다. 하위 폴더 cwd의 미추적 줄 수는 양쪽 다 틀려서 고친다. 둘 다 이동과 따로 커밋하고 7.5에 기록한다. 칩은 지금처럼 앱이 같은 주기로 요청하고, 작업 폴더 단위 캐시를 남겨 첫 화면에 마지막 값을 바로 그린다. 세션 프로젝션에 git 값을 실어 보내는 방식은 Host가 모든 Pickle의 저장소를 계속 살펴야 해서 하지 않는다.

명령 초안(3a-3에서 확정한다):

```text
queryRepository { cwd, requestId, query, fingerprintOnly?, limits? }
  query.kind: summary | probe | diff { scope, baseCommit? } | commits { branch?, hashesOnly? } | branches
            | workingTreeSummary | files { revision } | file { path, revision } | pullRequests (3a-6)
cancelRepositoryQuery { requestId }
repositoryResult { requestId, part, final, body, fingerprint? }   body를 이으면 결과 문서 하나, 실패는 문서 안의 error
runRepositoryRemote { cwd, requestId, action: push | pull }
repositoryRemoteResult { requestId, exitCode, output }
```

`limits`는 폰처럼 작은 결과만 받을 클라이언트가 쓴다(파일당·전체 바이트, 파일 수).

### 7.3 3a 하위 단계

하나가 끝날 때마다 검증하고 커밋한다.

| 하위 단계 | 내용 | 끝났다고 보는 기준 |
|---|---|---|
| 3a-1 죽은 변경 탭 지우기 (완료) | `PickySessionChangesView`와 그것만 쓰는 저장소·요청·표시 정책·문구·테스트를 지운다. 폰이 쓰는 `getSessionDiff` 와이어 모델은 남긴다 | 앱 동작이 같고, Mac에서 `getSessionDiff`를 보내는 코드가 없다 |
| 3a-2 TS 저장소 서비스 (완료) | 세 묶음으로 나눈다. (a) 순수 파서: unified diff를 파일과 hunk로(`PickyUnifiedDiffParser`를 옮김), numstat, status, 커밋 기록, 브랜치, 원격 웹 주소. (b) 프로세스 실행기: 자기 프로세스 그룹, 타임아웃이면 SIGTERM 다음 SIGKILL로 손자 프로세스까지 끝냄, 출력 상한, Swift와 같은 동시 실행 폭(칩 2, 리뷰 2, push·pull 2), 취소. (c) 서비스: 질의 전부와 미추적 파일, 파일 읽기, 저장소가 아닌 폴더 훑기, 결정적인 문서와 지문. 그리고 시드 저장소 시나리오 fixture(`contracts/repository/`, 만드는 순서와 기대 결과)와, 같은 fixture를 지금 Swift 구현으로 돌리는 Swift 테스트. 아직 어디에도 연결하지 않는다 | TS 서비스와 지금 Swift 구현이 같은 시나리오 fixture를 통과한다(CRLF, 끝 줄바꿈 없음, 인용 경로, 이름 바꾸기, 모드만 바뀜, 파일 종류 바뀜, 바이너리, 비 UTF-8, 심볼릭 링크, 빈 저장소, 하위 폴더 cwd). 바뀌지 않은 저장소를 두 번 읽으면 지문이 같다(미추적 파일 수백 개 포함). 실행기 테스트가 손자 프로세스 종료와 동시 실행 폭을 확인한다. 이 Mac의 실제 저장소 비교는 보조 증거로 7.5에 남긴다 |
| 3a-3 Host와 리뷰 창 (완료) | Host에 작업 스레드를 붙인다(처음 요청 때 띄우고 60초 쉬면 내림, 메모리 상한, 스레드가 죽으면 진행 중 요청만 실패하고 다음 요청에 새로 띄움, Host가 끝날 때 git 프로세스 그룹 정리). 위 명령과 조각 전송, Host 명령 표, 계약 fixture(조각 순서, 취소, 연결 끊김, 같은 requestId)를 만든다. Swift에는 와이어 모델과 요청 중개(종류별 시간 제한, 연결이 끊기면 실패, 수신 루프 밖 디코딩), `PickyReviewLoading`을 구현하는 Host 로더를 만들고 리뷰 창을 바꾼다. 10초 확인은 지문으로 한다. 다음 커밋에서 Swift의 리뷰 git 코드와 diff 파서를 지운다 | 리뷰 창 테스트가 통과하고 실제 저장소에서 창 내용이 전과 같다. 실제 Host와 mock 런타임 스트리밍 세션에서, 5 MB diff를 받는 동안 HUD 이벤트 p99 증가가 6.2 방식으로 5 ms 이하이고 프레임 손실이 없다. 창을 여는 시간을 전후로 재서 기록한다 |
| 3a-4 칩과 push·pull (완료) | 칩 요약을 같은 명령으로 받고 앱 캐시는 남긴다. push와 pull은 `runRepositoryRemote`로 보낸다. 앱의 git 실행 코드는 현장 확인 뒤 한 번에 지우고(리뷰 쪽과 칩·push·pull), `gh` 도우미만 3a-6까지 남긴다 | 칩 값이 시나리오 fixture와 같다. 새로 고침 시간 중간값 증가가 10 ms 이하다. 스트리밍 세션의 칩이 5초마다 새로 고치는 동안 HUD 이벤트 p99 증가가 5 ms 이하다. push·pull 실패 알림이 그대로 뜨고, 앱을 다시 켠 뒤 실제 push와 pull이 된다(SSH 에이전트, credential helper) |
| 3a-5 폰도 같은 질의로 (완료: 3a-5a, 3a-5b-1, 3a-5b-2, 3a-5c) | 게이트웨이가 방의 작업 폴더로 Host에 묻고, requestId로 답을 맞추고, 조각을 모으고, 폰 상한(`limits`)을 건다. 데몬 명령 `getSessionDiff`·`getSessionGitSummary`와 결과 이벤트, Swift 와이어 모델, 계약 fixture, 옛 TS git 코드를 지운다 | 게이트웨이 종단 테스트가 통과한다. git을 실행하는 TS 코드가 한 벌이다. 폰에서 값이 바뀌는 곳(7.1의 차이 가운데 TS 쪽)을 기록한다 |
| 3a-6 PR 배지와 가드 (완료) | gh 실행과 PR 후보 고르기를 Host로 옮긴다. PATH는 앱처럼 보강하고, gh가 없으면 지금처럼 조용히 배지를 감춘다. 후보 고르기에 쓰는 세션 정보는 요청에 싣는다. `Picky/`에서 git·gh 프로세스를 만들지 못하게 가드를 넣는다 | 배지가 전과 같고, 가드가 pre-push에서 돈다 |

### 7.4 3a 위험과 대응

1. **HUD 이벤트가 밀림.** 계산은 작업 스레드에서 하고, 결과는 512 KiB 조각으로 하나씩 보낸다. 앱은 다 모은 뒤 수신 루프 밖에서 디코딩한다. 3a-3과 3a-4의 기준대로 실제 Host에서 잰다.
2. **칩이 늦게 그려짐.** 앱 캐시로 첫 화면에 마지막 값을 그리고, 새로 고침 시간을 바꾸기 전후로 잰다.
3. **옮기면서 동작이 바뀜.** 바꾸기 전에 TS와 Swift가 같은 시나리오 fixture를 통과하게 한다. Mac 리뷰 창 테스트는 가짜 로더를 쓰므로 그대로 쓴다.
4. **Host가 불안정해짐.** Host는 모든 세션을 중계하므로 저장소 코드의 실패가 중계로 번지면 안 된다. 작업 스레드에 메모리 상한을 두고, 결과 문서는 64 MiB, git 명령 출력도 상한을 둔다. 스레드가 죽으면 그 스레드의 요청만 실패하고 다음 요청에 새로 뜬다. git은 자기 프로세스 그룹에서 돌아 타임아웃과 Host 종료 때 손자 프로세스까지 끝난다.
5. **파일 읽기 경계.** 저장소 밖 경로와 밖을 가리키는 심볼릭 링크를 거절하는 테스트를 둔다. 읽기 명령은 게이트웨이에 열지 않는다.
6. **push·pull과 gh 자격 증명.** Host는 앱의 환경 변수 전체에 `/opt/homebrew/bin` 등을 더한 PATH를 받는다(`PickyAgentDaemonLauncher.baseLaunchEnvironment`). `SSH_AUTH_SOCK`도 그대로 넘어간다. credential helper와 gh의 키체인 항목은 git과 gh가 스스로 읽으므로 부모 프로세스가 바뀌어도 같다. 3a-4와 3a-6에서 앱을 다시 켠 뒤 실제 push와 배지로 확인한다.
7. **답이 오지 않음.** 지금 앱의 요청에는 시간 제한이 없다. 새 요청 중개에는 종류별 시간 제한을 두고, 연결이 끊기거나 작업 스레드가 죽어도 실패로 끝낸다. 리뷰 창은 기존 오류 상태로 보인다.
8. **Host가 다시 뜨는 중의 요청.** 연결이 끊기면서 실패로 끝나고 다음 새로 고침에서 다시 묻는다. 도중에 끊긴 push는 실패로 알린다(원격의 ref 갱신은 되거나 안 되거나 둘 중 하나다).

### 7.5 3a 진행 기록

- **3a 조사, 측정, 반대 검토 (2026-10-24):** Swift와 agentd·폰 양쪽을 조사하고 실제 저장소에서 쟀다(7.1). 첫 설계는 세션의 쓰기 권한을 가진 데몬이 git을 돌리는 안이었다. 반대 검토는 "골격은 맞지만 빈틈이 있다"고 봤고, 막는 문제가 둘이었다. 스트리밍 중인 child의 루프에서 칩을 5초마다 계산한다는 것, 진행 중인 push가 child의 유휴 해제를 막지 못한다는 것이다. 측정해 보니 메인 스레드 계산은 실제로 루프를 최대 8~40 ms(최악 469 ms) 멈췄다. 그래서 결정 1을 Host의 작업 스레드로, 결정 2를 작업 폴더로 바꿨다. 나머지 지적은 결정 3(상한, 취소, 연결 끊김), 결정 6(질의별로 결정적인 지문), 3a-2(시나리오 fixture와 Swift 대조), 3a-5(게이트웨이가 requestId로 답을 맞추고 조각을 모음), 3a-6(gh의 PATH)에 반영했다.
- **3a-1 (`e3678567c`):** 옛 변경 탭과 그것만 쓰던 코드를 지웠다(13개 파일, 733줄). 폰 화면이 쓰는 `hud.changes.*` 문구 8개는 남겼다.
- **3a-2 (2026-10-24):** 세 묶음을 나란히 만들고 서비스를 붙였다. 순수 파서(`745cdbbab`, `agentd/src/domain/repository/`), 프로세스 실행기(`9584854f6`, `agentd/src/host/repository/process-runner.ts`), 지금 Swift 구현의 답을 기록한 시나리오 24개와 질의 196개(`3696e1432`, `contracts/repository/`, 같은 파일을 Swift로 다시 돌리는 `PickyTests/PickyRepositoryScenarioOracleTests.swift`), 서비스(`b8913e78f`)다. 서비스는 196개 가운데 195개에서 Swift와 같은 답을 냈다. 남은 하나는 이름의 유니코드 정규화 차이다. Foundation의 폴더 훑기는 분해형(NFD) 이름을 내고 APFS는 두 형태를 같은 이름으로 본다. 일부러 Swift와 다르게 둔 것은 셋이다.
  - git 명령 하나가 타임아웃, 취소, 출력 상한으로 끝나면 질의 전체가 `gitFailed`나 `resultTooLarge`로 끝난다. Swift는 남은 값으로 답했다. 일부만 채운 답에 지문이 붙으면 10초 확인이 틀린 기준으로 비교하기 때문이다.
  - `-`로 시작하는 리비전은 git 옵션으로 읽히지 않게 거절한다.
  - 제목이 CR로 끝나는 커밋은 TS가 numstat을 그대로 센다. Swift는 그 줄을 다음 줄과 합쳐 변경 파일 수를 0으로 셌다.
- **3a-3a (2026-10-24):** Host가 작업 스레드에서 저장소 질의에 답한다. 커밋은 Host가 직접 답하는 명령의 처리 표(`0fa747f91`, 동작이 같은 이동), 프로토콜과 작업 스레드와 조각 전송(`942ac2c0e`, `agentd/src/host/repository-protocol.ts`, fixture 17개 `contracts/repository-protocol/`), 연결(`41cf05cb8`)이다. 클라이언트는 `repository` capability를 등록하고 묻는다. 정한 값은 이렇다.
  - 작업 스레드의 메모리 상한은 1 GiB다. 64 MiB 바로 아래(63.5 MB) 답이 이 상한 안에서 0.55초에 나왔다.
  - 아무 질의도 없이 60초가 지나면 스레드를 내린다.
  - 조각은 512K UTF-16 단위이고, 서로게이트 쌍을 가르지 않는다. 다음 조각은 클라이언트 송신 버퍼가 1 MiB 아래일 때 보낸다.
  - 60초 동안 아무것도 받아 가지 않는 클라이언트의 질의는 `repositoryUnavailable`로 끝낸다. 같은 명령 id를 두 번 쓰면 거절한다.
  - tsx로 띄운 Host(개발 빌드와 테스트)에서는 작업 스레드가 tsx의 로더를 물려받지 못해, 스레드 안에서 tsx를 먼저 등록한 뒤 TS 진입점을 부른다. 패키지 앱은 컴파일된 JS를 바로 띄운다.

  측정(`/private/tmp/picky-step2/measure-host/results-3a3.md`, 2d와 같은 방식): 실제 Host, 초당 약 148 프레임, 조건마다 세 번. 두 번째 클라이언트가 2초마다 5.67 MB 답(조각 11개)을 받는 동안 HUD 프레임의 p99 지연 증가는 0.86~1.06 ms였다. 그 클라이언트가 없을 때는 0.25~0.52 ms였다. 늘어난 것은 0.54 ms로 기준(5 ms) 안이고, 잃은 프레임은 없었다. 실수로 들어간 56 MB 답에서도 p99는 1.65 ms였지만, 그때 Host 프로세스 메모리가 1.1 GB까지 올랐다.

  아직 아무 클라이언트도 이 질의를 보내지 않는 상태로 0.18.10-beta.1에 들어갔다. 3a-2 리뷰(2026-10-24)는 "고칠 것이 있지만 준비됨"이었다. 리뷰 창을 바꾸기 전에 고칠 것은 다섯 가지다.
  - 64 MiB 상한이 문서를 다 만든 뒤에야 걸린다. 미추적 파일 500개를 1 MiB씩 읽으면 그 전에 스레드 메모리가 먼저 찬다.
  - 끝난 프로세스의 번호로 SIGKILL을 한 번 더 보낸다.
  - OS가 작업 스레드를 죽이면 그 스레드가 띄운 git이 남는다.
  - 저장소가 아닌 폴더의 파일 목록이 macOS의 숨김 플래그(`~/Library`)와 패키지(`.app`, Keynote 문서)를 거르지 않는다. 이 Mac의 Pickle 95개 가운데 2개가 홈 폴더에서 일한다.
  - 위의 정규화 차이를 비교 규칙으로 정한다.

  `cwd`는 제한하지 않는다. Host의 로컬 클라이언트는 이미 같은 사용자 권한으로 무엇이든 실행할 수 있어 접근 범위가 넓어지지 않는다. 폰에 대해서는 게이트웨이가 방의 폴더로만 묻는다(3a-5).

- **3a-3b (2026-10-24):** 리뷰 창이 git을 직접 돌리지 않고 Host에 묻는다. 커밋은 와이어 모델과 요청 중개와 router 연결(`4861ec837`), Host 로더와 창 전환(`7533019f4`)이다. 정한 값은 이렇다.
  - 요청 중개는 view model이 아니라 `PickyAgentClientRouter`가 가진다(`repositoryQueries`). router가 `repositoryResult`와 중개가 보낸 명령의 `error`를 받아 중개에 넘기고 다른 구독자에게는 내보내지 않는다. `CompanionManager`는 `error` 이벤트를 에이전트 응답의 실패로 읽기 때문에, 거절된 git 질문이 그대로 퍼지면 진행 중인 응답을 끝내 버린다. 연결이 끊기면(`.disconnected`) 기다리던 요청은 모두 실패한다. 취소한 질의와 클라이언트가 끊긴 질의에는 Host가 답하지 않기 때문이다.
  - 시간 제한은 작은 질의(probe, 커밋, 브랜치, 작업 폴더 요약) 60초, 큰 질의(diff, 파일 목록, 파일) 120초다. Host는 git 명령 하나를 30초에 스스로 끝내고 `gitFailed`로 답하므로, 이 값은 Host가 답을 멈췄을 때 창을 풀어 주는 안전망이다.
  - `probe`는 던질 수 있게 바꿨다. Host가 답하지 않을 때 "저장소가 아닌 폴더"처럼 보이지 않고, 창이 읽기 실패와 새로 고침 버튼을 보여 준다. 폴더가 없으면 전처럼 nil이다.
  - 64 MiB를 넘는 답(`resultTooLarge`)은 새 오류 문구(`hud.review.error.tooLarge`)로 보여 준다. Swift에는 없던 상한이라 새 사용자 노출 상태다.
  - 10초 확인은 큰 답 셋(diff, 파일 목록, 열린 파일)을 지문으로 비교한다. 로더는 돌려준 전체 답의 지문을 그 답으로 만든 값과 함께 기억하고, 창이 지금 그 값을 보여 줄 때만 지문을 믿는다. 아니면 전체를 읽어 값을 비교한다. probe와 커밋 해시는 작아서 값으로 비교한다.
  - 한 번 여는 순서와 한 번 확인한 시간을 로더가 한 줄씩 기록한다(`review load ...`, `review check ...`: 질의 종류별 ms와 크기, 저장소 폴더 이름만).

  창을 여는 시간(5개 저장소, 각 5회, 중앙값 ms, 임시 XCTest와 앱이 소스에서 띄운 Host. 방법과 원본은 `/private/tmp/picky-step2/s3a3b-timing.md`). 각 칸은 전(앱의 git) -> Host(3a-3b 직후) -> Host(`perf: stop re-probing the repository on every review query` 이후)이고, 괄호는 수정 후와 같은 실행에서 잰 앱의 git이다. 두 번째 실행은 기계가 덜 바빠서 git 쪽도 절반 가까이 줄었으므로, 실행 사이가 아니라 괄호와 비교한다.

  | 저장소 | 파일 수 | 열기 | 변경 확인 |
  |---|---|---|---|
  | picky | 3,046 | 635 -> 696 -> 321 (git 340) | 262 -> 356 -> 101 (git 124) |
  | product/com-2605-settlement | 26,513 | 1,715 -> 1,659 -> 973 (git 1,079) | 861 -> 759 -> 416 (git 523) |
  | cloudflare/blog-generator-main-category | 4,616 | 878 -> 876 -> 401 (git 429) | 392 -> 461 -> 137 (git 157) |
  | picky/speechanalyzer-local-stt | 1,083 | 528 -> 837 -> 278 (git 235) | 261 -> 433 -> 125 (git 99) |
  | lambda/slack-deploy-assignee | 969 | 574 -> 639 -> 289 (git 232) | 227 -> 349 -> 137 (git 97) |

  원인은 Host가 `summary`를 뺀 모든 질의마다 probe(git 프로세스 5개, 작은 저장소에서 40~70 ms)를 다시 돌린 것이다. 창은 이미 probe 답을 갖고 있으므로 이제 `summary`와 `probe`를 뺀 질의는 그 답(`repository`: `isGitRepository`, `baseRef`, `baseCommit`)과 probe의 `root`를 함께 보내고, 서비스는 폴더가 있는지만 확인한 채 git을 띄우지 않는다. 클라이언트가 보낸 `baseRef`, `baseCommit`, 브랜치 이름은 git에 리비전으로 닿으므로 `-`로 시작하거나 `..`, 공백, 제어 문자를 담으면 git 전에 `gitFailed`로 거절한다(앱에서는 아직 나가지 않은 프로토콜이라 호환 경로는 없다). 수정 후 Host는 같은 실행의 앱 git과 비교해 열기가 -10 %~+25 %, 변경 확인이 -20 %~+41 %(작은 저장소에서 25~40 ms)이고 큰 저장소에서는 오히려 빠르다. 변경 확인이 줄이는 것은 10초마다 받던 diff와 목록의 전송과 디코딩이다. 3a-3c에서 Swift git 코드를 지우기 전에 실제 앱에서 창 내용이 전과 같은지 사용자가 확인해야 한다(앱을 다시 켜야 한다).

- **3a-3b 리뷰 수정 (2026-10-24):** 리뷰는 "고칠 것이 있다"였고 큰 문제가 둘이었다. 고친 커밋은 셋이다.
  - `49b211fa5`: 중개가 시간 제한이나 취소로 끝낸 질의에 Host의 `error`가 늦게 오면, 그 오류가 router를 지나 `CompanionManager`에 닿았다. `CompanionManager`는 자기 것이 아닌 오류를 메인 턴의 실패로 읽어 진행 중인 대화를 끝내고 대기 질문과 활동 표시를 지운다. 이제 중개가 보내는 모든 명령의 id가 `repo-`로 시작하고, router는 그 접두사의 `error`를 늦게 온 것까지 모두 가로챈다. 기억할 상태가 없어 새지 않는다.
  - `31a0c1e35`: Host가 답하지 않으면 창에 내부 오류 문구(`PickyRepositoryQueryError error 2`)가 보였다. 새 경우 `hostUnavailable`과 문구(`hud.review.error.hostUnavailable`)로 바꿨다. 취소된 읽기는 아무것도 보이지 않는다.
  - `3ea914a1d`: 로더가 기억하는 답을 종류마다 하나로 줄이고 창을 닫으면 비운다. probe가 실패해도 보기 모드를 바꾸지 않고 타임라인에도 실패를 보인다. 창을 닫으면 진행 중인 변경 확인도 취소한다.
  - 남긴 것: 변경 확인 순서가 `PickyReviewChangeCheck.differs`와 Host 로더에 두 벌 있다. 옛 로더를 지울 때 하나로 합친다. `CompanionManager`가 남의 오류에 반응하는 것은 3a 전부터 있던 문제라 따로 다룬다(Pickle 명령의 거절도 메인 에이전트의 대기 질문을 지울 수 있다).

- **3a-4 (2026-10-24):** HUD 칩과 push·pull이 git을 직접 돌리지 않고 Host에 묻는다. 커밋은 Host 쪽(`8d0979e79`: `runRepositoryRemote`와 `repositoryRemoteResult`, 취소하지 않는 push·pull), 앱의 와이어 모델(`67cc8c1b0`, 계약 테스트가 새 fixture 두 개를 알게 해 main을 초록으로 되돌림), 칩과 PR 배지(`b29d518c7`), push·pull(`c52457394`)이다. 정한 값은 이렇다.
  - 칩의 새로 고침 캐시는 앱이 연결을 넘기면(`PickyGitRepositoryStatus.useHost`, 시작할 때 리뷰 창과 같은 중개를 넘김) Host의 `summary`로 읽는다. 연결이 없는 테스트와 미리보기는 전처럼 앱에서 git을 돌린다. 문서의 모든 필드(웹 주소 포함)가 `PickyGitRepositoryStatus`로 그대로 바뀐다.
  - 캐시에 결과가 하나 늘었다(`unavailable`). Host가 답하지 않거나 읽을 수 없는 답을 주면 캐시는 마지막 칩을 그대로 두고, 그 시각도 바꾸지 않아 다음 새로 고침이 다시 묻는다. 끊긴 연결이 칩을 지우지 않게 하려는 것이다. 처음부터 답을 못 받았다면 칩이 없는 상태를 기억하지 않고 다음에 다시 묻는다. Host가 `notGitRepository`나 `folderMissing`이라고 답한 폴더는 전처럼 칩이 없다. 상대 경로 폴더는 Host가 자기 폴더 기준으로 읽으므로 묻지 않고 칩이 없는 것으로 본다.
  - PR 배지의 폴더 기준 미리 읽기는 `loadSynchronously`를 git 큐에서 부르지 않고 칩의 로더를 기다린 뒤, `gh` 실행에만 큐 자리를 쓴다. 배지 동작은 그대로다. `gh`는 3a-6에서 옮긴다.
  - push·pull은 `runRepositoryRemote`로 보내고 git의 종료 코드와 출력을 받는다. 중개는 결과, 그 id의 `error`, 연결 끊김, 330초 안전망(Host의 300초보다 길게) 가운데 하나로 기다림을 끝낸다. 호출한 Task가 취소돼도, 시간 제한이 지나도, 연결이 끊겨도 취소 명령은 보내지 않는다. Host가 클라이언트 때문에 push를 끊지 않고, 반쯤 끊긴 push가 읽는 사람 없는 결과보다 나쁘기 때문이다.
  - 앱이 끝을 알 수 없을 때는 실패라고 하지 않는다. 연결이 끊겼거나, 시간 제한이 지났거나, Host의 작업 스레드가 push 도중 죽었으면(`repositoryUnavailable`) git은 잘 끝났을 수도 있다. 이때는 알림 없이 칩만 새로 고쳐 실제 상태를 보여 준다. Host가 거절했거나 명령이 앱 밖으로 나가지 못했다면 git이 돌지 않은 것이므로 전처럼 실패 알림을 띄운다. 알림 문구는 그대로이고 git의 출력은 보이지 않는다. 진행 중 표시, 캐시 무효화, 새로 고침은 전과 같다.
  - 옛 코드(`loadSynchronously`, `runCommand`, 프로세스 도우미)는 지우지 않았다. 필드 비교, 오라클 테스트, `gh` 배지가 아직 쓴다. 3a-3c에서 리뷰 쪽 git 코드를 지울 때 함께 정리하고, 마지막 사용처는 3a-6이다. 위 표의 "앱의 git 실행 코드를 지운다"는 그때 끝난다.

  새로 고침 시간(5개 저장소, 각 20회, 같은 실행에서 옛 경로와 번갈아 잼, 임시 XCTest와 앱이 소스에서 띄운 Host. 방법과 원본은 `/private/tmp/picky-step2/s3a3b-timing.md`의 "3a-4 chip"). 중앙값 / p90, ms:

  | 저장소 | 전(앱의 git) | 후(Host) | 중앙값 변화 |
  |---|---|---|---|
  | picky | 150.8 / 164.1 | 110.4 / 123.0 | -40.4 |
  | product/com-2605-settlement | 482.2 / 534.4 | 334.4 / 354.0 | -147.8 |
  | cloudflare/blog-generator-main-category | 163.6 / 171.6 | 113.5 / 122.6 | -50.1 |
  | picky/speechanalyzer-local-stt | 108.0 / 113.2 | 77.0 / 80.1 | -31.0 |
  | lambda/slack-deploy-assignee | 114.3 / 119.5 | 77.6 / 86.3 | -36.7 |

  기준(중앙값 증가 10 ms 이하)을 다섯 곳 모두 넘었고 100쌍 모두 두 경로의 `PickyGitRepositoryStatus`가 같았다. 왜 Host가 빠른지는 조사하지 않았다. 칩이 5초마다 새로 고치는 동안의 HUD p99는 Host 쪽에서 잰 값(`/private/tmp/picky-step2/measure-host/results-3a4.md`)을 따른다. 스트리밍 중 두 번째 클라이언트가 5초마다 `summary`를 물을 때 p99는 -0.10 ms였고 잃은 프레임이 없었으며, `summary`는 Host를 거쳐도 서비스를 바로 부르는 것보다 중앙값 0.3~1.3 ms만 더 걸렸다. 앱 안에서 칩 새로 고침 도중 HUD 프레임을 따로 재지는 않았다.

  테스트는 기록된 `summary` 답이 그대로 같은 칩으로 바뀌고 다시 문서로 돌아오는지, 실제 새로 고침 캐시에서 Host가 실패해도 칩이 남고 다음 새로 고침이 다시 묻는지, 중개가 push 결과·취소하지 않음·끊김·오류 뒤 늦은 결과·시간 제한·보내기 실패를 맞게 다루는지, router가 결과와 늦은 거절을 중개에만 넘기는지, 사용자에게 무엇을 알리는지(성공, git 실패, 끝을 모름, 실행 안 됨)를 본다.

  아직 하지 않은 것은 실제 앱 확인이다. 앱을 다시 켠 뒤 (1) 칩 값이 전과 같은지, (2) 실제 push와 pull이 되는지(SSH 에이전트, credential helper. Host의 환경은 앱의 환경을 그대로 받는다), (3) 실패했을 때 알림이 뜨는지, (4) push 도중 앱을 끊었을 때 칩이 실제 상태를 보여 주는지를 사용자와 함께 확인해야 한다.

- **3a-6 (2026-10-24):** PR 배지가 `gh`를 직접 돌리지 않고 Host에 묻는다. 커밋은 네 개다. Swift 정책이 내는 답을 기록한 공유 사례와 그 Swift 재생 테스트(`954ac0317`, `contracts/repository/pull-requests.json`), TS 정책(`99bdce1f7`, `agentd/src/domain/repository/pull-request.ts`), Host 질의와 앱의 와이어 모델(`8206c9632`), 배지 전환(`6b117bc80`)이다. 정한 값은 이렇다.
  - 사례 51개와 `gh` 인자 9개가 Swift 정책을 그대로 기록했고, TS 정책이 같은 파일을 통과한다. 후보 고르기의 모든 단계(저장소와 브랜치가 맞는 유일한 행, 저장소 주인의 유일한 활성 행, 아티팩트 링크가 가리키는 유일한 행, 주인의 유일한 행), 재사용된 브랜치 이름, 포크, 주인이 없는 행, 상태 매핑 전부, 읽을 수 없는 출력, 엔터프라이즈 호스트를 담았다. 고르는 단계를 하나씩 바꾼 변이 넷이 모두 이 테스트에서 걸렸다.
  - 질의는 `pullRequest { repositoryURL, branch, artifactURLs }`이고 `cwd`는 세션 폴더다. 답은 `{ kind: "pullRequest", pullRequest? }`다. `summary` 레인에서 `gh pr list`를 6초 제한으로 돌리고(`PULL_REQUEST_TIMEOUT_MS`), PATH는 다른 도구와 같은 `tool-path.ts`다. `gh`가 없거나, 로그인이 안 됐거나, 오프라인이거나, 시간이 넘었거나, 출력을 읽을 수 없으면 모두 "PR 없음"이다. 앱이 전에 하던 대로다.
  - 거절은 둘이다. 스키마는 필드 형태를 거절하고(`invalidCommand`), 서비스는 `gh`를 띄우기 전에 옵션이나 범위로 읽힐 브랜치(`-`로 시작, `..`, 공백)와 http(s) 웹 주소가 아닌 저장소 주소, `-`로 시작하는 주인·이름을 `gitFailed`로 거절한다. 다른 클라이언트 값(`baseRef` 등)과 같은 방식이다. 저장소를 가리키지 않는 주소는 "PR 없음", 없는 폴더는 `folderMissing`이다.
  - 배지는 칩이 쓰는 연결(`PickyGitRepositoryStatus.useHost`)로 묻는다. 캐시(5분)와 미리 읽기 자리는 그대로다. 결과가 하나 늘었다(`unavailable`). Host가 답하지 않거나(끊김, 시간 제한, 거절, 읽을 수 없는 답) 연결이 아직 없으면 배지는 지금 보이는 값을 그대로 두고 캐시에도 쓰지 않아 다음에 다시 묻는다. "PR 없음"은 전처럼 배지를 지운다. 연결이 없는 테스트와 미리보기에는 배지가 없다.
  - 앱의 Swift 정책, `loadSynchronously`, `runGHProcess`는 남겼다. 배지는 쓰지 않고 공유 사례의 Swift 재생이 쓴다. 3a-3c에서 함께 지운다.

  테스트는 `gh`를 어떻게 띄우는지와 실패 일곱 가지, 거절 일곱 가지와 취소(스텁 실행기), 실제 Host에 대역 `gh`를 PATH 맨 앞에 두고 폴더와 인자를 확인하는 것, 스키마의 거절, 로더의 상태 매핑과 보내는 질문, 실패마다 `unavailable`인지, 배지의 캐시가 실패에는 남고 "없음"에는 지워지는지를 본다. 로더가 실패를 "없음"으로 답하게 바꾸면 테스트 둘이 실패한다. 배지 응답 시간은 재지 않았다. 이 질의는 칩의 git 질의와 같은 `summary` 레인(폭 2)을 나눠 쓰므로, 앱을 다시 켠 뒤 PR 배지가 칩보다 눈에 띄게 늦게 뜨는지 한 번 봐야 한다.

  아직 하지 않은 것은 실제 앱 확인이다. 앱을 다시 켠 뒤 (1) PR이 있는 브랜치의 배지가 전과 같은 번호와 상태인지, (2) 재사용된 브랜치 이름과 포크에서 전과 같은 PR이 고르는지, (3) `gh` 로그인이 풀린 상태에서 배지가 조용히 사라지는지, (4) Host가 잠시 끊겼다 돌아올 때 배지가 깜박이지 않는지를 사용자와 함께 확인해야 한다. 3a-3c는 Swift 정책과 `gh` 실행, 프로세스 도우미, 두 재생 테스트를 지우고 `Picky/`가 git·gh 프로세스를 만들지 못하게 가드를 넣는다.

- **3a-3c (2026-10-24):** 앱이 자기 git·gh 코드를 지웠다. 2026-10-24 19:11 KST에 앱을 다시 켠 뒤 사용자가 리뷰 창(`picky`와 `~/Documents/pi-extension`), 칩, PR 배지를 확인했고 값이 전과 같았다. 같은 시간대 Host 로그에는 저장소 질의 91건(칩 60, PR 배지 17, 리뷰 창 14)이 실패나 멈춤 없이 답한 기록이 있다. push와 pull은 현장에서 돌려 보지 못했다(그 시간 Host 로그에 원격 실행이 없다). 앱은 이미 그 둘을 Host로 보내고 있어서 쓰이지 않던 `runCommand`를 지워도 그 경로는 바뀌지 않으며, 사용자가 따로 해 보기로 했다. 이 확인이 앱 코드가 필드 비교와 Swift 오라클(`contracts/repository/` 시나리오 25개를 기록한 코드)을 위해서만 남아 있던 이유의 끝이다. 커밋은 넷이다(각 커밋을 따로 빌드하지는 않았고, 마지막 트리를 빌드해 확인했다).
  - **리뷰 창(`75a30927a`):** `PickyReviewGitService`(406줄), `PickyUnifiedDiffParser`(320줄), `PickyReviewLiveLoader`(`PickyReviewLoading`에서 약 75줄), 시나리오 오라클 테스트(614줄), 지워진 코드의 테스트(`PickyReviewGitServiceTests` 664줄, `PickyUnifiedDiffParserTests` 167줄)를 지웠다. 화면이 아직 쓰는 것은 작은 새 집으로 옮겼다. 한도 넷(`maxListedFiles`, `maxFileBytes`, `maxUntrackedFileBytes`, `maxListedCommits`)은 `PickyReviewLimits`에 두고 각각 본뜬 Host 상수를 주석으로 적었다. "기본 앱으로 열기"의 경로 검사는 `PickyReviewLocalFile.resolvedURL`, 로드 오류는 `PickyReviewLoading.swift`, 빈 트리 해시는 `PickyReviewDiff.emptyTreeHash`다. 변경 표시(`PickyReviewChangeMarks`)가 삭제만 있는 hunk에서 헤더의 시작 줄이 필요해서(hunk 자체 번호로는 모자란다) 헤더 번호를 읽는 `PickyReviewHunk.ranges`를 모델에 두었다. Host 연결이 없을 때(테스트, 미리보기) 창은 폴더를 읽는 대신 `hostUnavailable`로 답하는 `PickyReviewUnavailableLoader`를 쓴다. 오라클이 쓰던 문서 변환기(`PickyRepositoryOracleDocuments`)는 기록된 답을 모델로 읽었다가 다시 쓰는 변환 테스트가 쓰므로 자기 테스트 파일로 옮겼다.
  - **칩, push·pull, PR 배지(`4dfc179cf`):** `PickyGitRepositoryStatus`의 `loadSynchronously`와 그것만 쓰는 git 실행·파서·미추적 줄 세기·원격 주소 변환, git 큐와 시간 제한, 프로세스 도우미, `runCommand`를 지웠다(465줄 줄고 12줄 늘었다). `PickyGitHubPullRequestStatus`에서는 `gh` 실행, 후보 고르기, 저장소 식별 도우미 가운데 Host가 맡는 것, 앱 쪽 JSON 읽기(215줄 줄고 2줄 늘었다)와 임시 `PickyPullRequestCasesOracleTests`(75줄)를 지웠다. 모델, 상태와 표시 변환, 캐시, 미리 읽기 자리, Host 로더는 그대로다. 연결이 없으면 칩은 값이 없고 아무것도 기억하지 않으며(`unavailable`), push·pull은 git이 돌지 않았다고(종료 코드 -1) 답한다. `contracts/repository/pull-requests.json`은 TS 정책이 재생하는 명세로 남는다.
  - **변경 확인(`9b76c62a2`, 3a-3b 리뷰 F4):** 스토어의 확인 순서(`PickyReviewChangeCheck`)와 Host 로더의 복사본을 하나로 합쳤다. 큰 답 셋(diff, 파일 목록, 열린 파일)을 비교하는 방법만 `PickyReviewChangeReads`로 끼워 넣는다. 값으로 비교(전부 다시 읽기)는 가짜 로더와 기본값이 쓰고, 지문 비교는 Host 로더가 기억하는 답이 있을 때 쓴다. probe, 커밋 해시, 읽기 실패 처리는 둘이 같은 단계를 쓴다.
  - **가드(`c82e18b72`):** `scripts/check-architecture-rules.js`의 `checkAppRunsNoGit`이 `Picky/`의 Swift 파일에서 주석을 지우고 문자열은 남겨, 프로세스를 띄우는 파일이 `git`이나 `gh`를 프로그램이나 첫 인자로 쓰면(`/usr/bin/git`처럼 경로가 /git으로 끝남, `["git", ...]`, `"git status"` 셸 문자열) 실패한다. 프로세스를 띄우지 않는 파일의 사용자 문구는 걸리지 않는다. 자체 검사 예시가 있고(`--self-test=app-git`) 일반 검사에도 돈다. 지운 뒤 트리에서 통과하고, `/usr/bin/env`로 git을 돌리는 임시 Swift 파일을 넣으면 오류 1건으로 실패하는 것을 확인한 뒤 지웠다.
  - **스토어 테스트 이식:** 실제 git으로만 덮이던 스토어 동작 셋을 가짜 로더와 손으로 만든 diff로 옮겼다. 이름이 바뀐 파일에서 지운 줄에 단 댓글이 옛 경로와 옛 쪽 커밋을 가리키는 것, 일부만 읽은 파일이 알림을 한 번만 띄우고 다 읽은 파일은 띄우지 않는 것(자동 열기와 직접 열기 둘 다), 읽을 수 없는 파일이 빈 파일로 보고되지 않는 것이다. 칩 숫자가 창 숫자와 같다는 비교는 이제 둘 다 Host의 같은 서비스 답이라 앱에서 확인할 일이 아니다. 나머지 테스트(캐시, 스토어, 중개, router, Host 로더와 변환)는 그대로 쓴다.
  - **줄 수(`30d4bf21f`..`c82e18b72`):** `Picky/`는 1,523줄 지우고 149줄 더했다. `PickyTests/`는 1,912줄 지우고 252줄 더했다(새 테스트와 옮긴 문서 변환기 포함). 가드는 132줄이다.
  - **검증:** Xcode 16.3으로 `build-for-testing` 성공, 리뷰·칩·PR 배지·중개·router·계약·현지화 묶음(502개)과 `PickyTests` 전체 3,567개 통과, `node scripts/check-architecture-rules.js`(경고 3개 그대로, 오류 없음), `lint-ui-design-tokens.py`, `check-localizations.sh` 통과.
  - **남은 것:** (1) push와 pull의 현장 확인(SSH 에이전트, credential helper, 실패 알림). (2) `agentd/`의 주석 몇 곳이 지워진 Swift 파일 이름을 가리킨다(`unified-diff.ts`, `review-queries.ts`, `process-runner.ts`, `scenario-workspace.ts` 등). 코드는 아니고 이력 참고용이며 이 단계는 `agentd/`를 건드리지 않았다. (3) 3a-5(폰도 같은 질의로)와 3b가 다음이다.
- **3a-5a (2026-10-24):** 폰이 Host 질의로 넘어가기 전에 Host 서비스가 할 일 셋을 마쳤다. 커밋은 다섯이다(고침 둘, 한도, 주석, 이 항목). 기록된 답(`contracts/repository/`)이 이제 명세라서, 답이 바뀐 곳은 7.2가 미뤄 둔 의도한 변경 둘과 새 시나리오뿐이고 각 커밋과 README("Recorded answers changed on purpose")에 적었다.
  - **저장소 이름(`8a046734d`):** 출처(origin)가 웹 주소가 될 수 없는 저장소(로컬 경로, 특이한 호스트)의 칩은 폴더 이름(`work`) 대신 origin 마지막 경로 조각에서 `.git`을 뺀 이름(`not-web`, `origin`)을 쓴다. 옛 TS 요약이 그렇게 불렀고 폰이 아직 그렇게 본다. 웹 주소인 출처의 규칙과 출처가 없을 때의 폴더 이름은 그대로다. Mac 칩에도 새 이름이 보인다. 기록한 단계 다섯의 값이 바뀌었다(`remote-urls` 16, `branch-scope-origin-head` 25, `ahead-behind` 14, `branch-scope-origin-main-only` 11, `no-base-ref` 11, 모두 `work`에서 `origin`이나 `not-web`으로).
  - **하위 폴더의 미추적 줄(`0a9dbb95b`):** Pickle의 폴더가 저장소의 하위 폴더이면 칩이 미추적 파일 줄을 하나도 더하지 못했다(`ls-files --others`는 그 폴더 파일만 폴더 기준 경로로 내놓는데 합칠 때는 저장소 루트에 붙였다). 이제 저장소 루트에서 돌려 저장소 전체를 센다. 추적 파일 숫자(`diff --numstat HEAD`)가 원래 저장소 전체라 같은 범위가 된다. 폴더를 경로 조건으로 주는 방법은 범위가 옛 값으로 남아 고르지 않았다. 리뷰 창의 작업 트리 읽기는 처음부터 루트에서 돌아 같은 실수가 없었다. `subfolder-cwd` 7단계가 1에서 6으로 바뀌었다.
  - **한도(`d143f3600`):** `diff` 질의가 `limits: { maxFileBytes, maxTotalBytes, maxFiles }`(양의 정수, 프로토콜이 거절한다)를 받는다. 폰은 옛 `git-diff.ts`의 200 KiB, 2 MiB, 200개를 보낼 것이다. 서비스는 전체를 모은 뒤(64 MiB 상한 그대로) 순수 함수 `applyDiffLimits`가 파일 순서대로 자른다. 파일 하나의 크기는 hunk 머리글과 줄(표시 포함)의 UTF-8 바이트에 줄마다 1을 더한 값이다. 한도를 넘는 파일은 온전한 줄까지만 남기고 `isTruncated`가 되며, 머리글이 들어가지 않으면 그 hunk도 빠진다. `additions`와 `deletions`는 전체 변경 그대로다. 개수에 닿았거나 지금까지의 합이 `maxTotalBytes`를 넘으면 더는 넣지 않고 문서에 `filesTruncated: true`가 붙는다(아니면 필드가 없다). 합을 넘게 만든 파일은 남기므로 합은 한 파일만큼 넘을 수 있다. 정확히 닿기만 한 경우는 자르지 않는다. 한도를 보내지 않으면 답이 전과 같다. Swift 와이어 모델에 `PickyRepositoryDiffLimits`와 fixture `query-diff-limits`를 더했고(Mac은 보내지 않는다), 변환 테스트는 `limits`가 달린 단계를 건너뛴다. 시나리오 둘(`diff-limits-file`, `diff-limits-total-and-count`)이 자르는 지점을 바이트 단위로 기록한다.
  - **주석(`d2201abc0`):** 3a-3c에서 지운 Swift 파일을 "이식했다"고 적은 주석과 임시 오라클 쪽 설명을 지운 사실로 고쳤다(17개 파일, 코드 줄 없음). 3a-3c의 남은 것 (2)가 이것이다.
  - **판단:** (1) 서비스가 전체를 모은 뒤 자르므로 한도는 응답을 줄일 뿐 Host의 메모리와 시간은 줄이지 않는다. 폰이 보는 방의 폴더는 대개 작아 받아들였고, 필요하면 그때 읽기 단계로 내린다. (2) 한도가 걸린 파일의 합계 숫자는 자르기 전 값을 유지해, 폰이 "일부만 보인다"와 전체 크기를 함께 알 수 있다. (3) `filesTruncated`를 Mac 모델에는 넣지 않았다. Mac은 한도를 보내지 않는다.
  - **검증:** `agentd` typecheck, lint, `check-architecture-rules.js`(경고 3개 그대로) 통과. `test:ci`는 1단계 3,787개가 통과하고 11개가 실패했다. 10개는 `async-task-provider-admission.integration.test.ts`로, 이 단계 전 커밋(`a5607fa9d`)의 임시 worktree에서도 똑같이 실패해 이 변경과 무관하다. 나머지 1개(`async-task-runtime.integration.test.ts`)는 그 파일만 다시 돌리자 통과했다. 2단계(`session-supervisor`, `server`)는 485개 통과. Xcode 16.3으로 `PickyRepositoryProtocolContractTests`, `ProtocolContractTests`, `PickyReviewHostDocumentsTests`, `PickyGitRepositoryStatusHostTests`, `PickyReviewHostLoaderTests`가 통과했다(113개).
- **3a-5b-1 (2026-10-24):** 폰의 Git 요약이 데몬 대신 Host의 `summary` 질의에서 온다. `session.diff`와 데몬의 git 코드는 그대로 두었다(폰 탭 결정을 기다린다). 커밋은 둘이다(`5e5ce0224` 클라이언트, `e6ba96e5d` 전환)와 이 항목이다.
  - **옮긴 것:** (1) 순수 조립기 `domain/repository/answer-assembler.ts`가 `repositoryResult` 조각을 순서대로 이어 붙이고, 순서가 어긋난 조각, 중복, 마지막 뒤의 조각, 지문 없는 마지막 조각을 거절한다. 웹 데스크톱 클라이언트(4단계)가 Host와 직접 말할 때 같은 모듈을 쓴다. (2) 게이트웨이의 Host 링크가 `repository` 기능을 등록하고, `DaemonLink`에 ack 없이 같은 id의 이벤트로 답하는 명령용 스트림(`openStream`)과 Host가 답하지 않는 취소용 `sendUnanswered`가 생겼다. `repository-client.ts`는 Mac의 질의 broker와 같은 규칙이다. 질문마다 명령 id 하나, 조각을 순서대로 합침, 30초 시간 제한(넘으면 `cancelRepositoryQuery`), 링크가 끊기면 기다리던 질문 모두 실패, 끝난 질문의 늦은 조각과 늦은 `error`는 링크 안에서 버려 다른 곳에 닿지 않는다. 실패는 폰의 코드로 바뀐다(Host의 서비스 없음은 `macOffline`, 시간 초과는 `timeout`, 그 밖은 `rejected`). Host의 오류 문구는 폰에 보내지 않는다. (3) `session.gitSummary`는 게이트웨이 투영이 가진 방의 `cwd`로 묻는다. 폰이 폴더를 지정할 길은 없다. 폴더가 없거나 절대 경로가 아니면 묻지 않고 "저장소 아님"으로 답하고, 모르는 방은 `notFound`다. 질문 자체의 실패는 코드만 남긴 문서로 간다. (4) PWA의 `parseGitSummary`가 Host 문서를 읽는다(`insertions`/`deletions`는 미커밋, `branchDiff`는 브랜치 전체). `notGitRepository`와 `folderMissing`은 요약 영역을 숨기고, 다른 오류는 질의 실패와 같은 상태(`null`)다. 화면은 그대로다.
  - **비교(커밋하지 않은 스크립트):** 옛 `readSessionGitSummary`와 Host 서비스를 같은 폴더에 돌려 둘 다 새 파서가 폰에 보이는 값(요약과 표시 문구)으로 바꾼 뒤 견줬다. 대상은 TS 시나리오 러너가 만든 요약 질의 31개와 이 Mac의 Pickle 폴더 36개다(세션 파일에서 `cwd`를 읽기만 했고, 폴더 14개는 지금 없어 `not a repository`로 같다). 같은 값이 시나리오 28개와 폴더 35개, 다른 값이 시나리오 3개와 폴더 1개다. 다른 4건은 모두 7.1이 예고한 차이다.

| 대상 | 옛 폰 값 | 새 폰 값 | 까닭 |
|---|---|---|---|
| `binary-files` 9단계 | 미커밋 `+0`, 브랜치 이름 `main*` | 미커밋 `+1`, `main` | 이진 판정. 옛 코드는 1 MiB를 읽어 NUL이 있으면 이진, Host는 git처럼 앞 8,000바이트만 본다 |
| `untracked-symlinks` 9단계 | `+4` | `+5` | 미추적 심볼릭 링크를 더는 따라가지 않고, 링크 하나를 한 줄로 센다(옛 코드는 링크가 가리키는 파일의 줄을 셌고 끊어진 링크와 폴더 링크는 0이었다) |
| `subfolder-cwd` 7단계 | `+1` | `+6` | 하위 폴더에서 미추적 줄을 저장소 루트 기준으로 센다(3a-5a `0a9dbb95b`). 추적 파일 숫자와 같은 범위가 됐다 |
| Pickle 폴더 `cloudflare/.worktrees/affiliate-business-guide` | `+0`(`development*`) | `+75`(`development`) | 같은 하위 폴더 규칙. 이 폴더는 저장소 `cloudflare`의 하위 폴더이고, 옛 코드는 하위 폴더 경로를 루트에 붙여 파일을 찾지 못했다 |

  - **저장소 이름:** 이 Mac의 Pickle 폴더와 시나리오 어느 쪽에도 이름 차이는 없었다(3a-5a가 옛 TS 이름 규칙을 Host에 맞춰 두었다).
  - **열려 있던 옛 탭:** 업데이트 전에 열어 둔 PWA 탭은 옛 파서를 그대로 들고 있다. 이 파서는 Host 문서(오류 문서 포함)를 `isGitRepo: false`로 읽으므로 충돌하지 않고 Git 요약 영역과 변경 탭의 숫자를 숨긴다. 새로 고치면 값이 돌아온다. 옛 파서 소스로 직접 확인했다.
  - **판단:** (1) 시간 제한은 Mac의 60초보다 짧은 30초다. 폰은 방을 열 때마다 요약을 묻고, 느린 저장소가 화면을 오래 비워 두는 편이 더 나쁘다고 봤다. (2) `repository` 등록은 게이트웨이 링크 전체의 기능이라, Host가 질의 서비스를 켜지 않으면 요약만 `macOffline`이 된다(그 밖 기능은 영향 없음). (3) 질의 실패의 폰 메시지를 고정 문구로 줄였다. 진단은 게이트웨이 로그의 코드로 충분하다고 봤다.
  - **검증:** `agentd` typecheck, `typecheck:web`, lint, `pnpm run build`(PWA 포함), `check-architecture-rules.js`(경고 3개 그대로) 통과. 새 테스트는 조립기 4개, 클라이언트 8개, 요약 질의 7개, PWA 파서 11개(기록된 요약 답 31개를 모두 읽는 것 포함)이고, 실제 Host를 쓰는 게이트웨이 종단 테스트는 방의 폴더를 저장소로 만든 뒤 요약을 읽는다. `test:ci` 1단계는 3,811개가 통과하고 `async-task-provider-admission.integration.test.ts`의 10개만 실패했다(3a-5a와 같은 알려진 실패). 2단계는 485개가 통과했다(첫 실행에서 `server.test.ts` 2개가 실패했고, 그 파일만 다시 돌리자 113개가 통과해 한 번 더 돌린 2단계 전체가 통과했다. 부하에 따른 간헐 실패로 보이며 이 변경과 닿는 코드가 없다).
- **3a-5b-2 (2026-10-24):** 폰의 변경 탭이 Host의 `diff` 질의에서 온다. 사용자가 폰도 Mac 리뷰 창의 두 작업 범위를 보기로 정했다. 커밋은 `36aa30b00`(프로토콜, 게이트웨이, PWA를 한 번에)과 이 항목이다. 데몬의 `getSessionDiff`와 `getSessionGitSummary` 코드와 Swift는 그대로 두었다(3a-5c가 지운다).
  - **결정과 까닭:** 폰의 요약은 이미 숫자 둘(`커밋되지 않음`, `브랜치 전체`)을 보였는데 탭은 git의 unstaged와 staged라서 어느 탭도 숫자와 맞지 않았고, 같은 Pickle의 diff가 Mac과 폰에서 달랐다. 이제 탭이 숫자와 하나씩 맞고 폰과 Mac이 같은 diff를 본다. 범위는 **커밋되지 않음**(작업 트리와 `HEAD`, 미추적 파일 포함)과 **브랜치 전체**(작업 트리와 기본 브랜치와의 merge-base)다. 미추적 파일은 Mac처럼 `A`다. Host에 새 범위는 필요 없었다.
  - **프로토콜과 게이트웨이:** `session.diff`는 `view` 대신 `scope: "uncommitted" | "branch"`를 받는다(호환 경로 없음). 게이트웨이는 방의 `cwd`(폰이 아니라)로 `probe`를 묻고, probe의 사실(`repository`)과 `root`를 폴더로 삼아 `diff`를 묻는다(`2896992fd`). 한도는 `limits: { maxFileBytes: 200 KiB, maxTotalBytes: 2 MiB, maxFiles: 200 }`로 `domain/git-diff.ts`의 옛 숫자를 그대로 쓴다. 기준 브랜치가 없으면 Host가 `noBranchBase`로, 저장소가 아니면(폴더 없음, 상대 경로 포함) `notGitRepository`로 답하고, 오류 문서는 코드만 남겨 폰에 간다(Host 문구에 방 밖 경로가 있을 수 있다). 질문이 둘이라 Host 질의가 한 번 더 들지만 probe는 git 프로세스 다섯 개 정도라 받아들였다. Mac 리뷰 창도 같은 순서로 묻는다.
  - **폰이 지금 보여 주는 것:** 변경 탭 안의 두 칸 `커밋되지 않음`(Uncommitted)과 `브랜치 전체`(Branch total)이고, 요약의 문구를 그대로 썼다. 칸마다 요약에서 온 `+n -m`이 붙는다(`changesTabCounts`: 미커밋 쌍, `branchDiff` 쌍). 바깥 변경 탭의 숫자는 그대로 미커밋 쌍이다. 파일마다 경로(이름이 바뀌면 `옛 경로 →`), `+n -m`, 상태 글자(`A`/`M`/`D`/`R`)를 보이고, hunk는 머리글 줄(흐린 meta 스타일) 다음에 줄이 온다. 줄은 표시(`+`/`-`/공백)만으로 색을 정한다. 옛 파서는 `---`로 시작하는 줄을 머리글로 보았는데 Host의 hunk에는 파일 머리글이 없으므로 `-- 주석` 같은 지운 줄이 흐리게 보이는 오류가 없어졌다. 이진 파일과 읽을 수 없는 파일에는 Mac 리뷰 창의 문구(`hud.review.file.binary`, `hud.review.file.unreadable`)가 붙고, 일부만 보이는 파일과 일부 파일만 보이는 목록에는 기존 `hud.changes.diffTruncated`, `hud.changes.filesTruncated`가 붙는다. 오류 문서는 기존 상태로 간다: 저장소 아님(`hud.changes.notGitRepository`), 기준 브랜치 없음(Mac의 `hud.review.scope.branch.unavailable`), 그 밖(`remote.room.changes.failed`). 새 문구는 하나다: `remote.room.changes.tooLarge` 「변경사항이 너무 커서 불러오지 못했어요.」 / "The changes are too large to load." Mac의 `hud.review.error.tooLarge`는 "더 작은 보기를 골라 보세요"라고 하는데 폰에는 고를 보기가 없어 쓰지 않았다. `hud.changes.view.staged`와 `unstaged`는 이 탭만 썼고(Swift 사용처 없음, 3a-1이 Mac의 변경 탭을 지웠다) 카탈로그에서 지웠다. 질의 자체가 실패하면(Mac 연결 끊김 등) 전과 같은 문구가 나온다.
  - **열려 있던 옛 탭:** 업데이트 전에 연 PWA 탭은 `{ type: "session.diff", view }`를 보낸다. 게이트웨이의 스키마 검사가 이 메시지를 `error { code: "invalid" }`로 거절하고(질의 결과가 아니다), 옛 스토어는 `error` 메시지를 무시하므로 질의는 30초 타이머까지 대기한다. 그동안 옛 탭은 「변경사항 불러오는 중」을 보이고, 30초 뒤 `timeout` 오류로 「변경사항을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.」를 보인다. 충돌하지 않고 새로 고치면 새 탭이 뜬다. 옛 스토어와 옛 `WorkPanel` 소스를 읽어 확인했고, 스키마가 `view`를 거절하는 것은 `remote/protocol.test.ts`가 지킨다.
  - **알려진 한계:** Host는 64 MiB를 넘는 diff에 `resultTooLarge`로 답한다. 옛 데몬은 그때도 앞 2 MiB를 보여 주었으므로, 그 크기의 변경에서 폰은 이제 「너무 커서 불러오지 못했어요」만 보인다. 한도는 Host가 전체를 모은 뒤 자르므로(3a-5a 판단 1) 응답을 줄일 뿐 Host의 일을 줄이지 않는다.
  - **판단:** (1) 기준 브랜치가 없을 때 `브랜치 전체` 칸을 끄지 않고 고를 수 있게 두었다. 요약이 오래되었거나 아직 오지 않아도 틀리지 않고, 고르면 Mac과 같은 이유가 나온다. (2) 프로토콜, 게이트웨이, PWA를 한 커밋으로 묶었다. `RemoteQuery` 타입을 공유해 따로 두면 중간 커밋의 `typecheck:web`이 깨진다. (3) 비어 있는 diff에 세션이 알려 준 `changedFiles`를 보이는 기존 대체 표시는 그대로 두었다(범위 밖). 범위 칸 어느 쪽이든 비면 그 목록이 나온다. (4) 폴더가 방 밖에서 오지 않는다는 점은 스키마(`cwd` 키가 없고 있어도 떨어진다)와 게이트웨이 테스트가 지킨다.
  - **검증:** `agentd` typecheck, `typecheck:web`, lint, `pnpm run build`(PWA 포함), `check-architecture-rules.js`(경고 3개 그대로) 통과. 새 테스트는 프로토콜 2개, 게이트웨이 질의 6개(probe 다음 diff, 기준 없음, 저장소 아님, 폴더 없음과 상대 경로, 오류는 코드만, 클라이언트 실패 매핑), 실제 Host 종단 6개(`session-diff-e2e.test.ts`: 저장소 아님과 모르는 방, 미커밋과 미추적 `A`, `noBranchBase`, 기준이 생긴 뒤 두 범위의 차이, 파일당 한도, 파일 개수 한도와 `filesTruncated`), PWA 파서 7개(기록된 diff 답 전부를 읽고 오류 문서를 기존 상태로 보내는 것 포함)다. 옛 unstaged/staged 테스트는 지웠다. 데모 모드로 변경 탭을 그려 눈으로 확인했다(`shoot-app.mjs room-work-changes`, 폰 너비). `test:ci` 1단계는 3,840개 통과·6개 건너뜀, 2단계는 485개 통과했고, 이번에는 `async-task-provider-admission.integration.test.ts`도 통과했다.
- **3a-5c (2026-10-24):** 데몬의 옛 git 명령과 코드를 지웠다. 3a 현장 확인(재시작한 앱에서 Host 저장소 질의 72건 실패 0건, 게이트웨이는 두 명령을 보내지 않음, PWA는 Host 문서만 읽음) 뒤 사용자가 지워도 된다고 했다. 커밋은 `07d39bee5`(29개 파일, 17줄 추가, 1,239줄 삭제)와 이 항목이다. 이제 3a의 git 일은 구현이 Host 한 벌이다.
  - **지운 것:** 데몬 명령 `getSessionDiff`·`getSessionGitSummary`와 결과 이벤트 `sessionDiffResult`·`sessionGitSummaryResult`(스키마, 서버 핸들러, supervisor 메서드, 로그 필드, 명령 분류와 라우팅 항목). 옛 TS git 코드 `application/session-diff.ts`, `application/session-git-summary.ts`, `domain/git-diff.ts`와 각 테스트. Swift 쪽은 `PickySessionDiffProtocol.swift`, 이벤트 케이스와 디코딩, 로그 요약, 쓰는 곳이 없어진 명령 봉투의 `view` 필드. 계약 fixture 둘(`get-session-diff.request.json`, `session-diff-result.event.json`)과 아키텍처 가드의 외부 전용 목록 두 항목.
  - **남긴 것:** 폰의 diff 한도 200 KiB·2 MiB·200개는 폰의 정책이라 `git-diff.ts`에서 게이트웨이(`command-executor.ts`)의 상수로 옮겼다. 값은 그대로다. `PickyReviewPoliciesTests`의 `agentd/src/domain/git-diff.ts`는 트리 테스트 데이터의 경로 문자열일 뿐이라 두었다.
  - **판단:** (1) `session-lease-e2e`와 `child-lifecycle` 테스트가 git 요약을 "자식을 띄우지 않는 record 명령"의 예로 썼다. 이름만 지우지 않고 아직 있는 record 명령 `markSessionRead`로 바꿔 같은 계약(자식 없이 답함, 지운 Pickle은 `Unknown session`)을 지켰다. (2) `command-classes.test.ts`의 owner 명령 개수 단언이 50에서 48로 줄었다(명령 둘이 빠졌다). (3) `server.test.ts`의 "diff 응답은 요청한 클라이언트에게만" 테스트는 지웠다. 같은 단방향 응답 규칙은 런타임 옵션 등 다른 테스트가 지킨다. (4) `git-summary.test.ts`의 옛 데몬 모양 테스트는 이름만 바꿔 "Host 요약이 아닌 문서는 저장소 아님으로 읽고 충돌하지 않는다"를 지켰다.
  - **검증:** 버려도 되는 worktree(`477ac2a01`에 이번 변경을 얹음)에서 `agentd` typecheck, `typecheck:web`, lint, `pnpm run build`, 아키텍처 가드(경고 3개 그대로), `test:ci` 1단계 3,884개 통과·6개 건너뜀, 2단계 490개 통과, Xcode 16.3으로 `PickyTests` 전체(Swift Testing 3,682개, XCTest 70개, `** TEST SUCCEEDED **`). 첫 시도는 테스트가 둘 걸렸다(owner 명령 개수 단언, 로그 요약의 `view` 참조 하나 때문에 Swift 컴파일 실패). 고친 뒤 위 결과가 나왔다. 테스트 환경 격리 가드와 UI 디자인 토큰 가드는 다른 세션의 커밋 때문에 `main`에서 실패하므로 돌리지 않았다. 실행 중인 앱은 재시작하지 않았다. 옛 데몬을 쓰는 이미 실행 중인 앱·게이트웨이는 다음 재시작 때 새 데몬을 받는다.

- **3a 현장 확인 (2026-10-25):** 3a-5c까지 넣은 빌드 2570으로 앱을 다시 켠 뒤(10:33 KST) 확인했다. 이걸로 3a를 닫는다.
  - 재시작 직후 "진행 불가"는 Pickle 110개 중 0개였고, 재시작 복구 기록도 없었다.
  - 재시작 뒤 Host 저장소 질의 107건(Mac의 칩 요약 78, PR 배지 22, 폰 7)은 실패나 멈춤이 한 건도 없었다. 리뷰 창은 이 빌드에서 열지 않았다. 3a-5c가 리뷰 창 경로를 바꾸지 않았고, 앞선 재시작(2026-10-24 19:11 KST)에서 사용자가 확인했다.
  - 폰은 작업 패널의 git 요약과 변경 탭의 두 범위("커밋되지 않음", "브랜치 전체")를 게이트웨이를 거쳐 Host에 물었다(probe와 diff 12~64 ms). 화면은 사용자가 확인했다.
  - push와 pull은 로컬 bare 원격을 둔 임시 저장소에 Pickle을 만들고 칩 버튼으로 눌러 봤다. 둘 다 종료 코드 0이었고 Host에서 53 ms, 48 ms가 걸렸다. 앱은 결과를 받은 지 몇 ms 안에 칩을 새로 고쳤고, pull은 병합 커밋 없이 빨리 감기였다. Host 환경에는 키가 든 SSH 에이전트와 `gh` 자격 증명 도우미가 잡혀 있었다. 실제 저장소의 `git ls-remote`(읽기만)는 HTTPS와 SSH 모두 됐다.
  - 이번에 본 후속 후보는 셋이다.
    - 재시작 직후 몇 초 동안 칩 요약이 2.5~9초 걸린다. 모든 카드의 칩과 PR 조회(`gh`, 건당 2~4초)가 폭 2인 `summary` 줄에 함께 서기 때문이다. 몰림이 끝나면 0.14~0.33초다. Swift도 같은 폭의 큐 하나를 썼으니 회귀는 아니다. PR 조회를 다른 줄로 떼면 칩이 먼저 끝난다.
    - 빌드가 `agentd/dist`를 비우지 않아, 지운 소스의 옛 컴파일 파일(`application/session-diff.js` 등)이 앱 번들에 남는다. 아무것도 불러오지 않아 동작에는 영향이 없다.
    - 이 저장소(`~/Documents/picky`)에서 일하는 Pickle의 칩으로 push하면 pre-push 검사가 300초 제한을 넘어 실패한다. pull하면 다른 세션들이 쓰는 공유 `main`에 원격 커밋이 합쳐진다. 둘 다 Swift 때와 같은 동작이다.
- **3a 후속 (2026-10-25):** 위 후속 후보 가운데 앞의 둘을 사용자 요청으로 했다. 셋째(이 저장소의 칩으로 push·pull)는 Swift 때와 같은 동작이라 그대로 둔다.
  - **PR 조회를 다른 줄로(`9370a3501`):** `gh pr list`가 칩의 git 질의와 다른 `pullRequest` 줄(폭 2)에서 돈다. 폭은 전에 `gh`가 차지할 수 있던 자리 수와 같아서, GitHub에 한꺼번에 가는 호출 수는 늘지 않는다. 재시작을 흉내 낸 재현으로 쟀다. 보관되지 않은 Pickle 26개의 실제 폴더에 2.3초 안에 칩 요약을 묻고, 답이 오면 그 폴더의 PR을 묻는다(앱의 미리 읽기와 같은 순서). `gh`는 폴더마다 1.0~2.5초 자는 대역이다. 전후 코드를 두 번씩 번갈아 돌렸고, 칩 요약 중앙값이 13.4~14.1초에서 5.8~6.9초로, 마지막 칩이 15.7~16.4초에서 8.8~9.1초로 줄었다. 마지막 PR 배지도 30.2초에서 23.1~24.1초로 당겨졌다. 실제 Host e2e 테스트가 대역 `gh`를 붙잡아 둔 채 칩 요약이 먼저 오는지 본다. 옛 줄로 되돌리면 요약이 배지 넷이 다 답한 뒤(12.3초)에야 와서 실패한다.
  - **남은 지연:** PR을 묻지 않는 재현에서도 칩 요약 중앙값이 7.2초였다. 남은 몫은 `gh`가 아니라 git 프로세스의 양이다(요약 하나에 git 9~13개, 폭 2). `summary` 폭을 4로 늘리면 중앙값이 20%쯤만 줄었다. git 프로세스끼리 디스크와 CPU를 다투기 때문이다.
  - **정정, Host에서 같은 질의 합치기(하지 않음):** 처음에는 같은 폴더로 동시에 온 요약을 Host가 한 번만 계산하면 중앙값이 1.5초가 된다고 적었다. 그 재현은 Pickle마다 따로 물어서 앱의 칩 캐시(`PickyGitRepositoryStatusRefreshCache`)를 빠뜨렸다. 앱은 진행 중인 같은 폴더의 질의를 이미 하나로 합치고, push·pull 뒤에만 새 세대로 다시 묻는다. 재시작 로그도 그렇다. 첫 5초의 칩 요약은 39개로, 남아 있는 서로 다른 폴더 25개(활성 Pickle 16, 보관된 Pickle만 쓰는 9)와 사라진 폴더 15개를 합친 40개보다 적다. 0~17 ms에 끝난 14개는 폴더가 없다는 답으로 보이고(로그에 경로가 없어 짝은 맞춰 보지 못했다), 나머지 25개는 남아 있는 폴더 수와 같다. Host 합치기는 만들어 시험까지 했다. 아직 프로세스를 띄우지 않은 질의에만 붙게 해서 답이 질문보다 오래되지 않게 했다. 그래도 Mac에서 받을 중복이 없어 넣지 않았다. 앱 같은 캐시가 없는 클라이언트가 생기면 다시 꺼낼 수 있다.
  - **보관된 Pickle은 미리 읽지 않음(`567fae166`):** 앱은 카드 스냅샷이 올 때마다 그 폴더의 칩과 PR을 미리 읽었고, 보관된 카드도 그랬다. 보관된 카드는 컨텍스트 줄을 그리지 않는다(열면 먼저 복원되고, 줄은 스스로 읽는다). 이제 보관된 카드의 폴더는 묻지 않는다. 앱처럼 폴더마다 한 번 묻는 재현에서 재시작 때 Host가 계산하는 요약이 25개에서 16개로, `gh` 호출이 20개에서 15개로 줄었고, 마지막 PR 배지가 18.6~18.7초에서 14.4~14.7초로 당겨졌다. 보이는 칩(활성 폴더 16개)은 빨라지지 않았다. 보관 전용 폴더는 대개 작은 저장소이고, 줄은 활성 Pickle의 큰 `product` worktree들이 차지한다. 복원한 카드의 칩은 시작 때 채운 캐시 대신 한 번 읽은 뒤(0.1~0.5초) 뜬다.
  - **다음 후보:** 칩이 보이는 곳은 열린 카드의 컨텍스트 줄 하나뿐이다. 재시작 때 그 카드의 질의가 다른 카드들의 미리 읽기와 같은 줄에 서는 것이 남은 대기이므로, 열린 카드의 질의를 미리 읽기보다 먼저 처리하면 몰림과 상관없이 칩이 빨리 뜬다. 지금 그 질의가 줄의 몇 번째에 서는지는 재 보지 않았다.
  - **빌드가 dist를 정리(`9f9255345`):** `pnpm run build`가 `agentd/scripts/build.mjs`를 돈다. tsc가 제자리에 컴파일하며 쓴 파일 목록(`--listEmittedFiles`)에 없는 `dist` 파일을 지우고(`dist/web`은 스스로 assets를 비우는 웹 빌드가 맡는다), 그다음 PWA를 빌드한다. 먼저 `dist`를 비우지 않은 이유는 pre-push의 게이트웨이 통합 테스트와 `PICKY_AGENTD_ROOT` 실행이 다른 세션이 빌드하는 중에도 `dist`에서 시작하기 때문이다. 비우면 컴파일하는 7초 동안 그것들이 실패한다. 컴파일이 실패하거나, 쓴 파일이 없거나, `dist` 밖의 파일을 보고하면 아무것도 지우지 않는다. 처음 빌드에서 82개를 지웠고, 결과는 빈 폴더에 새로 빌드한 것과 바이트 단위로 같았다(688개). 빌드하는 동안 진입 파일 5개를 20 ms마다 확인했는데 빠진 순간이 없었고, 두 번째 빌드는 아무것도 지우지 않았다. 지금 실행 중인 앱의 번들에는 옛 파일이 남아 있고, 다음 패키지부터 빠진다.

### 7.6 3b 지금 구조 (2026-10-24 조사)

음성 상태 머신은 하나가 아니라 순수한 층 셋이다. 기준 상호작용 모델인 `PickyInteractionReducer`(입력·출력·오버레이·포인터·주석·내레이션 단계와 효과), 커서용 `PickyVoiceInteractionMachine`(듣기·처리·응답 단계, 프롬프트 말풍선, 읽을 문장 줄), 커서 색을 정하는 `PickyCursorVoiceStatePolicy`(실제 캡처 > 재생 > 대기 > 쉼 순서)다.

- `Picky/Interaction/` 전체가 Foundation과 CoreGraphics만 쓴다. 규칙은 이미 macOS 타입에서 자유롭고, 플랫폼은 그 둘레의 드라이버(`CompanionManager` 2,332줄과 확장 11개)에만 있다.
- 두 머신 모두 시간을 인자로 받는다(`envelope.occurredAt`, 이벤트의 `now:`). 시각을 직접 읽는 곳은 `CompanionManager`의 연결 코드뿐이다.
- 상태와 이벤트는 이미 `Codable`이다(늦게 생긴 필드는 너그럽게 읽는다). 효과 타입은 `Equatable`만 있다.
- 순수 테스트 111개(리듀서 66, 상태 전이 33, 커서 머신 12) 가운데 85~95개는 데이터로 옮길 수 있다. `CompanionManager` 테스트 148개는 효과 기록 seam 없이는 옮길 수 없다.
- 0.35초 최소 표시 규칙이 두 머신에 각자 있다. 둘을 잇는 것은 `CompanionManager`의 연결 코드다.
- `CompanionVoicePresentationReducer`는 테스트만 부르는 죽은 코드다.

### 7.7 3b 결정 (2026-10-24, 유지보수 최선안)

| # | 결정 | 선택지 | 정한 것 |
|---|---|---|---|
| 1 | 무엇을 고정하나 | A. 상태 전체 / B. 사용자가 보고 듣는 기록(커서 단계, 말풍선 글, 읽는 글, 앱이 내보내는 명령) / C. `CompanionManager` 수준의 전체 흐름 | B. A는 40개가 넘는 내부 필드를 고정해, 동작이 같은 리팩터링에도 fixture가 깨진다. C는 연결 코드가 시각을 직접 읽어 시계 seam 없이는 결정적이지 않다 |
| 2 | 어느 층인가 | A. 두 머신을 fixture마다 따로 / B. 연결 코드를 production의 순수 합성 함수로 뽑고 그것을 고정 | A. 각 fixture가 `machine`을 밝힌다. 합성은 지금처럼 `CompanionManager` 테스트가 지킨다. 합성 규칙까지 옮겨야 할 두 번째 구현이 생기면(4·5단계) 그때 합성 함수를 뽑는다. 음성은 불변식이 많은 곳이라 소비자 없이 production을 다시 짜지 않는다 |
| 3 | 효과를 어떻게 적나 | A. production 효과 타입에 `Codable` / B. 테스트 쪽 기록용 미러 | B. 빠짐없는 `switch`로 미러를 만들어, 효과가 늘면 컴파일이 실패한다. 두 번째 구현이 fixture를 읽게 되면 A로 올린다 |
| 4 | 기존 테스트 | A. 옆에 둔다 / B. 같은 것을 확인하는 Swift 테스트는 지운다 | B. 같은 규칙을 두 형태로 관리하지 않는다. 지우는 테스트마다 어느 fixture가 대신하는지 적는다 |
| 5 | 범위 | 첫 조각만 / 전부 | 첫 조각은 PTT 한 턴: 누르기, 놓기, 최종 인식, 답 도착, 두 번째 답 줄 세우기, 0.35초 전에 끝난 읽기, 최소 표시 타이머, 읽는 중 다시 누르기(끼어들기). 주석과 포인터 위치(화면 좌표 `CGRect`)는 넣지 않는다. Quick Input, CLI, 원격 입력은 다음 조각이다 |
| 6 | 시간과 id | 절대 시각 / 기준에서의 초 | 기준에서의 초로 적고, id는 fixture가 정한다. 0.35초 규칙은 두 머신 fixture에 각각 나온다. 상수를 하나로 합치는 일은 3b에서 하지 않는다 |

fixture는 `contracts/voice/`에 두고 README에 형식을 적는다. Swift 러너는 production 이벤트 타입을 그대로 디코딩하고, 모든 fixture 파일이 실행되는지 확인하는 검사를 둔다(`contracts/repository/`의 방식). 기록 문구(journal message)는 확인하지 않고, 효과의 순서는 fixture가 순서를 요점으로 밝힐 때만 확인한다.

### 7.8 3b 하위 단계

| 하위 단계 | 내용 | 끝났다고 보는 기준 |
|---|---|---|
| 3b-1 형식과 첫 조각 (완료) | `contracts/voice/` README, Swift 러너와 효과 미러, PTT 한 턴 시나리오 8개, 대신하게 된 Swift 테스트 삭제, 죽은 `CompanionVoicePresentationReducer` 삭제 | 시나리오 8개가 production 머신으로 통과하고, 지운 테스트가 확인하던 것이 모두 fixture에 있다(지운 테스트별 대응표). 일부러 머신을 틀리게 바꾸면 fixture가 실패한다 |
| 3b-2 나머지 (요청 시) | Quick Input, CLI, 원격 입력의 소유권 규칙, 내레이션 | 두 번째 구현이 생기거나 사용자가 요청할 때 |

3b-1 기록 (2026-10-25): `contracts/voice/`에 시나리오 파일 16개를 두었다. 8개 동작(누르기, 놓기, 최종 인식, 답 도착, 두 번째 답 줄 세우기, 0.35초 전에 끝난 읽기, 최소 표시 타이머, 읽는 중 다시 누르기)을 두 머신이 각자 맡은 부분마다 한 파일씩, 상호작용 리듀서 8개와 커서 머신 8개다. 러너 `PickyVoiceScenarioTests`는 production 머신을 그대로 돌리고, 효과 미러의 `switch`에는 기본 분기가 없어 효과 종류가 늘면 빌드가 실패한다. 이 파일들이 대신하게 된 Swift 테스트 17개(커서 머신 6, 상태 전이 9, 리듀서 2)를 지웠고, 지운 테스트별 대응표는 커밋 메시지에 있다. fixture가 다 담지 못하는 확인(`speechFailed`, 텍스트·Quick Input 경로, `abort`, 숨긴 프롬프트, 말하는 중 중단되는 경로)은 그 테스트를 남겼다. 죽은 `CompanionVoicePresentationReducer`와 그것만 부르던 테스트 3개(호출 4곳)도 지웠다. 머신 규칙을 일부러 틀리게 바꿔 보니 해당 fixture가 단계 번호와 두 기록을 보이며 실패했다(중단 신호의 speechID 확인, 중단 신호의 말하는 중 확인, 최소 표시 0.35초, 누를 때 줄 비우기, 최소 표시 유지 판정). 말하는 중 확인은 지운 테스트도 잡지 못하던 것이라, 이름 없는 중단 신호 단계를 fixture에 더해 잡게 했다. 효과 순서는 답이 읽히기 시작하는 단계에서만 요점으로 두었고(타이머가 먼저, 읽기가 그다음), 나머지는 집합으로 비교한다. 말풍선 글(`bubble`)은 리듀서 투영의 값이라 턴이 끝난 뒤에도 남는다. 화면에 보이는지는 `overlay`로 정해진다.

## 8. 단계 전에 확인할 것

- **2단계 전 (완료, 6.2):** 코어 프로세스를 한 번 더 거치면 HUD 이벤트가 늦어지는지 쟀다. 실사용 최대 부하에서 p99 증가가 0.5 ms 정도라, Mac 앱도 데몬에 직접 붙지 않고 Host 하나에만 붙는다. 2d-2b-1에서 실제 Host로 다시 쟀다(6.7, 최악 p99 0.83 ms).
- **3단계 전:** 음성 인식을 코어 경유로 바꿀 때 첫 부분 결과가 늦어지는지 잰다.
- **3단계 전(비밀값):** 클라우드 STT/TTS를 음성 포트로 옮기면 API 키도 같이 움직여야 한다. 지금 키는 앱의 Keychain 항목(서비스 `com.jonghakseo.picky.secrets`)에만 있고, 서명이 다른 agentd는 이 항목을 확인 창 없이 읽지 못한다. 앱이 키를 넘길지, 비밀값 포트를 코어에 둘지 그 전에 정한다.
- **5단계 전:** Windows에서 Pi SDK와 도구(셸, 경로, 프로세스 그룹)가 동작하는지 확인한다. agentd의 타입체크와 테스트는 2026-12-24에 Windows x64와 ARM64에서 돌렸다(10.1). 실제 모델로 Pickle을 끝까지 실행하는 확인은 남아 있다.
- **5단계 전(Host 프로세스):** Host는 POSIX를 가정한다. 프로세스 확인에 `ps -o command=`, 종료에 SIGTERM과 SIGKILL(Windows의 Node는 SIGTERM을 강제 종료로 바꿔 데몬의 정리 코드가 돌지 않는다), 준비 신호에 fd 3 파이프를 쓴다. Windows용 구현은 이미 분리된 Host의 프로세스 인터페이스(`agentd/src/host/process.ts`의 `DaemonProcessLauncher`, 되찾기에 넘기는 프로세스 확인 함수) 뒤에 둔다.

## 9. 하지 않는 것

- 근거 없이 Electron과 Tauri 중 하나로 정하는 것. 두 셸의 시제품을 같은 Windows VM에서 같은 항목으로 시험한 결과로 정한다(10.2).
- macOS의 HUD와 Hub를 웹으로 바꾸는 것. macOS는 Swift 앱을 유지한다. Windows 클라이언트는 같은 동작을 웹 UI로 구현한다(10.3).
- macOS의 음성·PTT 상태 머신을 TS로 바꾸는 것. macOS는 Swift 머신을 그대로 쓴다. Windows 클라이언트는 같은 규칙의 TS 이식본(`web/client-core/src/interaction/`)을 쓰고, 이식본은 Swift 머신이 낸 답을 기록한 `contracts/voice/` 시나리오로 맞춘다(10.6).
- agentd와 Pi의 실행 구조를 바꾸거나 실행을 원격으로 옮기는 것.

## 10. Windows 이식 (2026-12-24 시작)

사용자가 정한 목표는 Windows 11에서 macOS의 사용자 경험을 그대로 쓰는 것이다. 범위는 음성, 화면 캡처, 오버레이, 기기 제어, 회의까지 전부이고, ARM64와 x64를 함께 배포한다. 이 절은 직접 확인한 결과, 그 결과로 바뀐 순서, 정한 구조를 적는다. 남은 작업은 GitHub 이슈 #177(상위)과 그 아래 #165~#176에 둔다. 위험 73개와 두 번째 시험 59개의 원문은 #166에, 클라이언트 구조안의 원문은 #177에 댓글로 있다.

### 10.1 직접 확인한 것 (2026-12-24)

확인 환경은 두 가지다. 이 Mac의 OSMates VM(Windows 11 Pro 26H2, 빌드 26300.9457, ARM64, 한국어, 코드 페이지 949, 화면 하나 200%)과 GitHub 러너(`windows-2025` x64, `windows-11-arm`, `ubuntu-24.04`)다.

| 확인한 것 | 결과 | 근거 |
|---|---|---|
| 비공개 저장소의 표준 리눅스 러너(2 vCPU, 8 GB)에서 Windows 11 x64 클라이언트 실행 | 된다. 설치부터 시험 스크립트 종료까지 16분. Windows 11 Enterprise Evaluation 26H2, AMD64, Node 24.24.0 x64 실행 | `.github/workflows/windows-x64-vm.yml`, run 51576239931과 51580498783 |
| agentd 타입체크 | x64, ARM64 러너와 VM에서 통과 | run 51576239767 |
| agentd 테스트, 고치기 전 | 1단계 6,708 통과·297 실패(두 아키텍처가 같음), 2단계 348 통과·134 실패(ARM64. x64는 10분 제한에 걸림), 3단계 545 통과·1 실패. 실패 파일 78개 | 같은 run |
| Host를 죽여도 데몬이 남고 새 Host가 이어받기 | VM에서 통과(`host-background-e2e` 8개). 프로세스 제어 테스트 119개 중 109개 통과, 실패 7개 가운데 4개는 파일 모드 0600 단언 | `agentd/src/platform/process-control.ts`, 커밋 2aeed834c~1e1252028 |
| 투명 창의 픽셀 단위 합성, 클릭 통과, 입력 받는 상태 전환 | Win32 기준선에서 통과 | VM, 시험 앱은 저장소 밖 |
| Electron 45(ARM64): 투명 오버레이, 클릭 통과, 포커스 유지, 120 Hz에서 116 fps | 통과 | 같음 |
| Electron: 시스템 소리 캡처(`getDisplayMedia` 루프백), 마이크 장치, 화면 캡처, 트레이, 알림, 전역 단축키 | 통과. 마이크는 장치와 프레임 수만 확인했고 실제 소리는 넣지 않았다. `desktopCapturer` 1.1초(첫 호출) | 같음 |
| WASAPI 루프백과 GDI 캡처(Win32 기준선) | 1 kHz 신호를 1000.5 Hz에서 잡았다. 마이크와 시스템 소리를 함께 녹음하면 첫 패킷이 200~300 ms 어긋나므로 시각으로 맞춘다. 2880x1800 캡처는 데운 뒤 55~82 ms | 같음 |
| 키 누름과 뗌, 좌우 구분, 길게 누르기, 키 삼키기 | Win32 기준선에서 통과. 주입부터 훅까지 지연 중앙값 0.23 ms, 최대 1.15 ms. 한 프로세스가 키보드 Raw Input을 등록하면 Windows는 그 프로세스의 저수준 키보드 훅을 부르지 않는다(훅만 있을 때 6개 중 6개, Raw Input과 함께일 때 0개, 두 구현에서 같음). PTT 훅은 Raw Input을 쓰지 않는 프로세스에 둔다 | 같음 |
| 최상위 오버레이와 작업 표시줄 | 작업 표시줄이 활성화되면 오버레이가 그 아래로 내려간다. 설계에 넣어야 할 Windows 동작이다 | 같음 |

두 번째 시험(2026-12-25)의 결과는 10.8에 있다. 아직 결과가 없는 것: 실제 PC(GPU, 네이티브 x64), 배율이 다른 여러 모니터, 관리자 권한 창이 앞에 있을 때, 실제 마이크 입력과 실제 키보드, 몇 시간 이상 켜 둔 상태, 실제 모델로 Pickle을 끝까지 실행(API 계정 잔액 부족으로 멈춤).

### 10.2 초안에서 바뀐 것

1. **agentd를 먼저 Windows에서 돌린다.** 8절의 "5단계 전 확인"을 첫 작업으로 당겼다. 실패 목록이 플랫폼 seam의 크기를 정했다. 고친 것은 `agentd/src/platform/` 뒤에 두고, 그 밖의 `"win32"` 분기는 가드가 막는다(`scripts/architecture-rules/platform-coupling.js`).
2. **신호와 `ps` 대신 프로세스마다 제어 파이프를 둔다.** Windows에서는 `process.kill`이 강제 종료이고 `ps`가 없다. Host와 데몬은 이름 붙은 파이프에서 `identify`와 `terminate`에 답한다. WebSocket 프로토콜과 macOS 경로는 그대로다. 데몬은 Windows에서 분리 실행한다(libuv가 분리하지 않은 자식을 부모와 함께 끝낸다).
3. **위험 시험을 화면 작업보다 먼저 한다.** 첫 시험(오버레이, PTT, 마이크, 캡처, 시스템 소리, 배율) 다음에, 전 범위 인벤토리에서 나온 위험 73개로 두 번째 시험 59개를 정했다. 셸을 가르는 것은 영역별 클릭 통과, 활성화 없이 입력 받기와 포커스 돌려주기, 포인터를 따라가는 오버레이, 메모리 사용량이다.
4. **검증 수단이 바뀌었다.** OSMates 0.8.0은 공유 폴더를 많이 읽으면 VM이 죽는다(virtio-fs 큐의 `EXC_BAD_ACCESS`). 작업 폴더는 git 번들로, 시험 앱은 게스트 에이전트 복사로 옮긴다. GitHub 러너는 계정의 Actions 지출 한도와 아티팩트 저장 한도에 걸려 2026-12-24 22시부터 시작되지 않는다. 그동안은 VM의 ARM64 실행과 x64 에뮬레이션으로 확인한다.
5. **Windows 10은 지원 범위에 넣지 않는다.** 프로세스 단위 루프백 같은 API를 쓰려면 Windows 11 24H2 이상이 필요하다는 가정이고, 시험으로 확정한다.

### 10.3 클라이언트 구조

| 층 | 하는 일 | 구현 |
|---|---|---|
| 셸 | 창, 트레이, 알림, 업데이트 | Electron (10.8에서 정함) |
| client-core | Host 연결 하나(`desktop` 프로필), 프로젝션 fold, 초안·선택 같은 클라이언트 상태. 페이지에는 주제별 스냅샷과 변경분만 준다 | Node 프로세스, `web/client-core` |
| 네이티브 도우미 | 키 훅, 캡처, 오디오, 음성 인식, UI Automation | Rust 프로세스 |

- 화면마다 HUD 창 하나에 독, 대화 카드, 옆 패널, 알림, 팝오버를 그린다. 포커스나 캡처 제외 규칙이 다른 것(오버레이, 그리기, Quick Input, 질문 패널)만 따로 창을 둔다.
- Host 토큰은 client-core만 가진다. 페이지는 앱 폴더에서 읽는다. Host가 꺼진 동안의 안내도 보여야 하기 때문이다.
- 브라우저 코드는 `web/` 아래에 둔다. `web/phone`(폰 PWA, `agentd/web`에서 옮김), `web/ui`(공용 화면 부품), `web/client-core`, `web/desktop`(HUD와 Hub)이다. `scripts/architecture-rules/web-packages.js`가 경계를 지킨다.
- Swift에만 있는 규칙(설정 저장소, 보관과 되돌리기, Cron 목록, 플러그인 카탈로그 등)은 TypeScript 사본을 만들지 않고 Host 명령으로 옮긴다. Windows가 먼저 쓰고 macOS는 따로 바꾼다.

### 10.4 검증 환경

| 환경 | 확인하는 것 | 상태 |
|---|---|---|
| 이 Mac의 OSMates VM, Windows 11 ARM64 | ARM64 전체, x64 빌드의 에뮬레이션 실행, 화면이 있는 시험 | 쓰는 중. 화면은 하나라서 여러 모니터 배율은 가상 디스플레이 드라이버로 확인할 계획 |
| GitHub 윈도우 러너(x64, ARM64) | 변경마다 agentd 타입체크와 테스트 | 워크플로 있음(`windows-agentd.yml`). 지출 한도 때문에 멈춤 |
| GitHub 리눅스 러너의 Windows 11 x64 VM | 실제 x64 클라이언트에서 설치와 실행 | 두 번 성공(`windows-x64-vm.yml`). 지출 한도 때문에 멈춤 |
| 실제 x64 PC | GPU, 블루투스 마이크, 절전 | 없음 |

### 10.5 순서

1. agentd의 모든 테스트를 Windows ARM64와 x64에서 통과시키고, Host를 띄워 Pickle을 끝까지 실행한다.
2. 셸을 정한다(두 셸의 첫 시험과 영역별 클릭 통과, 포커스 시험).
3. 텍스트로 Pickle과 대화한다: 셸의 HUD 창, client-core, `web/ui`의 대화 방, 독.
4. 일상 작업: 리뷰, 보고서, 도구 기록, 설정과 테마, 알림, 터미널.
5. 음성과 맥락: PTT, 음성 인식과 합성, 화면 캡처, Quick Input.
6. Hub 전체.
7. 화면 위의 Picky: 오버레이, 그리기, 기기 제어.
8. 회의.
9. 배포: 백그라운드 Host, 업데이트, 서명, 원격 접속.
10. 동등성 확인을 닫는다.

client-core, 공용 화면 부품, Host로 옮기는 규칙은 2번을 기다리지 않고 진행한다.

### 10.6 동등성을 재는 방법

`Picky/`의 Swift 파일 1,009개를 26구역으로 나눠 사용자가 겪는 동작 5,762개를 행으로 뽑았다(행마다 `P05-019` 같은 ID). 웹 UI만으로 되는 것 3,422개, 웹 UI와 작은 셸 API 756개, 네이티브 연동 816개, 이미 Host에 있는 것 591개, Windows 대응을 정해야 하는 macOS 전용 개념 177개다. 원장은 `contracts/windows-parity/ledger.jsonl`이다. Windows 쪽 테스트는 증명하는 행의 ID를 `// parity:` 주석으로 적고, `scripts/check-windows-parity.mjs`가 없는 ID를 막고 구역별 수를 낸다. 이식이 끝났다는 기준은 모든 행이 통과한 테스트나 승인된 차이 하나에 연결되는 것이다.

상태 머신처럼 Swift 쪽이 순수한 코드는 답을 직접 기록해 비교한다. 상호작용·음성·내레이션 머신(`Picky/Interaction/`)은 `swiftc`로 따로 빌드해 시나리오마다 답을 기록했고, TS 이식본이 같은 답을 낸다: 기존 시나리오 16개, Swift 테스트에서 옮긴 119개, 생성한 9,105개. 머신들을 잇는 `CompanionManager`의 배선은 순수 함수가 아니어서, Swift 테스트를 읽어 옮긴 시나리오 74개로만 맞췄다.

### 10.7 사용자가 정할 것

기본 단축키(Command 조합과 오른쪽 Alt는 Windows에서 그대로 쓸 수 없다), API 키 없이 쓰는 음성 인식 엔진, 글꼴과 아이콘 세트, 코드 서명 방식과 비용, 업데이트 도구, 지원하는 가장 오래된 Windows, GitHub Actions 지출 한도.

### 10.8 셸 결정 (2026-12-25)

**Electron으로 한다.** 두 시제품을 같은 VM에서 같은 항목으로 시험했고, 10.2에서 셸을 가른다고 정한 네 가지로 판단했다. 수치는 ARM64 빌드 기준이고, VM에는 GPU 가속이 없어 CPU 수치는 상한으로 본다.

| 항목 | Electron 45 | Tauri 2 (WebView2) |
|---|---|---|
| 영역별 클릭 통과 | 네이티브 마우스 훅으로 전환하면 2,000번 중 오류 0. Electron의 forward 옵션만 쓰면 4.6% 오류 | 네이티브 마우스 훅으로 2,000번 중 오류 0. Tauri 기능만 쓴 폴링은 34% 오류 |
| 활성화 없이 클릭 받기 | 100/100 | 클릭 처리 97/100, 불합격 (검사의 대기 시간 탓일 수 있음) |
| 포커스 빌리고 돌려주기 | 100/100, p95 7 ms | 100/100, p95 39 ms |
| 포인터를 따라가는 오버레이의 추가 CPU | 전체 화면 창 22~27%, 작은 창 8~12% | 전체 화면 창 6.9% |
| 오버레이 메모리와 유휴 CPU (기준 1%) | 131 MB, 1.08% | 159 MB, 1.33% |
| 한글 IME | textarea, CodeMirror, EditContext 10/10. xterm.js는 한자 변환이 두 번 들어감 | 편집기 4종 10/10 |
| 파일 끌어 놓기 | 파일, 가상 파일, URL 통과 | 페이지에서 경로를 얻지 못함, 불합격 |
| 창 크기를 바꾸는 동안 글자 위치 | 움직임, 불합격 | 통과 |
| 앱이 꺼진 상태에서 알림 누르기 | 두 빌드 모두 앱이 뜨고 링크가 한 번 도착 | 통과 |
| 배포 크기 | 풀린 상태 약 360 MB | 실행 파일 9~11 MB와 Windows의 WebView2 |

고른 이유:

1. 네 기준 가운데 활성화 없이 클릭 받기와 포커스 돌려주기는 Electron만 모두 통과했다. HUD의 알약과 카드는 다른 앱의 포커스를 뺏지 않고 눌려야 한다.
2. 파일을 끌어 놓을 때 경로를 받는 것은 입력창의 기능이고, Tauri 시제품에서는 풀지 못했다.
3. 엔진 버전을 고정할 수 있다. 화면 검사 418개와 Mac 그림 비교를 한 버전에 맞춰 두고, 올릴 때 다시 잰다. WebView2는 Windows가 올린다.
4. 셸 코드가 저장소의 나머지와 같은 TypeScript다. Tauri 시제품은 마우스 이동 전달, 페이지로 데이터 보내기, 렌더러 종료 감지, 종료 뒤 알림 클릭에 네이티브 코드가 따로 필요했다.

Electron을 쓰면서 지킬 것:

- 키보드 훅과 Raw Input은 창이 없는 도우미 프로세스에 둔다. 자기 창이 앞에 있고 키보드 Raw Input을 등록한 프로세스는 훅 콜백을 받지 못한다(두 셸 모두 같았다).
- 클릭 통과는 도우미의 마우스 훅이 전환한다.
- HUD 창은 화면마다 하나, 크기를 고정한다. 숨겼다 보인 뒤에는 1px 크기 변경으로 클릭을 되살린다. 전체 화면 크기는 만든 뒤 `setBounds`로 준다.
- 포인터를 따라가는 동반자는 작은 창으로 시작하고, 실제 PC에서 CPU를 잰 뒤 네이티브로 그릴지 정한다.
- 화면 캡처는 도우미가 한다. `getDisplayMedia`는 정지한 화면에서 12번 중 8번 검은 프레임을 냈다.
- GPU 프로세스가 죽으면 창을 되살린다. ARM64 VM에서 종료 코드 34로 7번 죽었고 원인은 모른다.

결정을 뒤집을 수 있는 것: 실제 GPU가 있는 PC에서 전체 화면 투명 창의 CPU와 전력, GPU 프로세스 종료의 원인, 배율이 섞인 여러 모니터와 전체 화면 앱, 관리자 권한 창. 페이지, client-core, 도우미는 셸을 모른다(셸에 닿는 코드는 `web/desktop/src/page/shell.ts`와 client-core의 `shell` 호출뿐이다). 바꾸게 되면 셸만 다시 쓴다.

네이티브 도우미의 근거(Win32 프로브, 같은 VM): 키 이벤트 20,000개에서 유실 0. 마이크는 미리 열어 두면 첫 프레임 p95 18 ms, 누를 때 열면 169 ms. 1920px JPEG까지 캡처 p95는 DXGI가 122~128 ms로 기준 안이고, WGC(172~287 ms)와 GDI(163~196 ms)는 기준을 넘는다. 캡처에서 Picky 그림을 빼려면 DXGI에서 `DwmFlush` 두 번 뒤의 프레임을 쓴다. 시스템 소리에서 Picky 소리는 65~69 dB 낮게 빠지고, 샘플은 패킷 시각으로 놓는다. 관리자 권한 창이 앞에 있으면 훅도 Raw Input도 키를 보지 못하므로, 그 창이 앞으로 오면 PTT를 끝낸다. 한/영 키와 한자 키는 뗌 이벤트가 없어 누르고 있는 키로 쓸 수 없다.
