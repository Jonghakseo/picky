# Picky 멀티 플랫폼 준비 계획

_상태: 0단계 적용, 1~5단계는 계획 · 작성일: 2026-10-18_

나중에 Electron이나 Tauri로 Windows·Linux 클라이언트를 붙일 수 있도록, Picky.app이 쥐고 있는 제어와 제품 상태를 플랫폼 중립 코어로 옮기는 단계별 리팩터링 계획이다. 기준은 안정성이다. 단계마다 따로 끝내고, 각 단계가 끝난 시점에도 Mac 앱은 지금처럼 동작해야 한다.

이 문서는 계획이다. 0단계만 적용됐고, 1단계부터는 단계마다 사용자가 진행을 정한 뒤 시작한다. 계획에 적혀 있다는 이유만으로 다음 단계를 구현하지 않는다.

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
| 1. 제품 상태를 TS로 | 설정을 코어 설정과 Mac 화면 설정으로 나눈다. 독 그룹·순서·읽음 상태를 primary agentd가 저장하고 방송한다. 설정·그룹 되묻기 브리지를 없앤다. API 키는 비밀값 포트 뒤로 보낸다. 새 프로토콜 메시지부터 zod에서 Swift 모델을 생성한다 | CLI와 폰이 Mac 앱에 묻지 않고 같은 설정·그룹·읽음 상태를 읽는다. `settingsControl` capability와 `manageGroups` operation이 기준선에서 빠진다 |
| 2. 코어(Host) 세우기 | 게이트웨이의 데몬 모으기·라우팅 코드를 코어로 올린다. child 생성·해제, 소유권 판정, 완료 알림 라우팅을 코어 정책으로 옮긴다. primary가 child 세션까지 나열하는 겹침을 없앤다 | 소유권 규칙이 한 벌만 남는다. Swift 풀·라우터·원장이 빠지고 Mac 앱은 세션 제어 포트에만 붙는다 |
| 3. OS 쪽 포트 정의 | `desktop` 프로필을 기능별 capability(오버레이·알림·PTT)로 나눈다. 클라우드 STT/TTS를 음성 포트 어댑터로 옮긴다(Apple 온디바이스 인식은 Mac 어댑터). git 리뷰 계산을 agentd 한 곳으로 모은다. 음성·PTT 상태 머신은 시나리오 fixture로 동작을 고정한다 | 새 OS 앱이 채워야 할 포트 목록이 테스트로 정해진다 |
| 4. 공유 웹 UI 기반 | `agentd/web`을 독립 패키지로 떼고 전송 계층에 로컬 코어 연결을 추가한다. 디자인 토큰 원본을 Swift에서 중립 JSON으로 옮긴다. 상태 표시 같은 화면 규칙은 TS 원본과 공용 fixture로 둔다 | 셸 없이 브라우저 데스크톱 모드로 Linux·Windows에서 Picky를 쓸 수 있다 |
| 5. 멀티 플랫폼 셸 | Electron과 Tauri를 포트 위에서 1~2주 스파이크로 비교해 고른다. OS별 Node 런타임·서명·자동 업데이트를 만든다. OS 어댑터는 트레이·알림, PTT·마이크, 화면 캡처, 오버레이 순서로 붙인다 | Windows·Linux 사용자에게 배포한다. macOS는 Swift 앱을 유지한다 |

3단계와 4단계는 함께 진행해도 된다. 4단계의 패키지 분리와 디자인 토큰 작업은 코어 완성을 기다리지 않는다.

모든 단계에 공통으로 적용하는 규칙:

- 옮기기 전에 그 동작을 지키는 테스트를 먼저 확인한다. 없으면 필요한 경우만 추가한다(`docs/refactoring-principles.md`).
- 한 커밋에는 동작을 바꾸지 않는 이동 하나만 담는다. 동작 변경은 따로 한다.
- HUD 이벤트 경로가 바뀌면 바꾸기 전후 지연을 `docs/perf-profiling.md` 방식으로 잰다.
- 실행 중인 Picky 앱은 다시 시작하지 않는다. 런타임 확인은 별도 포트의 mock 데몬으로 한다(`AGENTS.md`).

## 4. 0단계: 결합이 더 늘지 않게 막기 (적용됨)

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
| Swift 영속 상태 | `PickySettings` 최상위 CodingKey 87개, UserDefaults를 쓰는 Swift 파일 19개 | `SWIFT_STATE_EXCEPTIONS`에 `mac-presentation` 또는 `core-pending`으로 분류한 항목 |

가드가 실패하면 이렇게 판단한다.

1. CLI, 폰, 앞으로 생길 Windows·Linux 클라이언트도 알아야 하는 상태라면 agentd에 둔다.
2. 그런 상태지만 agentd 쪽 저장소가 아직 없다면(1단계 전 설정 등) `core-pending`으로 예외에 올리고 옮길 단계를 적는다. 빚을 숨기지 않고 목록으로 남기는 방식이다.
3. 이 Mac의 창·패널 위치처럼 화면 표시 상태라면 `mac-presentation`으로 올린다.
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

## 5. 단계 전에 확인할 것

- **2단계 전:** 코어 프로세스를 한 번 더 거치면 HUD 이벤트가 늦어지는지 잰다. Mac 앱이 지금처럼 데몬에 직접 붙는 경로를 남길지도 이 측정으로 정한다.
- **3단계 전:** 음성 인식을 코어 경유로 바꿀 때 첫 부분 결과가 늦어지는지 잰다.
- **5단계 전:** Windows에서 Pi SDK와 도구(셸, 경로, 프로세스 그룹)가 동작하는지 확인한다. 아직 확인하지 않았다.

## 6. 하지 않는 것

- 지금 Electron과 Tauri 중 하나로 정하는 것. 4단계가 끝나면 셸이 할 일이 화면과 OS 어댑터만 남아 비교가 쉬워진다.
- HUD와 Hub를 웹으로 다시 쓰는 것. macOS는 Swift 앱을 유지한다.
- 음성·PTT 상태 머신을 TS로 옮기는 것. 3단계에서 fixture로 동작만 고정한다.
- agentd와 Pi의 실행 구조를 바꾸거나 실행을 원격으로 옮기는 것.
