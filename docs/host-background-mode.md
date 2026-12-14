# Host 백그라운드 모드

[하네스 고도화 전략](./harness-upgrade-plan.md) 4.5절 "Host를 앱과 따로 켜 두기"(단계 A2)의 구현 계약과 진행 상태다. 앱을 끝내도 Host와 실행 중인 Pickle이 남고, Host가 다시 떠도 같은 빌드의 데몬을 이어받게 한다. 2026-12-10 지휘 세션이 A2를 6개 PR(U1~U6)로 나눴다. 이 문서는 U1(agentd 쪽 코어)에서 만들었고, 뒤 단위가 자기 절을 "구현됨"으로 고치고 실제와 다른 점을 적는다.

## 진행 상태

| 단위 | 범위 | 상태 |
| --- | --- | --- |
| U1 | 수명 모드, Host 토큰과 신원, Host 하나만, 이어받기와 데몬 수명(고아 규칙), 실행 환경, 로그, 생명주기 명령 | 구현됨(2026-12) |
| U2 | 앱 런처의 실행 모드(`appChild`, `background`), 붙기, 상태 표시 | 구현됨(2026-12) |
| U3 | LaunchAgent 등록과 끄는 길 | 구현됨(2026-12) |
| U4 | 실행본 복사(`<app support>/Runtime/<buildId>/`)와 버전 교체(`retireHost idle`) | 구현됨, 자세한 내용은 [host-version-handover.md](host-version-handover.md) |
| U5 | 앱이 없는 동안의 기능 점검, 잠자기 방지, 기본값 켜기 | 구현됨(2026-12) |
| U6 | Host가 띄우는 원격 게이트웨이와 터널, 앱 없이 쓰는 폰·Telegram | 구현됨(2026-12) |

지휘 세션이 정한 결정(사용자가 뒤집을 수 있음):

| # | 결정 |
| --- | --- |
| D1 | Host와 데몬은 번들 밖 `<app support>/Runtime/<buildId>/`의 복사본에서 돈다(U4). 그 전까지는 번들에서 바로 돈다 |
| D2 | 빌드가 다른 새 앱은 옛 Host에 `retireHost idle`을 보내고, 실행 중인 일이 끝나면 새 Host로 바뀐다. "지금 바꾸기"는 `retireHost now` |
| D3 | 원격 게이트웨이도 A2에 넣는다(U6) |
| D4 | 단계 A(Host 시계)를 기다리지 않고 A2를 먼저 한다. 코드상 의존이 없다 |
| D5 | 앱이 없을 때 Vault "매번 묻기" 승인은 앱이나 폰이 붙을 때까지 기다린다 |
| D6 | U1~U4 동안 백그라운드 모드는 기본 꺼짐이었다. U5부터 설치된 릴리즈 빌드에서 기본 켜짐이다. 개발 빌드는 계속 꺼짐 |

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
| `hostStatus` | `hostStatusReport { buildId, lifetime, pid, runId, retiring, work: { runningPickles, mainTurnRunning, runningTasks }, adopting? }` | 아래 "남은 일" 참고. `adopting`(U4에서 더함)은 Host가 기록된 데몬을 아직 이어받는 중이라 `work`가 그 Pickle을 셀 수 없다는 뜻이다. 읽는 쪽은 다시 묻는다. 없는 필드는 `false`로 읽는다 |
| `stopHost { runId? }` | `hostStopping` | 답을 보낸 뒤 지금의 종료 절차(모든 데몬에 신호, 1.5초 뒤 강제)로 끝나고 **종료 코드 0** |
| `retireHost { when: "now", runId? }` | `hostRetiring { when }` | `stopHost`와 같지만 **종료 코드 75**(launchd가 다시 띄운다) |
| `retireHost { when: "idle" }` | `hostRetiring { when: "idle" }` | 하던 일을 마치고 끝난다. 새 일은 `hostRetiring` 오류로 거절하고, `work`가 두 번 연속 0이면 데몬을 모두 내리고 75로 끝난다([host-version-handover.md](host-version-handover.md)). U4 전 빌드의 Host는 `error { code: "notSupported" }`로 답한다. 생명주기의 `error`는 `code`가 열린 문자열이다. 모르는 코드는 그 명령의 실패로 읽는다 |

`runId`(선택)는 보내는 쪽이 뜻하는 Host 실행(`hostStatus.runId`, 연결 파일의 `hostRunId`)이다. 값이 있고 이 Host의 실행과 다르면 `error { code: "hostRunMismatch" }`로 거절한다. 그사이 다시 뜬 Host가 옛 실행에 보낸 교체·중지 명령을 받지 않게 하려는 것이다.

남은 일(`work`)을 세는 기준(`agentd/src/host/host-status.ts`):

- `runningPickles`: 살아 있는 child 중 저장된 상태가 `running`이나 `queued`인 Pickle, 그리고 Host가 아직 시작하고 있는 child(답하지 않은 생성이나 깨우기). 사용자 답을 기다리는 Pickle(`waiting_for_input`)은 세지 않는다.
- `mainTurnRunning`: primary의 `getMainAgentStatus`. 2초 안에 답이 없으면 `false`.
- `runningTasks`: 끝나지 않은 메인 Task(같은 응답, 답이 없으면 0)와, Host가 primary에 맡기고 아직 답을 기다리는 요청(회의 요약, 브리핑, 자료 읽기, 가상 회의 답).
- U4가 더한 것: Cron 예약 실행 Task와 회의 Task(primary의 `getMainAgentStatus`가 `otherTaskRuns`로 알린다), Host가 받았지만 아직 답하지 않은 생성 명령과 `runScheduledJob`(`host-retirement.ts`의 `AcceptedWork`). 마무리 중인 Host는 primary가 답하지 않은 읽기를 0으로 치지 않는다.

fixture는 **버전을 넘어 고정**이다. 다른 `protocolVersion`으로 보낸 `hostStatus`와 `retireHost`도 fixture로 고정했다. 위치는 `contracts/host/`가 아닌 `contracts/host-lifecycle/`이고, U2에서도 옮기지 않았다. 다른 버전의 메시지가 들어 있어 `contracts/host/`의 계약 테스트(같은 버전만 읽음)와 섞지 않는다. agentd 쪽 테스트와 Swift 쪽 `PickyHostLifecycleContractTests`가 같은 폴더를 읽고, Swift 쪽은 폴더의 파일을 하나도 빠짐없이 다룬다. 응답 이벤트 이름은 `hostStatusReport`, `hostStopping`, `hostRetiring`이다(지휘 세션의 제안 `hostStatus`, `hostStopAccepted { kind }`와 다르다).

## 앱의 실행 모드 (U2)

앱의 런처(`Picky/PickyAgentDaemonLauncher.swift`)는 두 모드로 돈다(`PickyHostLifetimeMode`, `Picky/PickyHostLifetime.swift`).

- **모드 고르기.** 환경 변수 `PICKY_BACKGROUND_HOST=1`(켜기)·`0`(끄기)이 한 번의 실행에 한해 앱 설정 `backgroundHost.enabled`(U5부터 기본 켜짐, 화면은 U3)보다 앞선다. 설정은 U3부터 릴리즈 빌드에서만 본다(아래 U3 절). 단위 테스트 호스트(VM UI 게이트 포함)는 언제나 `appChild`다. U2까지는 아무도 켜지 않으므로 사용자에게 바뀌는 것은 아래 "`appChild`에서 바뀐 것" 뿐이다.
- **`appChild`**: 지금과 같다. Host를 자식으로 띄우고(`PICKY_HOST_LIFETIME=app`, `PICKY_AGENTD_PARENT_PID`, 실행마다 새 토큰), 출력 파이프를 `agentd.*.log`에 쓰고, 앱이 끝날 때 Host를 내린다.
- **`background`**: 앱이 클라이언트를 하나라도 만들기 전에 `Host/host-token`을 읽는다. 없거나 Host가 쓰지 않을 값(agentd의 `TOKEN_PATTERN`에 맞지 않음)이면 같은 규칙으로 새로 만든다(O_EXCL, 0600). 그래서 이 실행의 모든 클라이언트가 처음부터 Host와 같은 토큰을 쓴다. 그다음 `PickyBackgroundHostConnector`가 정한다.
  - 연결 파일(0600이 아니면 믿지 않음)의 pid가 살아 있고 **그 프로세스가 Host 진입점(`…/host/index.js|ts`)을 실행 중일 때만** Host가 있다고 본다. 인자는 `KERN_PROCARGS2`로 읽으며 agentd의 `isHostProcess`와 같은 규칙이다. 크래시한 Host가 남긴 파일의 pid를 다른 프로그램이 쓰고 있으면 Host가 없는 것이고, 그 프로그램에는 신호를 보내지 않는다.
  - 토큰이 다르면 다른 Picky의 Host다(예: 개발 빌드가 띄운 app 모드 Host). **멈추지 않고** 아래 실패 상태로 끝난다.
  - `hostStatus`가 `background`이고 빌드가 같으면 붙는다(`hostEndpoint`를 내면 기존 `PickyHostClient`와 세션 연결이 그대로 따라온다).
  - `app` 모드 Host이면 `stopHost { runId }`로 멈추고 새로 띄운다. 빌드가 다르면 릴리즈 빌드는 이 빌드의 실행본 복사가 준비된 뒤 `retireHost idle`로 교체하고([host-version-handover.md](host-version-handover.md)), 복사본이 없는 개발 빌드는 예전처럼 `stopHost` 뒤 새로 띄운다. 응답이 없으면 5초 뒤 SIGTERM, 다시 2초 뒤 SIGKILL을 보낸다. 앱이 끝나면서 기다림이 취소되면 신호로 넘어가지 않고 기다림만 그만둔다(Host가 자기 종료 절차를 끝내게). `hostStatus`가 `adopting`이면 판단하기 전에 다시 묻는다.
  - Host가 없으면 개발용 분리 실행으로 띄운다(`PickyDetachedHostSpawner`): `posix_spawn`의 `SETSID`와 `CLOEXEC_DEFAULT`, 표준 입력은 `/dev/null`, 표준 출력과 오류는 `Logs/agentd.stdout.log`·`agentd.stderr.log`에 덧붙임(Host가 자기 로그로 돌리기 전에 쓰는 줄, 예를 들어 Node가 너무 오래됐다는 줄도 남게), `PICKY_HOST_LIFETIME=background`, 앱 PID 없음. 앱이 도는 동안은 앱이 거두고, 앱이 끝나면 launchd가 거둔다. 그 Host가 연결 파일을 쓰고 `hostStatus`에 답할 때까지(최대 45초) 기다린다. 띄운 Host가 0으로 끝났는데 3초 안에 `Host/host.pid`나 연결 파일로 다른 Host가 보이지 않으면, 포트를 Host 아닌 프로그램이 쥔 것이다. 그때는 기다리지 않고 포트 충돌로 분류한다(재시작 한도 뒤 지금의 포트 충돌 안내). 릴리즈 빌드는 이 자리에서 LaunchAgent를 깨운다(아래 U3 절).
  - 붙은 뒤에는 Host 프로세스를 1초마다 본다. 사라지면 기존 재시작 백오프를 거쳐 위 판단을 처음부터 다시 한다. `/host` 연결이 끊기면 `PickyHostClient`가 지금처럼 다시 붙는다.
  - 앱 종료(`applicationWillTerminate`)는 Host를 내리지 않는다. Sparkle 업데이트 직전(`willRelaunchApplication`)에는 토큰이 이 앱의 것이고 프로세스가 Host일 때만 SIGTERM을 보내고 끝나기를 기다린다(5초 뒤 SIGKILL). 막 띄워 아직 연결 파일이 없는 Host는 띄운 프로세스의 그룹 전체에 같은 신호를 보낸다. Host는 SIGTERM에 `stopHost`와 같은 종료 절차를 밟고 0으로 끝난다. 메인 액터를 막고 있는 자리라 WebSocket 답을 기다릴 수 없어 신호를 쓴다. U4부터는 Host가 번들 밖 실행본 복사본에서 돌면(실행 파일 경로로 판단) 내리지 않고 그대로 둔다. 번들에서 도는 Host만 멈춘다.
  - 앱은 `agentd.*.log`를 쓰지 않는다(Host가 쓴다). "로그 보기"는 같은 파일을 연다. Node가 너무 오래됐다는 줄이나 포트 충돌은 Host가 쓴 stderr 로그에서 이번 실행이 더한 부분만 읽어 지금과 같은 실패로 분류한다. OSC 52 클립보드 가로채기는 background에는 없고, 데몬이 직접 한다(U5).
- **빌드 비교.** 앱이 기대하는 빌드 ID는 **앱이 띄울 agentd의 것**이다. 번들 agentd면 Info.plist `PickyBuildId`, 없으면 번들의 `dist/build-info.json`, 그것도 없으면 `dev`. `PICKY_AGENTD_ROOT`가 컴파일된 agentd를 가리키면 그 `dist/build-info.json`, 소스(tsx)면 `dev`. 비교는 완전 일치이되, **`dev`로 시작하는 값끼리는 일치로 본다.** 로컬 컴파일마다 ID가 바뀌므로(`dev-<버전>+<sha>.<시각>`) 그대로 두면 개발자가 다시 빌드할 때마다 도는 Host와 Pickle을 끊게 된다. 새 코드를 쓰려면 Host를 직접 멈춘다. 릴리즈 ID와 `dev` 값은 서로 맞지 않는다.

### 다른 Picky의 Host를 만났을 때

같은 지원 폴더와 포트를 쓰는 다른 Picky(릴리즈 앱의 background Host 옆에서 켠 개발 빌드, 각자 Host를 띄우는 앱 둘)를 앱이 **스스로 멈추지 않는다**. 그 Host에서 도는 사용자의 Pickle이 끊기기 때문이다(`Picky/PickyAppChildHostGuard.swift`).

- `appChild` 앱은 Host를 띄우기 전에 연결 파일로 위와 같이 살아 있는 Host를 확인하고, 있으면 띄우지 않는다. Host가 **종료 코드 73**으로 끝나도 같다. 쥔 쪽이 background Host면 바로 아래 실패로 간다. 그 밖의 Host(수명을 모르거나 app 모드)는 5초까지 사라지기를 기다린다. 이 앱의 이전 실행이 크래시나 Xcode 재실행으로 끝난 직후, 그 Host가 앱이 없어진 것을 알아채고 내려가는 동안 폴더를 쥐고 있기 때문이다. 사라지면 재시작(백오프 한 번)으로 다시 띄우고, 남아 있으면 실패로 간다. 쥔 쪽은 Host의 `picky-host-already-running {…}` 줄에서 읽고, 그 줄에 수명이 없으면 같은 pid의 연결 파일로 채운다. 종료와 stderr는 어느 쪽이 먼저 오든 같은 결과가 되도록, 늦게 온 줄도 실패 상태를 고친다.
- `background` 앱은 토큰이 다른 살아 있는 Host를 만나면 같은 규칙(5초 기다림 포함)으로 끝난다.
- 상태 패널과 Hub 카드는 쥔 쪽의 빌드와 PID를 보인다.
  - 쥔 쪽이 background Host: "다른 Picky의 백그라운드 작업이 실행 중이에요"와 "그 작업을 멈추고 시작". 누르면 "실행 중인 피클이 작업 도중에 멈춰요"라는 확인 창(경고 모양, HUD 위에 뜨도록 `PickyHUDModalAlert`)을 거친 뒤 그 Host 자신의 토큰과 `runId`로 `stopHost`를 보내고, 끝나기를 기다린 뒤 시작한다.
  - 쥔 쪽이 다른 앱의 app 모드 Host: "다른 Picky가 실행 중이에요"와 "다시 시도". 그 Host는 그 앱과 함께 끝나므로, 여기서 멈추면 그 앱이 다시 띄울 뿐이다.
- 포트만 막혔고 Host를 알아보지 못한 경우(종료 코드 1, `EADDRINUSE`)는 지금의 포트 충돌 안내 그대로다.

### `appChild`에서 바뀐 것: Host가 요청을 받아 끝날 때

- **종료 코드 0**(`stopHost`, Host나 primary가 받은 신호): 누군가 일부러 멈춘 것으로 보고 다시 띄우지 않는다. 상태 패널은 "Picky 로컬 서비스가 멈췄어요"와 "다시 시도"를 보인다. 저절로 다시 띄우면 그 Host를 멈춘 쪽(자기 Host를 띄우려고 멈춘 다른 Picky)과 다투게 된다. 예전에는 크래시와 같이 재시작했다. primary가 SIGKILL로 죽으면 Host는 1로 끝나므로 지금처럼 재시작한다.
- **종료 코드 75**(`retireHost now`): 새 Host를 바로 띄우라는 뜻이므로 백오프 없이, 재시작 한도에 세지 않고 곧바로 띄운다. 띄우자마자 또 75로 끝나기를 세 번 넘게 되풀이하면 그다음은 보통 백오프로 간다.

### 실행 환경 규칙 두 벌

primary의 실행 환경은 두 곳이 만든다. 앱이 띄우는 Host에는 Swift 런처가(`PickyAgentDaemonConfiguration.app(settings:)`와 `environment`), background Host에는 Host 자신이(`background-environment.ts`). 둘을 하나로 합치지는 않았다. `appChild`는 launchd를 거치지 않으므로 앱이 계속 만들어야 하고, background Host는 앱 없이 떠야 한다. 대신 `contracts/host-environment/launch-environment.json`의 사례를 Swift(`PickyHostLaunchEnvironmentContractTests`)와 TS(`background-environment.test.ts`) 테스트가 함께 읽는다. 사례마다 실제 임시 홈 폴더에 실행 파일과 설정 파일을 만들고, PATH 보강 순서, Pi 폴더와 실행 파일, 설정 값과 기본값이 두 쪽에서 같은지 본다. 설정에 `defaultCwd`가 없을 때의 기본 폴더(`<support>/Workspace`)는 앱이 자기 지원 폴더에서 정하므로 공용 사례에 넣지 못했다. TS 테스트만 본다. 사용자가 Pi를 지정하지 않아 PATH에서 찾는 경우도 앱 쪽 검색이 실제 홈과 시스템 폴더를 보므로 공용 사례에 없다.

### U2 검증

- Swift 단위 테스트(가짜 프로세스, 가짜 Host): 모드 고르기, 설정, 토큰 파일, 빌드 ID, 연결 파일, 판단 규칙, 붙기, 교체, 분리 실행, Host가 사라진 뒤 다시 찾기, 실패 분류, 업데이트 직전 정지, 교체 중 앱 종료, 다른 Picky의 Host, 크래시한 Host의 파일, 73과 늦게 온 표식, 종료 코드 0·75. 실제 프로세스로는 분리 실행(새 세션, 환경, 종료 코드)과 Host 진입점 판별.
- 계약: `contracts/host-lifecycle/` 전부(`PickyHostLifecycleContractTests`), `contracts/host-environment/`(Swift·TS).
- 실제 Host(`PickyHostIntegrationTests`, opt-in `TEST_RUNNER_PICKY_HOST_INTEGRATION=1`): 임시 지원 폴더와 임의 포트로 Host가 없을 때 background로 띄우고 붙는다. 런처를 멈춰도 Host가 남아 `hostStatus`에 답하고, 다음 런처는 새로 띄우지 않고 같은 Host에 붙는다. `stopHost`로 끝난다.

### U2에서 남긴 것

- (U4에서 바뀜: 릴리즈 빌드는 교체를 기다린다.) U4 전까지 `background` 앱은 빌드가 다른 background Host를 묻지 않고 멈춘다. 개발 빌드를 `PICKY_BACKGROUND_HOST=1`로 켜면 릴리즈 Host의 작업이 끊길 수 있다. 빌드가 다른 `background` 앱 둘이 함께 열려 있으면 서로의 Host를 바꿔 띄운다.
- `background` 앱은 붙어 있던 Host가 사라진 이유를 모른다. 다른 곳에서 `stopHost`로 멈춰도 다시 띄운다. U3의 끄는 길은 런처를 먼저 놓는다(`stopBackgroundHost`).
- 그 Host를 띄운 `background` 앱이 아직 열려 있으면, 사용자가 멈춘 뒤 그 앱이 다시 띄운다. 그러면 이 앱은 다시 같은 실패를 보인다. 두 앱이 함께 열려 있을 때의 정리는 U3의 끄는 길과 U4의 교체가 정한다.
- 확인한 뒤 그 Host를 멈추고 다시 띄우는 동안 상태는 `시작 중`이라 상태 패널에 따로 진행 표시가 없다.
- 사용자가 `kill`로 Host나 primary에 SIGTERM을 보내도 종료 코드가 0이라 `appChild` 앱은 "멈췄어요"를 보이고 다시 시도를 기다린다.
- 이 앱의 토큰을 가진 Host가 살아 있는데 `hostStatus`에 답하지 않으면 멈추지 않고(빌드를 모른다) 결국 재시작 한도 뒤 실패로 끝난다.
- Host 진입점 판별 규칙이 Swift와 agentd에 따로 있다. U3·U4에서 Host 진입점 경로가 바뀌면 두 곳을 함께 고친다.

## LaunchAgent와 끄는 길 (U3)

릴리즈 빌드에서 "Picky를 종료해도 계속 실행"(`backgroundHost.enabled`, U5부터 기본 켜짐, 결정 D6)이 켜져 있으면 Host는 launchd가 띄운다. 앱은 `SMAppService.agent(plistName:)`로 등록만 하고, Host가 없을 때 깨운다.

### 번들에 들어가는 것

| 위치 | 무엇 | 누가 넣나 |
|---|---|---|
| `Contents/Library/LaunchAgents/com.jonghakseo.picky.host.plist` | LaunchAgent plist. 원본은 `Picky/BackgroundHost/com.jonghakseo.picky.host.plist` | Xcode의 Copy Files 단계 "Embed LaunchAgents"(동기화 그룹의 build phase 예외로 Resources에는 들어가지 않는다). 모든 빌드에 있다 |
| `Contents/Helpers/picky-host` | `BundleProgram`. `PICKY_NODE_PATH`나 번들의 Node(`Resources/agentd-runtime/bin/node`)로 `Resources/agentd/dist/host/index.js`를 `execv`한다. 원본은 `Picky/BackgroundHost/PickyHostLauncher/main.swift` | `scripts/package-signed-app.sh`가 앱의 배포 대상(`MACOSX_DEPLOYMENT_TARGET`)으로 `swiftc -target` 빌드하고, 앱 권한 없이 hardened runtime으로 따로 서명한다(cua-driver와 같은 방식). Xcode 빌드에는 없다 |

plist의 키와 이유:

| 키 | 값 | 이유 |
|---|---|---|
| `Label` | `com.jonghakseo.picky.host` | 번들 ID 네임스페이스. 바꾸면 설치된 등록과 어긋난다 |
| `BundleProgram` | `Contents/Helpers/picky-host` | 번들 안 상대 경로. U4부터 이 진입점이 `Runtime/current`의 복사본(이 번들의 빌드일 때)을 실행하고, 아니면 번들에서 실행한다 |
| `RunAtLoad` | `true` | 등록하는 순간 Host가 뜬다 |
| `KeepAlive` | `{SuccessfulExit: false}` | 종료 코드 0(`stopHost`, 두 번째 Host, 고칠 수 없는 설치 문제)은 다시 띄우지 않고, 그 밖(오류, `retireHost`의 75)은 다시 띄운다 |
| `AbandonProcessGroup` | `true` | Host가 끝나도 launchd가 데몬들을 함께 죽이지 않는다(계약 4절) |
| `ProcessType` | `Interactive` | `Background`는 CPU·IO가 조여져 Pickle 작업이 느려진다 |
| `EnvironmentVariables.PICKY_HOST_LIFETIME` | `background` | 진입점도 같은 값을 넣는다 |
| `StandardOutPath`, `StandardErrorPath` | `/dev/null` | Host가 로그를 직접 쓴다(계약 6절) |

진입점은 셸 스크립트가 아니라 작은 Mach-O다. `Contents/Helpers`의 스크립트는 서명이 확장 속성에 들어가 zip·공증에서 깨지기 쉽고, launchd가 실행 권한과 서명을 그대로 볼 수 있어야 하기 때문이다. `execv`라서 launchd가 보는 프로세스와 종료 코드는 Node(Host) 자신이다. PATH의 Node는 찾지 않는다: 버전이 다른 Node는 Host의 버전 검사에서 종료 코드 2로 끝나 KeepAlive가 계속 되살린다. Node나 Host 진입점이 없으면 `<지원 폴더>/Logs/agentd.stderr.log`에 한 줄을 남기고 **0으로** 끝난다: 다시 띄워도 고쳐지지 않으니 launchd가 10초마다 되살리지 않게 한다. 앱은 Host가 답하지 않는 것을 보고(최대 45초) 그 실행에서는 자기 자식 Host를 쓴다.

검사: `scripts/check-host-launch-agent.sh <Picky.app> [--require-program]`가 plist의 키와 값, 그리고(`--require-program`) 진입점의 실행 권한·서명·최소 macOS(앱의 `LSMinimumSystemVersion` 이하)·`PICKY_HOST_LAUNCHER_DRY_RUN=1`로 본 실행 대상을 확인한다. 패키징 스크립트가 서명 뒤에 이 검사를 돌린다. `PickyBackgroundHostControllerTests.theAppBundleCarriesTheLaunchAgentPlist`는 Xcode 빌드 산출물의 plist를 읽는다.

설정 파일에는 사용자가 스위치를 직접 바꿨을 때만 `"backgroundHost": { "enabled": Bool, "userChose": true }`를 쓴다(`PickyBackgroundHostSettings`). 고른 적이 없으면 값이 없고(`{}`) 기본값(U5부터 켜짐)을 따른다. `userChose` 없는 `enabled: false`는 고른 적 없음으로 읽는다. 이 단위부터 스위치는 `userChose`를 함께 쓰므로, 스위치를 끈 사용자는 기본값이 켜진 U5에서도 꺼진 채로 남는다.

### 누가 무엇을 정하나

모두 `Picky/BackgroundHost/`에 있다.

- `PickyBackgroundHostAvailability`: 등록해도 되는 Picky인가. 번들 ID가 `com.jonghakseo.picky`이고, `PICKY_AGENTD_ROOT`가 없고, 번들에 `picky-host`가 있을 때만 `available`. 개발 빌드(`com.jonghakseo.picky.dev`, `com.jonghakseo.n`, Xcode 빌드, 외부 agentd)는 등록하지 않고 macOS에 상태를 묻지도 않는다. 설정 화면의 스위치도 숨는다. 스위치는 앱이 시작할 때 런처의 모드를 정한 뒤(`resolveLaunchMode()`, `isWiredToLauncher`)에만 보인다.
- `PickyHostLifetimeMode.resolve`(U2의 모드 판단에 합쳤다): 이번 실행의 Host 수명. 단위 테스트 호스트(VM UI 게이트 포함)는 언제나 `appChild`. `PICKY_BACKGROUND_HOST=1`/`0`이 설정보다 앞선다. 설정은 등록해도 되는 Picky에서만 본다: 개발 빌드는 릴리즈와 지원 폴더와 `settings.json`을 함께 쓰므로, 릴리즈에서 켠 스위치가 개발 빌드를 background로 만들지 않는다(D6). 개발 빌드가 `1`로 켜면 U2의 분리 실행을 쓴다(`PickyBackgroundHostStart.detachedProcess`). 릴리즈는 설정이 켜져 있고 등록 상태가 `enabled`나 `notRegistered`면 `background`이고 Host가 없으면 LaunchAgent를 깨운다(`launchAgent`). `requiresApproval`·`notFound`면 launchd가 돌려 주지 않으니 그 실행은 `appChild`.
- `PickyBackgroundHostWakeAction`: `background(.launchAgent)`에서 Host가 없을 때. `notRegistered` → 등록(RunAtLoad로 바로 뜸). `enabled` → `launchctl kickstart gui/<uid>/com.jonghakseo.picky.host`. 등록된 job이 돌지 않는 경우는 `stopHost`나 두 번째 Host의 종료 코드 0(KeepAlive가 다시 띄우지 않음), launchd가 포기한 크래시 반복이다. SMAppService에는 load된 job을 시작하는 API가 없고, 해제 후 재등록은 macOS의 "백그라운드 항목 추가됨" 알림을 다시 띄우므로 kickstart를 쓴다. kickstart는 돌고 있는 job에는 아무것도 하지 않는다. `requiresApproval`·`notFound` → 깨우지 않고 앱이 그 실행에서 자식 Host를 쓴다. kickstart의 종료 코드가 0이 아니면(macOS는 enabled라고 하지만 launchd가 job을 load하지 않은 경우 등) 실패로 돌려준다. 런처가 자식 Host로 물러나면 `hostFellBackToAppChild()`로 종료 선택지도 하나로 돌아간다.
- `PickyBackgroundHostController`: 위 판단을 macOS(`PickySMAppServiceHostAgent`)와 런처(`PickyBackgroundHostLink`, `PickyAgentDaemonLauncher`)에 적용한다. 테스트는 두 프로토콜을 가짜로 바꾼다.
- 런처와 연결(`PickyApp.daemonLauncher`): 릴리즈의 `background`면 `PickyBackgroundHostConnector`의 "Host 없음 → 분리 실행" 자리에서 `wakeHost()`를 부른다(`useLaunchAgent`). 그다음은 분리 실행과 같이 연결 파일과 `hostStatus`를 기다린다. 깨우기가 `.unavailable`이나 `.failed`로 끝나거나 45초 안에 Host가 답하지 않으면 `launchAgentUnavailable`이고, 런처는 그 실행의 남은 동안 앱 자식 Host로 물러난다(`continueAsAppChild`: 수명을 `appChild`로 바꾸고, 이미 모든 클라이언트가 쥔 `host-token` 값을 그대로 넘긴다). 그러면 종료 선택지도 하나로 돌아간다.

### 끄고 켜는 길

| 행동 | 결과 |
|---|---|
| 설정 > 일반 "Picky를 종료해도 계속 실행" 켜기 | 바로 등록한다(macOS 알림·승인이 스위치 옆에서 나온다). 이번 실행의 Host는 앱 자식 그대로라 일하던 것이 끊기지 않고, 다음 시작부터 launchd Host를 쓴다. 그때까지 종료 버튼이 **재시작**이 되고(`PickyRestartRequirement`의 `backgroundHostTurnedOn`), 행은 "다음에 Picky를 시작할 때부터 적용돼요"를 보인다. 재시작이 필요한지는 설정값이 아니라 이번 실행의 실제 상태로 정한다(`PickyBackgroundHostRestartPolicy`): 스위치가 켜져 있고, macOS가 agent를 돌려 줄 수 있고(승인 대기는 재시작해도 그대로라 뺀다), 이번 실행의 Host가 앱 자식일 때다. 그래서 껐다 다시 켰을 때와 앱 자식으로 물러난 실행에서도 **재시작**이 나온다. 등록 시 RunAtLoad로 뜬 Host는 이미 Host가 있으니 종료 코드 0으로 끝난다(계약 3절) |
| 끄기 | 이번 실행의 Host가 백그라운드면 확인 뒤 **런처를 먼저 놓고**(U2 런처는 1초마다 Host를 보다 사라지면 다시 띄운다), 등록을 해제한 다음 `stopHost { runId }`를 보내 끝나기를 기다린다(`PickyRunningHostStopper`: 5초 뒤 SIGTERM, 다시 2초 뒤 SIGKILL). 해제를 느린 멈춤보다 먼저 하므로, 그사이 Picky가 끝나도 launchd가 사용자가 끈 Host를 다음 로그인에 띄우지 않는다. 그다음 런처는 그 실행의 남은 동안 앱 자식 Host를 띄운다(`continueAsAppChild`). Host가 멈추지 않으면 행에 "백그라운드 작업을 멈추지 못했어요"를 따로 보인다(등록 오류 문구와 섞지 않는다) |
| 백그라운드 작업 다시 시작 | 확인 뒤 같은 순서로 멈추고 런처를 다시 시작한다. Host가 없으니 런처가 LaunchAgent를 깨운다(대개 kickstart). Pi 폴더처럼 Host·primary가 시작할 때만 읽는 설정을 반영한다(계약 5절) |
| 메뉴 막대·Hub 사이드바의 종료 | 이번 실행의 Host가 백그라운드면 둘로 나뉜다. "Picky 종료"는 Host를 남기고, "백그라운드 작업까지 종료"는 런처를 놓고 `stopHost` 뒤 종료한다. Host가 멈추지 않으면 Picky를 닫지 않고 그렇다고 알린다. 끄기·다시 시작·이 종료가 Host를 멈추는 동안(수 초)은 메뉴 막대와 사이드바의 종료 항목이 꺼진다. 다시 시작 도중의 종료가 launchd가 막 다시 띄운 Host를 남기지 않게 하려는 것이다. 재시작이 필요하면 그 사이에 **재시작**이 더해지고, 재시작은 Host를 먼저 내린 뒤 다시 연다(설정 화면 위쪽의 재시작 안내도 같은 길). "Picky 종료"는 재시작이 필요할 때도 남는다(계약 5절: 백그라운드 Host를 자동으로 내리지 않는다) |
| 앱 시작 때 설정이 꺼져 있는데 등록이 남아 있음 | 해제한다(`applyLaunchPolicy`). 사용자가 끈 Host를 launchd가 띄우지 않게. `PICKY_BACKGROUND_HOST`가 있으면 그 실행만 정하고 등록은 건드리지 않는다 |
| 시스템 설정 > 로그인 항목에서 Picky를 끔 | 상태가 `requiresApproval`이 되고, 다음 실행은 앱 자식 Host. 행이 이유와 **로그인 항목 열기**를 보인다 |

**launchd가 띄우는 중이거나 다시 띄울 Host.** 멈출 때(`PickyBackgroundHostConnector.stopRunningHost`) 연결 파일에 Host가 없어도, LaunchAgent를 쓰는 실행이면 두 경우를 더 본다. 막 깨워 아직 연결 파일을 쓰지 않은 Host는 `Host/host.pid`로 찾아 SIGTERM을 보낸다(Host가 `stopHost`와 같이 처리하고 0으로 끝나 launchd가 다시 띄우지 않는다). Host가 아예 없으면(크래시 직후) launchd가 KeepAlive로 다시 띄울 수 있으므로 throttle(10초)을 넘는 11초 동안 나타나는 Host를 기다렸다가 멈춘다. 업데이트 직전의 정지도 `host.pid`만 있는 Host를 멈춘다.

Sparkle 업데이트 직전: 복사본에서 도는 Host는 그대로 두고, 새 앱이 켜지면 마무리 교체를 한다(U4). 번들에서 도는 Host만 U2의 `stopHostAndWaitForExit`(SIGTERM, 종료 코드 0)로 멈춘다.

### 포트를 Host가 아닌 프로그램이 쥐었을 때

background Host는 종료 코드 0으로 끝나고(U1), launchd는 다시 띄우지 않는다. 그대로 둔다: 다른 프로그램이 포트를 놓을 때까지 10초마다 되살려도 같은 결과이고, 그동안 로그만 쌓인다. 앱 쪽에서는 이렇게 보인다. 깨운 뒤 10초(`launchAgentHolderGrace`)가 지나도 `Host/host.pid`에 살아 있는 Host가 없고 포트가 막혀 있으면 포트 충돌(`portInUse`)로 분류하고, 재시작 백오프 끝에 지금의 포트 충돌 안내(포트를 쥔 앱 이름과 **다시 시도**)가 나온다. 다시 시도는 다시 깨운다. 앱이 꺼져 있는 동안에는 아무도 다시 띄우지 않으므로, 그동안 Pickle과 예약 작업의 Picky 쪽 실행은 멈춰 있다. 다음에 앱을 열면 다시 깨운다.

### Host 진입점 판별

launchd가 `picky-host`를 실행하면 `execv`로 같은 PID가 `node …/Resources/agentd/dist/host/index.js`가 된다. U2의 Swift `isHostEntry`(인자에 `/host/index.js`)와 agentd의 `isHostProcess`(`ps` 명령줄)가 그대로 Host로 알아본다. 가짜 번들에서 런처를 실행해 `ps -o command=`가 `…/bin/node …/agentd/dist/host/index.js`로 바뀌고 agentd의 `HOST_ENTRY`에 맞는 것을 확인했다(번들 경로의 Host 진입점은 `PickyHostProcessIdentityTests`가 이미 다룬다). 두 규칙은 고치지 않았다.

### U3에서 확인하지 못한 것

- 이 Mac에서는 실제 등록을 하지 않았다(계약 9절). 런처와의 연결은 가짜 launchd·가짜 Host로만 확인했다. macOS 26+의 백그라운드 항목 알림·승인 흐름, `launchctl kickstart`가 SMAppService로 등록된 job에 듣는지, launchd가 띄운 Host와 그 데몬이 받는 파일 접근 권한(TCC의 책임 프로세스가 앱인지 Node인지, 문서·데스크톱 폴더 접근)은 VM(`scripts/vm-ui-gate/`)에서 확인해야 한다.
- 시스템 설정 > 로그인 항목에 보이는 이름과 아이콘.
- 실행 중인 job에 `unregister()`를 했을 때 launchd가 Host에 SIGTERM을 보내는지. 끄기는 `stopHost`를 먼저 하므로 영향이 없지만, 시작 때 설정이 꺼져 있는데 등록이 남은 경우(`applyLaunchPolicy`)에는 돌던 Host가 확인 없이 끝날 수 있다.
- `stopHost`가 5초 안에 끝나지 않아 SIGKILL로 넘어가면 launchd는 비정상 종료로 보고 Host를 다시 띄운다. "백그라운드 작업까지 종료"와 끄기에서 그런 Host는 앱이 닫힌 뒤에도 남을 수 있다(끄기는 이어서 등록을 해제하므로 해제가 그 Host를 끝내는지에 달렸다).

## 버전 교체 (U4)

구현됨. 실행본 복사, LaunchAgent 런처의 실행본 선택, `retireHost idle`의 마무리 교체, 교체 대기 화면, 업데이트 직전 처리, 이어받지 않은 데몬 정리, 요청으로 멈춘 Host를 다시 띄우지 않는 규칙은 [host-version-handover.md](host-version-handover.md)에 있다.

## 앱이 없는 동안, 잠자기 방지, 기본값 (U5)

구현됨(2026-12).

### 완료 알림은 수신함으로

앱 모드에서는 보여 줄 데스크톱 클라이언트가 없는 완료 배너를 Host가 2분 동안 들고 있다가 버린다(`host/completion-router.ts`의 held notice). 앱이 다시 뜨는 몇 초를 넘기려는 장치다. 백그라운드 Host는 앱 없이 몇 시간을 돌 수 있으니 그 배너를 수신함 항목으로 남긴다(`keepWithoutDesktop`, `host/completion-inbox.ts`).

| 항목 | 값 |
|---|---|
| 언제 | 백그라운드 모드에서, macOS 알림 채널이 켜진 완료가 데스크톱 클라이언트를 하나도 만나지 못했을 때. 메인 에이전트 채널은 그대로 primary로 간다. 폰(core 클라이언트)이 붙어 있어도 데스크톱이 없으면 남긴다 |
| 언어 | 앱의 `settings.json` `appLanguage`가 `ko`나 `en`이면 그것, 아니면 시스템 선호 언어 중 앱이 가진 첫 언어(macOS `AppleLanguages`, `platform/system-language.ts`), 없으면 영어(`host/app-language.ts`). 쓸 때마다 읽으므로 앱에서 바꾸면 다음 항목부터 따른다. 이미 들어간 항목은 그 언어로 남는다 |
| 제목·본문 | `<Pickle 제목> 끝났어요` / "Picky 앱이 꺼져 있는 동안 끝났어요." (영어 `<title> finished` / "Finished while the Picky app was closed."), 다음 줄에 완료 요약 |
| 출처 | 그 Pickle(`kind: pickle`, `sessionId`). 수신함의 "피클 열기"가 그 Pickle로 간다 |
| 키 | `pickle-completion:<완료 id>`. `InboxService.postOnce`는 같은 출처에 같은 키의 항목이 어떤 상태로든 있으면 넣지 않는다. 같은 완료가 다시 보고되어도(Host 재시작 뒤 포함) 항목은 하나다. Picky가 넣는 항목이라 그 Pickle의 시간당 게시 한도에 세지 않는다 |
| 다시 붙을 때 | 수신함이 클라이언트 없이 도착한 항목을 처음 붙는 클라이언트에 알린다(`pendingArrivals`, 최대 20개, Host 메모리). 앱은 잇달아 오는 도착을 알림 하나로 접는다. 수신함에 남긴 완료는 배너로는 다시 보내지 않는다 |
| 읽으면 | 어느 클라이언트든(Mac, 폰) 그 Pickle에 `markSessionRead`를 보내면 Host가 그 Pickle의 아직 처리하지 않은 `pickle-completion:` 항목을 처리함으로 바꾼다(`SessionEndpoint.onSessionRead`). 메뉴 막대 숫자에서도 빠진다. 앱과 폰은 읽음 점이 있을 때만 이 명령을 보내므로, 그 Pickle의 "안 읽음으로 표시"(`muteCompletionUnread`)가 꺼져 있으면 열어도 항목이 남고 사용자가 수신함에서 처리한다. 카드를 열 때마다 Host에 신호를 보내는 길은 후속 후보로 남긴다 |
| 실패하면 | 수신함이 없거나(`picky.db`를 못 엶) 넣기를 거절하면 예전처럼 held notice로 든다 |

이것으로 버전 교체를 기다리는 동안 끝난 Pickle의 배너가 옛 Host와 함께 사라지던 한계([host-version-handover.md](host-version-handover.md))도 풀린다. 마무리 중인 옛 Host도 백그라운드 Host라 그 완료를 수신함에 남긴다.

한계: 앱이 다시 뜨는 몇 초 사이에 끝난 Pickle도 배너 대신 수신함 항목이 된다. 앱이 꺼진 동안 Host가 다시 뜨면 `pendingArrivals`가 사라져 그 사이의 도착은 알림 없이 수신함에만 있다.

### 앱이 맡던 기능

`host/host-without-app-e2e.test.ts`가 실제 백그라운드 Host(mock runtime)로 앱 없이 각 기능을 불러 10초 안에 답이 오는지 본다.

| 기능 | 앱이 없을 때 | 근거 |
|---|---|---|
| `appControl` (`picky open`) | 바로 실패: "Picky app is not connected, so there is no window to open". `stop`, `main-new`는 데몬이 처리 | e2e, `cli-app-control-e2e.test.ts` |
| `pushToTalkControl` (`picky ptt`) | 바로 실패: "Picky app push-to-talk control unavailable" | e2e |
| `settingsControl` (앱 설정 키) | 바로 실패: `APP_SETTINGS_CONTROL_UNAVAILABLE`. 코어 설정 키는 primary가 답한다 | e2e |
| `feedback` (`picky feedback`) | 바로 실패 | e2e |
| `debugControl` (`picky-debug`) | 바로 실패 | e2e |
| `deviceControl` (`picky device`) | `refused`, 단계마다 `next: app_unavailable` | e2e |
| `externalEntry` (`picky submit`, `picky pickle-create`) | **바꿈.** 전에는 "Picky app external entry unavailable"로 실패했다. 이제 화면 맥락 없이 CLI의 중립 맥락으로 진행하고, ack에 `contextOmitted: true`를 달아 CLI가 stderr에 "Picky app is not open, so this was sent without screen context."를 쓴다. 실패로 두면 앱이 꺼진 동안 Pickle 안의 `picky pickle-create`가 모두 막힌다. 앱이 다시 뜨는 순간에도 같다 | `application/external-entry.ts`의 `externalEntryContext`, e2e, `server.test.ts`, `cli.test.ts` |
| `meetingWorker` (녹음 시작) | 바로 실패: `meetingNoWorker`. 녹음이 끝난 회의의 받아쓰기는 `waitingApp`으로 기다린다 | e2e, `meeting-service.ts` |
| `vaultValues` (Keychain 값) | 바로 실패: `vaultAppUnavailable`(값은 앱의 Keychain에 있다) | `vault-service.test.ts` |
| Vault "매번 묻기" 승인 (D5) | 기다린다. 승인 질문은 그 세션의 대기 질문이라 앱이나 폰이 붙으면 승인 카드가 보이고, 항목의 "N분 뒤 거절" 설정이 그대로 적용된다. 승인 뒤 값이 필요하면 위 줄을 따른다. "알리고 진행"은 카운트다운을 보여 줄 데스크톱이 없으면 `vaultNeedsUser`로 거절한다 | `askVaultScope`, `applicationNeedsUser`. 실제 Host로는 확인하지 않았다 |
| OSC 52 클립보드 | **바꿈.** 아래 절 | `application/terminal-clipboard.ts` |

#### OSC 52 클립보드

Pi 확장의 `copy_to_clipboard`는 터미널 프로그램처럼 stdout에 OSC 52를 쓴다. 앱 모드에서는 앱이 데몬 stdout을 읽으며 그것을 클립보드에 넣는다(`Picky/PickyTerminalOutputInterceptor.swift`). 백그라운드 Host는 데몬의 stdout으로 로그 파일을 바로 준다. 아무도 읽지 않으니 복사가 사라지고 이스케이프 문자가 로그에 남는다.

그래서 백그라운드 Host의 데몬(`PICKY_AGENTD_HOST_PID`가 있는 데몬)은 자기 stdout을 앱과 같은 규칙으로 거른다. OSC 52는 `pbcopy`(`platform/clipboard.ts`)로 클립보드에 넣고, 다른 OSC는 로그에 짧은 표시만 남긴다. 앱으로 보내는 길은 두지 않았다. `pbcopy`는 앱이 쓰던 것과 같은 일반 대지에 쓰므로 앱이 붙어 있든 없든 결과가 같다. Host가 데몬 출력을 파이프로 받아 거르는 방식은 데몬이 Host보다 오래 살 수 있어 버렸다. 앱 모드에서는 이 필터를 켜지 않는다. Pi 자신의 `/copy`는 macOS에서 네이티브 클립보드나 `pbcopy`로 바로 쓴다.

### 잠자기 방지

백그라운드 Host만 `KeepAwake`(`host/keep-awake.ts`)를 켠다. 30초마다 `hostStatus.work`와 같은 값(실행 중이거나 시작 중인 Pickle, 메인 턴, Task와 예약 작업·회의 Task의 실행 `otherTaskRuns`, 받아 둔 작업 명령)을 읽고, 하나라도 있으면 `/usr/bin/caffeinate -i -w <Host pid>`를 쥐고, 없으면 놓는다(`platform/sleep-prevention.ts`). `-w`라서 Host가 끝나면 함께 풀리고, `-i`라서 화면은 잠들 수 있다. 덮개를 닫으면 여전히 잔다. 일을 읽지 못한 회차는 직전 판단을 유지하고, 한 회차의 실패가 다음 회차를 막지 않는다. caffeinate가 스스로 끝나면 다음 회차에 다시 띄운다. macOS 외에는 어댑터가 없다.

원격 접속도 센다(U6): Host가 게이트웨이를 띄워 둔 동안 사용자가 원격 접속의 "잠자기 방지"를 켜 두었으면 `remoteEnabled`가 참이다(아래 U6 절). `PICKY_HOST_CAFFEINATE_PATH`와 `PICKY_HOST_KEEP_AWAKE_INTERVAL_MS`는 e2e용이다.

### 메모리 (재기만 함)

2026-12-11 이 Mac, 앱 없이 쉬는 임시 백그라운드 Host(tsx 실행, 임시 지원 폴더). load 3~6, 메모리 여유 64%. 같은 Mac에서 Xcode 빌드가 함께 돌았다. `footprint`는 압축된 페이지를 포함한 물리 사용량이다.

| 무엇 | 15초 | 45초 | 60초 |
|---|---|---|---|
| mock runtime: Host RSS / footprint | 63MB / 71MB | 59MB / 71MB | 80MB / 50MB |
| mock runtime: primary RSS / footprint | 129MB / 245MB | 67MB / 246MB | 138MB / 151MB |
| 실제 Pi runtime(빈 Pi 폴더, 인증·확장 없음): Host RSS / footprint | 109MB / 68MB | 110MB / 68MB | 113MB / 72MB |
| 실제 Pi runtime: primary RSS / footprint | 267MB / 239MB | 268MB / 239MB | 195MB / 147MB |

Host는 70MB 안팎, 확장·MCP가 없는 primary는 150~250MB다. 2026-11-04에 잰 사용자 실제 환경(primary 1,381MB, 3시간 가동)과의 차이는 사용자의 확장·MCP·대화 기록과 가동 시간에서 온다.

제안(구현하지 않음): 쉬는 child는 이미 10분 뒤 내려간다. 남는 비용은 primary의 메인 런타임이다. 앱이 붙어 있지 않고 메인 턴·Task·예약 실행이 없는 상태가 30분 넘게 이어지면 primary가 메인 런타임을 내려놓고 다음 메인 요청에 다시 만드는 방식이 가장 크게 준다. 다시 만드는 시간(확장·MCP 재연결)을 먼저 잰다. 사용자 환경에서 1시간 가동 뒤 `footprint`로 다시 잰 값을 기준으로 삼는다.

### 기본값 (D6)

`PickyBackgroundHostSettings.buildDefault`가 켜짐이다. 설정 파일은 사용자가 고른 값만 담으므로(위 U3 절), 고른 적이 없는 사용자는 기존 사용자도 켜짐을 따르고, 스위치를 끈 사용자(`userChose: true`)는 꺼진 채로 남는다.

| 조건 | 결과 |
|---|---|
| 설치된 릴리즈 빌드(`PickyBackgroundHostAvailability.available`: 번들 ID `com.jonghakseo.picky`, `PICKY_AGENTD_ROOT` 없음, `Contents/Helpers/picky-host` 있음), 고른 적 없음 | background |
| 같은 빌드, 사용자가 끔 | appChild |
| 개발 빌드(`com.jonghakseo.picky.dev`, Xcode 빌드, 외부 agentd) | appChild. 설정 값을 보지 않는다 |
| 단위 테스트 호스트, VM UI 게이트(`scripts/vm-ui-gate/`, `isolated-ui-tests.yml`) | appChild(`isRunningUnitTests`). 둘 다 Debug 빌드의 테스트 호스트라 앱 종료로 Host가 끝난다는 가정이 그대로 맞다 |

업데이트 뒤 처음 켤 때: 고른 적 없는 기존 사용자는 그 실행에서 바로 background가 되고, Host가 없으니 LaunchAgent를 등록한다(`notRegistered` → 등록, RunAtLoad). 그때 macOS가 "백그라운드 항목 추가됨" 알림을 띄운다. 이전 앱의 Host는 U4의 교체 절차로 넘어간다. 끄는 길은 U3 절 그대로다(설정 스위치, "백그라운드 작업까지 종료", 시스템 설정의 로그인 항목).

### U5에서 확인하지 못한 것

- launchd가 띄운 Host에서 `caffeinate`, `pbcopy`가 실제로 동작하는지, 업데이트 뒤 처음 켤 때의 등록 알림과 그 뒤 흐름은 실기(VM)에서 보지 않았다.
- Vault 승인 대기(D5)는 코드와 단위 테스트로만 확인했다.

## 검증

`agentd/src/host/host-background-e2e.test.ts`가 임시 지원 폴더와 임의 포트로 실제 Host(mock runtime)를 띄워 확인한다: 앱 클라이언트가 끊기고 부모로 준 PID가 사라져도 Host·primary·child가 남는다. Host만 SIGKILL하고 다시 띄우면 같은 빌드의 primary·child를 이어받고 일하던 Pickle이 그대로 일한다. 빌드가 다른 엔트리는 이어받지 않고 프로세스도 건드리지 않는다. 두 번째 Host는 0으로 끝나고 데몬과 파일을 건드리지 않는다. Host가 없어진 뒤 쉬는 child와 primary는 고아 시간 뒤 끝나고 일하는 child는 일이 끝난 뒤 끝난다. `stopHost`는 0, `retireHost now`는 75로 끝난다. `app` 모드의 기존 e2e는 그대로 통과한다.

## 확인하지 못한 것

- launchd가 띄운 Host(U3)는 이 단위에서 돌려 보지 않았다. 앱의 붙기는 U2의 통합 테스트가 실제 Host로 확인한다.
- **U2 전 릴리즈.** U1만 나간 빌드의 앱은 73을 모르므로, 다른 Host가 폴더를 계속 쥐고 있는 경우 재시작 다섯 번 뒤 일반 크래시로 보였다. U2부터는 "다른 Picky가 실행 중" 실패로 분류한다.
- **pid 파일과 PID 재사용.** 남은 `host.pid`의 PID를 다른 지원 폴더의 Host가 재사용하면 그 Host가 폴더를 쥔 것으로 본다(명령줄만 확인한다). 드물지만 파일을 지우기 전까지 풀리지 않는다.
- 같은 빌드라도 background Host가 죽은 뒤 app 모드 Host가 뜨면 background 데몬을 이어받지 않으므로(`other-app`), 고아 규칙으로 끝날 때까지 아래와 같은 겹침이 생길 수 있다.
- **이어받지 않은 데몬과 겹치기(U4에서 처리).** 새 Host는 이어받지 않은 데몬 중 아직 데몬으로 도는 것(다른 빌드, 다른 앱 실행, `unverified`, `instance-mismatch`)을 찾으면, 명령과 primary 시작을 붙잡은 채 스스로 끝나기를 10초(`PICKY_HOST_LINGERING_WAIT_MS`) 기다리고 그래도 살아 있으면 시작하다 만 데몬처럼 SIGTERM, 유예 뒤 SIGKILL로 내린다(`host/lingering-daemons.ts`). 그래서 primary 둘이나 같은 세션의 child 둘이 겹치지 않는다. 끊긴 Pickle은 재시작 복구로 이어 간다. 정상 교체(`retireHost`)는 데몬을 모두 내리고 끝나므로 이 겹침은 Host가 죽은 뒤에만 생긴다. 남은 한계: 이 기다림은 레지스트리에 남기지 않으므로, 기다리는 중에 새 Host마저 죽으면 다음 Host는 그 데몬을 모른다.

## 원격 게이트웨이 (U6)

원격 접속(웹, Telegram)을 켠 사용자는 Picky 앱을 닫아도 폰과 Telegram에서 Pickle을 보고, 답하고, 후속 지시를 보내고, 새로 만들고, Picky와 대화할 수 있다. 제품 결정은 `docs/remote-pwa-plan.md` 결정 13, 구현 세부는 `docs/remote-pwa-implementation.md` 3.1절이 정본이다.

### 누가 띄우나

- background 수명의 Host만 게이트웨이와 Cloudflare 임시 주소 터널(`cloudflared`)을 띄운다(`agentd/src/host/remote-access/`, `parseHostLifetime`). `app` 수명의 Host는 띄우지 않고, 지금처럼 앱이 띄운다.
- 앱은 그 실행의 Host 수명을 따른다(`launcher.hostLifetime == .background`, `PickyRemoteGatewaySwitch`, `PickyQuickTunnelSwitch`). 시작할 때마다 다시 보고, Host 엔드포인트가 바뀌면(앱이 자기 자식 Host로 떨어졌거나 그 반대) 게이트웨이와 터널을 맞는 쪽으로 옮긴다. app-child 앱 옆에는 background Host가 돌 수 없으므로(U2의 가드) 앱과 Host가 같은 포트를 두고 다투지 않는다.
- Host 쪽 입력은 앱의 `Settings/settings.json`의 `remoteAccess` 하나다(2초마다 크기와 수정 시각을 보고 읽기만 한다). 웹(`enabled`)이나 Telegram(`telegram.enabled`) 중 하나가 켜져 있으면 게이트웨이를 띄우고, 웹 스위치는 `PICKY_GATEWAY_WEB`으로 넘긴다. 파일이 있는데 읽지 못하면 마지막 설정을 유지한다.
- 미러 쪽 앱이 20초 동안 Host의 상태 파일을 못 보면 게이트웨이와 임시 주소 줄 모두 "시작 중" 대신 "백그라운드 작업이 원격 접속을 열지 않았어요. 설정 > 일반의 백그라운드 작업 다시 시작을 눌러 보세요"를 보인다. U6 앱이 U6 전 background Host를 만난 경우(그 Host가 일을 마치고 교체될 때까지)가 그렇다. 그동안은 원격 접속이 없다. 앱이 대신 게이트웨이를 띄우면 교체 뒤 새 Host와 포트를 두고 다투므로 띄우지 않는다. 이 공백은 사용자가 감수하기로 정했다(2026-12-11).
- 앱을 U6 전 버전으로 되돌렸는데 U6 Host가 남아 있으면, 옛 앱의 게이트웨이는 포트가 쓰이고 있어 멈춘다(옛 앱은 다시 시도하지 않는다). 그 Host가 게이트웨이를 맡고 있으므로 폰은 계속 쓸 수 있고, 옛 앱의 hub만 붙지 못한다. 옛 앱이 교체 절차로 그 Host를 내리면 "다시 시도"로 돌아온다.

### 버전을 넘어 고정된 파일

앱과 Host가 주고받는 파일은 `contracts/host-remote-access/`에 fixture로 고정했다. 새 앱과 옛 Host가 함께 읽을 수 있어야 하므로(U4의 교체) 필드를 더할 수만 있고 이름·뜻·타입을 바꾸지 않는다. 양쪽 테스트가 같은 fixture를 읽는다(`agentd/src/host/remote-access/contracts.test.ts`, `PickyTests/PickyHostRemoteAccessContractTests.swift`).

| 파일 | 쓰는 쪽 | 읽는 쪽 |
|---|---|---|
| `Settings/settings.json`의 `remoteAccess` | 앱 | Host(읽기만) |
| `Remote/host-remote-access.json` | Host(바뀔 때마다, 끝날 때 지움) | 앱, 게이트웨이(공개 주소) |
| `Remote/hub-token`(0600) | Host가 한 번 만들고 계속 씀 | 앱의 hub |
| `Remote/restart-request` | 앱의 "다시 시도" | Host(크기·수정 시각만 본다) |
| `Remote/quick-tunnel-restart-request` | 앱의 "새 주소 받기" | Host(실행 중인 임시 터널도 다시 시작한다. 구버전은 무시한다) |

Host 생명주기 명령(위 "생명주기 명령")을 더하지 않고 파일로 주고받는다. 고정 명령 집합을 건드리지 않고, Hub·CLI·Host 재시작 어느 쪽의 설정 변경도 같은 길로 닿게 하려는 것이다.

### 앱이 닫혀 있을 때

| 기능 | 동작 |
|---|---|
| Pickle 보기, 답하기, 후속 지시, 새로 만들기, 보관 | Host 링크로 그대로 된다(폰, Telegram의 질문 버튼) |
| Picky와의 대화(`main.send`, `main.answer`, `main.abort`, `main.new`) | 게이트웨이가 앱의 hub가 보내던 데몬 명령(`routeTask`, `answerMainExtensionUi`, `abortMainAgent`, `resetMainAgent`)을 Host로 primary에 바로 보낸다(`gateway/main-requests.ts`). 맥락은 앱이 만들던 것과 같은 화면 없는 맥락(`source: "text"`, `warnings: ["remote=true"]`)이다. U5가 `picky submit`을 앱 없이 맥락 없이 진행하게 한 것과 같은 결정이다. 화면 캡처, 음성, 커서는 앱이 없으니 자연히 일어나지 않는다 |
| 받아쓰기(폰 마이크, Telegram 음성 메모) | 앱 전용. 폰은 `appClosed`로 "Mac에서 Picky를 열면 받아쓸 수 있어요"를, Telegram은 "음성 메모는 Mac에서 Picky가 열려 있어야 받아쓸 수 있어요"를 보인다 |
| 수신함·알람 알림(Telegram) | Host 링크로 온다 |
| 페어링, 기기 해제, Telegram 주인 연결 | 앱 전용(Mac 화면에서 시작한다) |
| 웹 푸시 | 공개 주소가 있으면 계속 간다. 앱이 붙어 있으면 앱의 주소, 아니면 Host의 주소(임시 주소, 내 도메인), 아니면 앱이 마지막으로 보낸 주소(Tailscale) |
| Mac을 쓰는 중인지(`mac.presence`) | 앱이 없으면 "쓰지 않음"으로 보고 푸시를 보낸다(기존 규칙) |
| 도크 순서·그룹·최근 폴더·예약 표시 | 앱이 떨어지면 게이트웨이가 앱의 `hub.overlay`를 버리고, 방은 만든 순서와 데몬의 보관 표시로 보인다 |

폰의 설정 화면은 "Picky 앱: 닫혀 있음"과 한 줄 설명을 보인다. `RemoteMacState.app`이 그 값이다.

### 잠자기 방지와 끄는 길

- 잠자기 방지는 U5의 `KeepAwake` 하나다. 게이트웨이가 떠 있고(시작 중 포함) 원격 접속의 "잠자기 방지"가 켜져 있으면 `remoteEnabled`가 참이다. 사용 중인 포트를 다시 시도하는 동안은 쥐지 않는다. 앱의 `beginActivity`는 앱이 게이트웨이를 띄울 때만 쓴다.
- 앱을 닫아도 원격 접속은 계속 열려 있다. Hub의 원격 접속 화면이 이것을 한 줄로 알리고, 사용자 매뉴얼에도 적었다. 끄는 길은 둘로 충분하다고 봤다: Hub에서 원격 접속(웹과 Telegram)을 끄면 Host가 2초 안에 게이트웨이와 터널을 내리고, 메뉴 막대의 "백그라운드 작업까지 종료"(U3)는 Host와 함께 모두 내린다. 앱 없이 끄는 CLI(`picky settings-*`의 원격 키)는 더하지 않았다. 원격 접속은 기기 해제처럼 Mac 화면에서 확인하며 다루는 기능이라서다.

### 계약과 다른 점

- 사용 중인 포트도 포기하지 않고 백오프 뒤 1분마다 다시 시도한다(앱 런처는 바로 멈췄다). 앞 Host가 남긴 게이트웨이는 1초 안에 내려가고, 자기 게이트웨이를 띄우던 앱은 종료할 때 포트를 놓는데 바로 그때 폰에 Host의 게이트웨이가 필요하다. 시도하는 동안 상태는 `portInUse`로 둔다.
- `cloudflared`에는 PATH, HOME 같은 기본 변수만 넘긴다. Picky 토큰은 넘기지 않는다.

### 알려진 한계

- **Telegram 봇 토큰은 Keychain에 있다.** 앱이 hub로 게이트웨이에 넘기므로, 앱이 한 번 붙은 뒤 닫히면 Telegram은 계속 돈다. 앱이 닫힌 동안 Host가 다시 뜨거나(크래시, 로그인) Host 아래 게이트웨이가 죽었다 다시 뜨면, 앱을 열 때까지 Telegram 채널은 토큰이 없다. Keychain 항목은 옮기지 않았다(앱이 만든 항목을 Host가 읽으면 macOS가 허락을 묻는다).
- **Cloudflare 임시 주소는 Host가 다시 뜰 때마다 바뀐다.** Host가 `cloudflared`를 함께 내리고, 남은 것도 다음 Host가 정리한다. 새 주소로 폰을 다시 연결하려면 앱이 필요하다. Tailscale과 내 도메인 방식은 그대로다.
- 앱이 닫혀 있는 동안 기기 해제와 Telegram 주인 바꾸기는 할 수 없다(Mac 화면에서 한다). 2026-12-11에는 앱이 닫힌 채 Mac에서 떨어져 있으면 잃어버린 폰을 막을 길이 없는 것을 감수했지만, 2026-12-13부터는 다른 페어링된 기기나 Telegram `/lock`으로 폰·웹 원격 접속 전체를 잠글 수 있다(`docs/remote-pwa-plan.md` 결정 26). 다시 켜기와 기기 해제는 앱을 열어 Mac에서 한다.
- 앱이 닫힌 동안 Picky에게 보낸 대화 중에 앱이 다시 열리면, 그 턴의 답은 앱이 아는 원격 맥락이 아니라서 Mac에서 보통 답처럼 보일 수 있다.

### U6에서 확인하지 못한 것

- 실제 폰, Tailscale, Cloudflare 터널, Telegram 봇으로 앱을 닫은 뒤 쓰는 흐름. 가짜 폰과 실제 background Host(mock runtime)로만 확인했다(`agentd/src/gateway/gateway-under-host-e2e.test.ts`).
- launchd가 띄운 Host에서 `caffeinate`와 게이트웨이 실행.
- mock runtime에는 메인 에이전트가 없어 앱 없이 보낸 메인 대화의 답이 오는 것까지는 보지 못했다. primary가 화면 없는 맥락으로 `routeTask`를 받는 것까지 확인했다.

