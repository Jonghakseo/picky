# Host 백그라운드 모드

[하네스 고도화 전략](./harness-upgrade-plan.md) 4.5절 "Host를 앱과 따로 켜 두기"(단계 A2)의 구현 계약과 진행 상태다. 앱을 끝내도 Host와 실행 중인 Pickle이 남고, Host가 다시 떠도 같은 빌드의 데몬을 이어받게 한다. 2026-12-10 지휘 세션이 A2를 6개 PR(U1~U6)로 나눴다. 이 문서는 U1(agentd 쪽 코어)에서 만들었고, 뒤 단위가 자기 절을 "구현됨"으로 고치고 실제와 다른 점을 적는다.

## 진행 상태

| 단위 | 범위 | 상태 |
| --- | --- | --- |
| U1 | 수명 모드, Host 토큰과 신원, Host 하나만, 이어받기와 데몬 수명(고아 규칙), 실행 환경, 로그, 생명주기 명령 | 구현됨(2026-12) |
| U2 | 앱 런처의 실행 모드(`appChild`, `background`), 붙기, 상태 표시 | 계획 |
| U3 | LaunchAgent 등록과 끄는 길 | 계획 |
| U4 | 실행본 복사(`<app support>/Runtime/<buildId>/`)와 버전 교체(`retireHost idle`) | 계획 |
| U5 | 앱이 없는 동안의 기능 점검, 잠자기 방지, 기본값 켜기 | 계획 |
| U6 | Host가 띄우는 원격 게이트웨이 | 계획 |

지휘 세션이 정한 결정(사용자가 뒤집을 수 있음):

| # | 결정 |
| --- | --- |
| D1 | Host와 데몬은 번들 밖 `<app support>/Runtime/<buildId>/`의 복사본에서 돈다(U4). 그 전까지는 번들에서 바로 돈다 |
| D2 | 빌드가 다른 새 앱은 옛 Host에 `retireHost idle`을 보내고, 실행 중인 일이 끝나면 새 Host로 바뀐다. "지금 바꾸기"는 `retireHost now` |
| D3 | 원격 게이트웨이도 A2에 넣는다(U6) |
| D4 | 단계 A(Host 시계)를 기다리지 않고 A2를 먼저 한다. 코드상 의존이 없다 |
| D5 | 앱이 없을 때 Vault "매번 묻기" 승인은 앱이나 폰이 붙을 때까지 기다린다 |
| D6 | U1~U4 동안 백그라운드 모드는 기본 꺼짐이다. U5가 릴리즈 빌드의 기본값을 켠다. 개발 빌드는 계속 꺼짐 |

## 두 가지 수명

`PICKY_HOST_LIFETIME` 환경 변수가 정한다(`agentd/src/host/lifetime.ts`).

- `app`(값이 없거나 다른 값일 때): 지금과 같다. 앱이 Host를 자식으로 띄우고, Host와 데몬은 `PICKY_AGENTD_PARENT_PID`(앱 PID)를 보고 앱과 함께 끝난다. 앱이 준 `PICKY_AGENTD_TOKEN`과 `PICKY_APP_RUN_ID`를 쓴다.
- `background`: Host는 앱 PID를 보지 않는다(환경에 있어도 무시하고 데몬에도 넘기지 않는다). 앱은 붙었다 떨어지는 클라이언트일 뿐이다. Host가 끝나는 경우는 `stopHost`, `retireHost`, 신호(SIGTERM, SIGINT), 오류다.

## 신원

- **토큰.** background Host는 `<app support>/Host/host-token`(0600)의 토큰을 쓴다. 없거나 쓸 수 없는 값이면 새로 만들고, 있으면 다시 쓴다. 그래서 다시 뜬 Host도 이어받을 데몬과 같은 토큰을 가진다.
- **빌드 ID.** 같은 빌드의 앱과 agentd가 같은 문자열을 가진다. 호환 판단은 문자열 완전 일치뿐이다.
  - 패키지 앱: `scripts/package-signed-app.sh`가 `<MARKETING_VERSION>+<빌드 라벨>`(빌드 라벨은 채널, 빌드 번호, git SHA, 시각)을 만들어 번들 안 `agentd/dist/build-info.json`(`{ "buildId", "appVersion" }`)과 앱 Info.plist의 `PickyBuildId`에 같이 쓴다. 패키징마다 다른 ID다.
  - 로컬 컴파일: `agentd/scripts/build.mjs`가 `dist/build-info.json`에 `dev-<package version>+<git sha>.<시각>`을 쓴다.
  - tsx로 소스를 바로 돌리면 파일이 없어 `dev`다.
- **연결 파일.** `agentd-connection.json`(0600)에 `hostBuildId`, `hostLifetime`(`app`|`background`), `hostRunId`(Host 프로세스마다 새 값)를 더했다. 두 수명 모두 쓴다. background Host는 `appVersion`을 `build-info.json`에서 읽는다.

## Host 하나만

지원 폴더 하나에 Host 하나만 돈다. 두 수명 모두, Host는 데이터베이스·연결 파일·로그·데몬 등 무엇이든 열거나 쓰기 전에 두 가지를 확인한다(`agentd/src/host/lifetime.ts`, `host/main.ts` 맨 앞).

1. `<app support>/Host/host.pid`를 배타적으로 만든다(임시 파일에 다 쓴 뒤 `link`). 파일이 있고 그 PID가 살아 있는 Host 프로세스(명령줄이 `host/index.js` 또는 `host/index.ts`)면 다른 Host가 폴더를 쥐고 있다. 죽은 Host가 남긴 파일은 바꿔 쓴다. Host가 끝날 때 파일이 자기 PID면 지운다.
2. 들을 포트(background는 기본 17631)를 잠깐 열어 본다. pid 파일을 쓰지 않는 Host(이 변경 전 빌드)가 포트를 쥐고 있을 수 있다. 같은 순간 둘이 오래된 pid 파일을 가져가도 포트를 둘이 열 수는 없으므로, 실제 listen의 `EADDRINUSE`도 같은 경우로 본다.

다른 Host가 폴더를 쥐고 있으면 아무것도 열지 않고 끝난다.

- background Host: `host already running`을 로그 파일에 남기고 **종료 코드 0**. launchd의 `KeepAlive={SuccessfulExit=false}`가 다시 띄우지 않게 하려는 것이다.
- app 모드 Host: 쥔 Host를 알아본 경우(pid 파일, 또는 포트가 막혔고 연결 파일이 살아 있는 Host를 가리킴) **종료 코드 73**(`HOST_ALREADY_RUNNING_EXIT_CODE`)과 stderr 한 줄 `picky-host-already-running <JSON>`을 남긴다. 앱은 이것을 크래시가 아니라 "다른 Picky Host가 이미 실행 중"으로 분류한다(앱 쪽 처리는 U2). 포트만 막혔고 Host를 알아보지 못하면(다른 프로그램일 가능성이 크다) 예전과 같이 `Error: listen EADDRINUSE: address already in use 127.0.0.1:<port>` 한 줄과 종료 코드 1로 끝나, 지금 앱의 포트 충돌 안내가 그대로 나온다. 어느 경우든 아무것도 열지 않는다. JSON은 `{ "pid", "lifetime"?, "buildId"? }`다. `lifetime`과 `buildId`는 그 Host가 쓴 `agentd-connection.json`이 같은 PID를 가리킬 때만 채우며, `buildId`는 background Host일 때만 넣는다. 읽는 함수는 `parseHostAlreadyRunningLine`이다. 예: `picky-host-already-running {"pid":4242,"lifetime":"background","buildId":"0.21.0+beta.812-abc1234-20261210T070000Z"}`.

## 이어받기와 데몬 수명

- **레지스트리.** `Host/daemons.json`의 데몬마다 `buildId`(그 데몬을 띄운 Host의 빌드)를 기록하고, 파일 머리에 `hostLifetime`과 `hostBuildId`를 둔다.
- **이어받기.** background Host는 앱 PID 비교 대신, background Host가 쓴 레지스트리에서 엔트리의 `buildId`가 자기 빌드와 같고 데몬의 `hello.instance`가 기록과 맞을 때만 이어받는다(`host/adoption.ts`). app 모드 Host가 쓴 레지스트리의 데몬은 빌드가 같아도 이어받지 않는다(`other-app`): 그 데몬은 앱과 함께 끝난다. 빌드가 다르거나 빌드가 기록되지 않은 데몬은 이어받지 않고 신호도 보내지 않는다(`other-build`). 이런 데몬은 버전 교체(U4)가 다루며, 아무 Host도 붙지 않으면 아래 고아 규칙으로 스스로 끝난다. 새 Host는 레지스트리를 다시 쓰므로 그 엔트리는 레지스트리에서 사라진다.
- **child 재시작 기록.** `app` 모드는 지금처럼 `PICKY_APP_RUN_ID`로 묶는다(`respawnRecordsFor`). background 모드는 같은 빌드의 background Host가 쓴 기록만 쓴다(`backgroundRespawnRecords`).
- **이어받기 중에 멈출 때.** `stopHost`, `retireHost`, 신호가 이어받기 판단 중에 오면 Host는 판단이 끝나기를(최대 4초) 기다리고, 이어받았을 데몬도 다른 데몬과 함께 멈춘다. 종료의 강제 시한(1.9초)은 그 기다림이 끝난 뒤부터 센다. app 모드에서는 앱이 2초 뒤 Host를 SIGKILL하지만, 그 모드의 데몬은 앱 PID를 보고 함께 끝난다. 레지스트리에서만 빠지고 살아 남는 데몬이 없게 하려는 것이다.
- **데몬 환경.** background Host가 띄우는 데몬은 `PICKY_AGENTD_PARENT_PID` 대신 `PICKY_AGENTD_HOST_PID`(Host PID)와 `PICKY_AGENTD_BUILD_ID`(Host의 빌드)를 받는다(`HostSupervisor.daemonEnvironment`). Host가 죽어도 데몬은 남는다. launchd가 Host를 다시 띄울 때 데몬이 함께 죽지 않도록 U3의 plist는 `AbandonProcessGroup=true`를 쓴다.
- **primary가 끝나면.** Host는 지금처럼 primary의 종료 코드로 끝나되, background Host는 primary가 0으로 끝나도(신호) 1로 끝난다. 묻지 않은 primary 종료는 오류이므로 launchd가 다시 띄운다.
- **고아 규칙**(`agentd/src/application/orphan-exit.ts`). `PICKY_AGENTD_HOST_PID`를 받은 데몬은 그 PID가 더는 Host 프로세스가 아니고(재사용된 PID는 Host로 치지 않는다) 어떤 Host도 완료 링크(`pickleCompletion`)를 쥐고 있지 않은 상태가 10분(`PICKY_AGENTD_ORPHAN_EXIT_MS`, 테스트용) 이어지면, 쉬고 있을 때 스스로 끝난다. 일하는 중이면 기다렸다가 같은 판단을 다시 한다. 새 Host가 링크를 붙이면 시계는 처음으로 돌아간다. 연결 파일이 살아 있는 같은 빌드의 background Host를 가리킬 때도 시계를 멈춘다. 다시 뜬 Host는 이어받기 전에 연결 파일을 쓰므로, 이어받힐 데몬이 링크가 붙기 직전에 끝나지 않는다. 다른 빌드의 Host는 이 데몬을 이어받지 않으므로 시계를 멈추지 않는다.
  - child: `child-idle-eligibility.ts`의 `orphanExitBlocker`. 감시는 세션을 불러온 뒤에 시작하므로, 그때 세션이 없는 child(Host가 child를 띄운 뒤 생성 명령을 보내기 전에 죽었거나 세션 파일을 읽지 못함)는 할 일이 없다고 보고 끝낸다. 쉬는 Pickle 내려놓기와 같은 규칙에서 세 가지를 뺐다. 비동기 추적을 하지 않는 Pickle도 저장된 상태로 판단하고, Pi 세션 파일이 있는지와 보관됐는지는 보지 않는다(보관된 Pickle의 child는 app 모드에서 앱과 함께 끝났다). 턴 실행, 대기 중인 질문, 대기열과 예약 메시지, 보내는 중인 완료는 그대로 남게 한다.
  - primary: 메인 턴이 돌거나 끝나지 않은 Task(메인 Task, 예약 실행, 회의 Task)가 있으면 남는다.

## 실행 환경

background Host는 앱이 넘기던 환경을 스스로 만든다(`agentd/src/host/background-environment.ts`). 앱 쪽 원본은 `Picky/PickyAgentDaemonLauncher.swift`의 `baseLaunchEnvironment`, `applyPrimaryEnvironment`, `applyPersistedSettingsEnvironment`, `augmentedExecutablePATH`다.

- `PATH`: 있던 값 뒤에 `~/Library/pnpm`, `PNPM_HOME`, `/opt/homebrew/bin`, `/usr/local/bin`, 시스템 경로를 없는 것만 붙인다(`agentd/src/platform/tool-path.ts`의 `launchPathFallbacks`). 그다음 Pi의 `bin`을 맨 앞에 둔다.
- Pi: `PickyPiInstallation.resolve`와 같은 순서로 `PI_CODING_AGENT_DIR`과 `PICKY_PI_BINARY_PATH`를 정한다.
- 앱 설정 값: `<app support>/Settings/settings.json`을 읽기만 한다(주인은 앱). 쓰는 키는 `PickySettings`의 Codable 키 `defaultCwd`, `mainAgentCwd`, `piBinaryPath`, `piCodingAgentDir`, `mainAgentModelPattern`, `mainAgentThinkingLevel`, `pickleAgentModelPattern`, `pickleAgentThinkingLevel`, `mainAgentDisplayName`, `archivedPickleAutoDeleteEnabled`다. 값마다 따로 읽어, 없거나 타입이 다른 키는 Host를 띄운 환경의 값을, 그것도 없으면 앱의 기본값을 쓴다. 이미 코어 설정(primary)으로 옮겨 간 값은 primary가 읽는다.
- 포트는 `PICKY_AGENTD_PORT`가 없으면 17631이다.
- Pi 경로처럼 Host와 primary를 다시 띄워야 바뀌는 설정은 background 모드에서는 앱이 "백그라운드 다시 시작"(U3)으로 반영한다. Host가 스스로 내려가지 않는다.

## 로그

background 모드에서는 앱이 데몬 출력 파이프를 쥐지 않는다(`agentd/src/host/log-files.ts`). Host가 `Logs/agentd.stdout.log`, `Logs/agentd.stderr.log`를 append로 열어 자기 `process.stdout`·`process.stderr`를 그쪽으로 돌리고, 같은 파일을 데몬의 stdout·stderr로 준다. 데몬은 Host가 사라져도 그 파일에 계속 쓴다. 크기와 개수는 앱의 `PickyRotatingLogFile`과 같다(50MB, 3개). 회전은 Host가 시작할 때와 5분마다 하며, 데몬이 쥔 파일 설명자가 그대로 쓰이도록 이름을 바꾸지 않고 `.1`로 복사한 뒤 비운다. 준비 신호는 지금처럼 fd 3이다.

## 생명주기 명령 (버전과 상관없이 고정)

`/host` 엔드포인트에 세 명령을 더했다(`agentd/src/host/lifecycle-protocol.ts`, fixture는 `contracts/host-lifecycle/`). 새 앱이 다른 빌드의 Host에 보내는 유일한 말이므로 **모양을 바꾸지 않는다**. 필드는 더할 수만 있고 지우거나 이름·뜻을 바꾸지 않는다. 명령은 어떤 `protocolVersion`이든 받고, 이어받기가 끝나기를 기다리지 않고 바로 답한다. 응답을 읽는 쪽도 `protocolVersion`을 따지지 않아야 한다. 두 수명 모두 받는다.

| 명령 | 응답 | 동작 |
| --- | --- | --- |
| `hostStatus` | `hostStatusReport { buildId, lifetime, pid, runId, retiring, work: { runningPickles, mainTurnRunning, runningTasks } }` | 아래 "남은 일" 참고. `retiring`은 U4 전까지 늘 `false` |
| `stopHost { runId? }` | `hostStopping` | 답을 보낸 뒤 지금의 종료 절차(모든 데몬에 신호, 1.5초 뒤 강제)로 끝나고 **종료 코드 0** |
| `retireHost { when: "now", runId? }` | `hostRetiring { when }` | `stopHost`와 같지만 **종료 코드 75**(launchd가 다시 띄운다) |
| `retireHost { when: "idle" }` | `error { code: "notSupported" }` | U4가 구현한다. 생명주기의 `error`는 `code`가 열린 문자열이다. 모르는 코드는 그 명령의 실패로 읽는다 |

`runId`(선택)는 보내는 쪽이 뜻하는 Host 실행(`hostStatus.runId`, 연결 파일의 `hostRunId`)이다. 값이 있고 이 Host의 실행과 다르면 `error { code: "hostRunMismatch" }`로 거절한다. 그사이 다시 뜬 Host가 옛 실행에 보낸 교체·중지 명령을 받지 않게 하려는 것이다.

남은 일(`work`)을 세는 기준(`agentd/src/host/host-status.ts`):

- `runningPickles`: 살아 있는 child 중 저장된 상태가 `running`이나 `queued`인 Pickle, 그리고 Host가 아직 시작하고 있는 child(답하지 않은 생성이나 깨우기). 사용자 답을 기다리는 Pickle(`waiting_for_input`)은 세지 않는다.
- `mainTurnRunning`: primary의 `getMainAgentStatus`. 2초 안에 답이 없으면 `false`.
- `runningTasks`: 끝나지 않은 메인 Task(같은 응답, 답이 없으면 0)와, Host가 primary에 맡기고 아직 답을 기다리는 요청(회의 요약, 브리핑, 자료 읽기, 가상 회의 답).
- 아직 세지 않는 것(U4가 채운다): Cron 예약 실행 Task와 회의 Task. primary의 `getMainAgentStatus`가 이 둘을 알리지 않는다. primary의 고아 규칙은 이 둘도 일로 본다.

fixture는 **버전을 넘어 고정**이다. 다른 `protocolVersion`으로 보낸 `hostStatus`와 `retireHost`도 fixture로 고정했다. 위치는 `contracts/host/`가 아닌 `contracts/host-lifecycle/`이다. `PickyHostProtocolContractTests.everyHostFixtureIsExercised`가 `contracts/host/`의 파일 목록 전체를 Swift 모델로 디코딩하도록 묶여 있어, 앱 모델(U2) 없이 그 폴더에 넣으면 Swift 테스트가 깨진다. U2가 모델을 달 때 옮겨도 된다. 응답 이벤트 이름은 `hostStatusReport`, `hostStopping`, `hostRetiring`이다(지휘 세션의 제안 `hostStatus`, `hostStopAccepted { kind }`와 다르다).

## 검증

`agentd/src/host/host-background-e2e.test.ts`가 임시 지원 폴더와 임의 포트로 실제 Host(mock runtime)를 띄워 확인한다: 앱 클라이언트가 끊기고 부모로 준 PID가 사라져도 Host·primary·child가 남는다. Host만 SIGKILL하고 다시 띄우면 같은 빌드의 primary·child를 이어받고 일하던 Pickle이 그대로 일한다. 빌드가 다른 엔트리는 이어받지 않고 프로세스도 건드리지 않는다. 두 번째 Host는 0으로 끝나고 데몬과 파일을 건드리지 않는다. Host가 없어진 뒤 쉬는 child와 primary는 고아 시간 뒤 끝나고 일하는 child는 일이 끝난 뒤 끝난다. `stopHost`는 0, `retireHost now`는 75로 끝난다. `app` 모드의 기존 e2e는 그대로 통과한다.

## 확인하지 못한 것

- launchd가 띄운 Host(U3)와 실제 앱의 붙기(U2)는 이 단위에서 돌려 보지 않았다.
- **U2 전 릴리즈.** 이 변경이 U2보다 먼저 나가면, 다른 Host가 폴더를 계속 쥐고 있는 경우(같은 지원 폴더를 쓰는 개발 빌드와 릴리즈 앱) 지금 앱은 73을 모르므로 재시작 다섯 번 뒤 일반 크래시로 보인다. 예전에도 그 경우는 포트 충돌로 실패했다. 짧은 겹침(앱 종료, 업데이트)은 재시도 안에 풀린다.
- **pid 파일과 PID 재사용.** 남은 `host.pid`의 PID를 다른 지원 폴더의 Host가 재사용하면 그 Host가 폴더를 쥔 것으로 본다(명령줄만 확인한다). 드물지만 파일을 지우기 전까지 풀리지 않는다.
- 같은 빌드라도 background Host가 죽은 뒤 app 모드 Host가 뜨면 background 데몬을 이어받지 않으므로(`other-app`), 고아 규칙으로 끝날 때까지 아래와 같은 겹침이 생길 수 있다.
- **이어받지 않은 데몬과 겹치기.** 옛 Host가 죽은 뒤 다른 빌드의 Host가 뜨면(개발 빌드는 컴파일마다 빌드 ID가 바뀌어 흔하다), 이어받지 않은 옛 데몬은 고아 규칙으로 끝날 때까지(10분, 일하는 중이면 일이 끝날 때까지) 남는다. 그동안 새 Host가 자기 primary를 띄우므로 primary 둘이 같은 저장소에 붙고, 앱이 그 Pickle에 메시지를 보내거나 예약 메시지가 깨우면 같은 세션 홈에 child가 하나 더 뜰 수 있다. 같은 빌드라도 3초 안에 `hello`에 답하지 못한 child(`unverified`)는 같은 길을 탄다. 새 Host가 레지스트리를 다시 쓰면 이 엔트리는 사라진다. 정상 흐름에서는 옛 Host가 살아 있어 U4의 교체를 거친다. 이 겹침을 막는 일(레지스트리에 남겨 두기, 그 세션의 child와 primary 시작 미루기)은 U4에서 정한다.
