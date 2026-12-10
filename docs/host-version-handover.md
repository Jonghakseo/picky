# Host 버전 교체: 실행본 복사와 마무리 교체

이 문서는 `docs/host-background-mode.md`의 U4 절이 가리키는 자세한 설명이다. background 모드(`PICKY_HOST_LIFETIME=background`)에서 앱이 업데이트되어도 실행 중인 일이 끊기지 않게 하는 두 장치를 다룬다. app 모드(앱이 Host를 자식으로 띄움)에는 해당하지 않는다. app 모드는 지금처럼 업데이트 때 Host를 내린다.

## 1. 실행본 복사

Host와 데몬은 앱 번들 대신 `<app support>/Runtime/<buildId>/`의 복사본에서 돈다. Sparkle이 번들을 바꿔도 도는 Host는 영향을 받지 않는다.

| 항목 | 내용 |
|---|---|
| 복사 대상 | 번들의 `Contents/Resources/agentd`(dist와 node_modules, 약 203 MB, 22,700개 파일)와 `Contents/Resources/agentd-runtime`(Node와 npm, 약 132 MB, 2,400개 파일). 2026-12 빌드 기준 합계 약 335 MB |
| 복사 방식 | `FileManager.copyItem`. APFS에서는 복제(clone)라 실제 디스크 사용은 거의 없고, 측정한 시간은 약 4초(agentd 3.5초, Node 0.35초). pnpm의 상대 심볼릭 링크는 링크로 남는다 |
| 빌드 ID | 번들의 `agentd/dist/build-info.json`의 `buildId`. Host가 `hostStatus`로 알리는 값과 같다. 이 파일이 없으면 복사하지 않고 번들에서 돈다 |
| 원자성 | `Runtime/.staging-<uuid>/`에 복사하고 완료 표식 `.picky-runtime-complete`를 마지막에 쓴 뒤 `Runtime/<buildId>/`로 이름을 바꾼다. 표식이 없는 폴더는 쓰지 않는다 |
| 전환 | `Runtime/.current-<uuid>` 링크를 만들고 `rename(2)`로 `Runtime/current` 위에 덮는다. 읽는 쪽은 언제나 옛 링크나 새 링크 중 하나를 본다 |
| 정리 | `current`가 가리키지 않고, 실행 파일이 그 폴더 안에 있는 프로세스가 하나도 없고, `<app support>/bin`의 래퍼(`picky`, Cron LaunchAgent가 실행하는 `picky-pi`)가 더는 가리키지 않는 복사본을 지운다. Host, primary, Pickle child, Task 워커, Cron 작업 실행, `picky` 호출이 모두 복사본의 Node로 돌기 때문에, 레지스트리(`Host/daemons.json`)나 `host.pid`만 보는 것보다 넓게 잡는다. 지우기 전에 `.trash-<uuid>`로 이름을 바꿔, 지우다 멈춰도 빌드 이름 아래에 반쯤 지운 복사본이 남지 않는다. 남은 staging 폴더도 지운다. 복사와 정리는 `PickyHostRuntimeMaintenance` 하나로 차례대로만 돈다 |
| 복사 실패 | 이 빌드를 복사하지 못하면 `current`를 지운다. 진입점이 이전 빌드의 복사본 대신 이 번들을 실행한다. 이미 그 복사본에서 도는 Host는 복사본의 실제 폴더로 돌기 때문에 영향이 없다 |
| 서명 | 복제한 Node는 서명과 권한(`com.apple.security.cs.allow-jit` 등, `Picky/NodeRuntime.entitlements`)을 그대로 가진다. 설치된 0.21 빌드의 Node를 복제해 `codesign -dv --entitlements -`와 `codesign --verify --strict`로 확인했고, 복제본에서 `node -e` 실행도 된다 |

코드: `Picky/HostHandover/PickyHostRuntimeInstaller.swift`. 릴리즈 빌드의 background 런처가 Host를 찾거나 띄우기 전에 매번 `PickyHostRuntimeMaintenance.prepare`를 기다린다(`PickyBackgroundHostConnector.prepareRuntime`). 이미 있으면 표식만 보고 건너뛴다. 개발 빌드는 복사하지 않는다. 테스트 `PickyTests/PickyHostRuntimeInstallerTests.swift`.

### 번들 진입점

LaunchAgent의 `BundleProgram`은 U3의 Mach-O 런처 `Contents/Helpers/picky-host`(`Picky/BackgroundHost/PickyHostLauncher/main.swift`) 그대로다. 런처가 실행본을 고른다(`PickyHostRuntimeChoice.swift`, 런처와 앱에 함께 컴파일되어 PickyTests가 규칙을 확인한다). `Runtime/current`가 가리키는 복사본의 완료 표식에 적힌 `buildId`가 번들의 `agentd/dist/build-info.json`과 같고, 그 Node가 실행 가능하고 `node --version`이 0으로 끝나며, `dist/host/index.js`가 있으면 복사본으로 실행한다. 아니면 번들의 Node와 agentd로 실행한다. 진입점이 하나라 판별이 한 곳에 있다(별도 셸 스크립트를 두지 않은 이유).

복사본을 쓸 때는 `current` 링크가 아니라 링크가 가리키는 실제 폴더로 실행한다. 그래서 도는 중에 `current`가 새 빌드로 바뀌어도 그 Host가 띄우는 데몬(`process.execPath`와 Host 옆의 `dist/index.js`)은 Host와 같은 복사본에서 돈다. 복사본 경로로 뜬 Host도 앱(`PickyDarwinProcessProbe.isHostEntry`)과 agentd(`isHostProcess`)가 Host로 알아본다. 두 판별은 경로 끝의 `host/index.js`만 보기 때문이다.

다른 빌드의 복사본을 `current`가 가리키면 런처는 번들을 실행한다. 앱이 이 빌드를 복사하지 못한 경우이고, 그때 이전 빌드를 다시 띄우면 곧 다시 교체 대상이 되기 때문이다. 앱도 복사에 실패하면 `current`를 지운다.

패키징 검사(`scripts/check-host-launch-agent.sh`)의 dry run은 빈 지원 폴더로 돌린다. 빌드한 Mac의 복사본이 결과를 바꾸지 않게 하려는 것이다.

## 2. 마무리 교체

빌드가 다른 새 앱은 옛 Host에 `/host`의 `retireHost`를 보낸다. 이 명령과 `hostStatus`, `stopHost`의 모양은 버전이 바뀌어도 바뀌지 않는다(`contracts/host-lifecycle/`, `agentd/src/host/lifecycle-protocol.ts`). 응답은 `hostRetiring { when }`이다.

앱은 `PickyHostRuntimeMaintenance.prepare`가 이 빌드에 대해 `.ready`를 돌려준 뒤에만 은퇴를 부탁한다. 그 전에 부탁하면 launchd가 은퇴한 Host 자리에 이전 빌드를 다시 띄운다. 세 명령은 어떤 `protocolVersion` 값이든 받는다. 새 앱이 옛 Host보다 나중 프로토콜을 쓸 수 있기 때문이다.

`retireHost`에는 `hostStatus`로 읽은 `runId`를 함께 보낸다(U1의 모양). 옛 Host가 끝나고 launchd가 같은 포트에 다음 Host를 띄운 사이에 닿은 요청은, 다음 Host가 `hostRunMismatch`로 거절한다. 앱은 다른 `runId`가 답하면 옛 Host가 끝난 것으로 보고 붙는다.

- `retireHost { when: "idle" }`: Host는 새 일을 거절하고, 남은 일이 0이 되면 모든 데몬을 내리고 종료 코드 75로 끝난다. launchd가 `current`의 새 Host를 띄운다.
- `retireHost { when: "now" }`: 바로 같은 종료를 한다. 끊긴 Pickle은 다음 Host에서 지금의 재시작 복구와 같이 막힘으로 표시되고, 후속 지시로 이어 간다.

### 남은 일

`hostStatus.work`와 같은 기준이다(`agentd/src/host/host-status.ts`). Host가 기록된 데몬을 아직 이어받는 중이면 `hostStatus.adopting`이 참이고, 앱은 그동안 교체를 판단하지 않고 다시 묻는다. 마무리 중인 Host도 이어받기가 끝나기 전의 읽기는 0으로 치지 않는다.

| 항목 | 셈 |
|---|---|
| `runningPickles` | 시작 중인 child, 저장된 상태가 `running`이나 `queued`인 Pickle, Host가 받았지만 아직 답하지 않은 생성 명령(worktree를 만드는 중, child가 뜨는 중) |
| `mainTurnRunning` | 사용자 답을 기다리지 않는 메인 에이전트의 턴 |
| `runningTasks` | 끝나지 않은 메인 Task(queued, evaluating, running, waiting, stopping), primary의 Cron 예약 실행 Task와 회의 Task(`getMainAgentStatus`의 `otherTaskRuns`), Host가 전한 뒤 아직 결과가 오지 않은 `runScheduledJob`, Host가 primary에 맡겨 아직 도는 요청(회의 요약, 브리핑, 자료 읽기, 가상 회의 응답) |

사용자 답을 기다리는 일은 남은 일로 세지 않는다. 마무리하는 동안 새 앱은 옛 Host에 붙지 않아 그 질문을 보일 수 없으므로, 세면 기다림이 끝나지 않는다. 그 질문은 교체와 함께 끝나고, 그 Pickle은 지금의 앱 재시작 뒤처럼 재시작 복구로 이어 간다.

Host는 2초마다 읽고, 두 번 연속 0일 때 끝난다. 한 번만 보면 받아들인 명령과 그 명령이 시작하는 턴 사이에 걸릴 수 있다. primary가 답하지 않은 읽기는 0으로 치지 않는다.

### 거절하는 것

마무리 중인 Host는 아래를 `hostRetiring` 오류로 거절한다. 오류 문구는 CLI, 폰, Pickle의 도구 결과에서 사람이 그대로 볼 수 있으니 무엇을 하면 되는지 적는다.

| 경로 | 거절하는 명령 |
|---|---|
| 새 Pickle | `createEmptyPickleSession`, `createPickleFromHandoff`, `duplicatePickleSession`, `createTask`, `createPickleFromExternal`(CLI `picky pickle-create`), `createPickleFromMain`, 그리고 primary가 Host에 맡기는 생성(`pickleCreation`: 메인 에이전트의 도구, 회의 할 일 넘기기) |
| 새 턴 | `followUp`, `steer`, `controlPickle`의 steer·followUp, `sendQueuedFollowUpNow`, `sendScheduledMessageNow`. 일하는 Pickle에 보내는 steer는 그 턴에 붙을 뿐이지만 Host는 구별하지 못하므로 함께 거절한다 |
| 메인 턴 | `routeTask`, `submitMainFromExternal` |
| Task | `runScheduledJob`(Cron 작업 러너는 거절되면 자기 실행으로 돌린다), `controlMainTask`의 resume, `resolveMainDelegation`의 pickle·task |
| Host 명령 | `spawnPickleDaemon`(`hostRetiring`) |

읽기, 질문에 답하기, 멈추기, 보관, 설정은 그대로 받는다. 답과 멈춤은 남은 일을 끝내는 쪽이다.

### 상태 전이

Host(`agentd/src/host/host-retirement.ts`):

| 상태 | 사건 | 다음 상태 | 하는 일 |
|---|---|---|---|
| serving | `retireHost idle` | waiting | 새 일 거절 시작, 남은 일 읽기 시작 |
| serving | `retireHost now` | exiting | 데몬을 모두 내리고 75로 종료 |
| waiting | 남은 일 0을 두 번 연속 읽음 | exiting | 데몬을 모두 내리고 75로 종료 |
| waiting | 남은 일이 있음, 또는 읽기 실패 | waiting | 2초 뒤 다시 읽음 |
| waiting | `retireHost now` | exiting | 데몬을 모두 내리고 75로 종료 |
| waiting | `retireHost idle` | waiting | 없음 |
| exiting | 무엇이든 | exiting | 없음 |

serving으로 돌아가는 전이는 없다. 교체를 부탁받은 Host에 머물라고 하는 명령은 없다.

U4 전 빌드의 Host는 `retireHost idle`에 `notSupported`로 답한다. 그런 Host는 먼저 끝낼 수 없으므로 앱은 곧바로 `retireHost now`를 보낸다. 예전 앱이 다른 빌드의 Host에 하던 것(멈추고 새로 띄우기)과 같은 결과다.

교체 대기 알림을 닫으면, 남은 일 수만 바뀌는 동안은 다시 뜨지 않는다. "연결 중"처럼 단계가 바뀌면 다시 뜬다.

앱(`Picky/HostHandover/PickyHostHandoverCoordinator.swift`, 런처 `PickyAgentDaemonLauncher`의 background 경로가 만든다): 커넥터가 빌드가 다른 background Host를 찾고 이 빌드의 복사본이 준비되었으면 멈추지 않고 `handoverNeeded`를 돌려준다. 런처는 교체 대기를 시작하고, 그동안 다시 띄우지 않는다. 단계는 `PickyAgentDaemonLauncher.hostHandover`로 내보내고, `PickyDaemonHealthStore`가 HUD 알림과 Hub 카드에 보인다. 복사본이 준비되지 않았으면(개발 빌드, 복사 실패) 예전처럼 멈추고 새로 띄운다. 그때 교체를 기다리면 launchd가 이전 빌드를 다시 띄우기 때문이다.

| 단계 | 화면(HUD 알림, Hub 대시보드 카드) | 다음 |
|---|---|---|
| 없음 | 없음 | 빌드가 다른 Host를 만나면 `retireHost idle`을 보내고 기다림 |
| 기다림 | "업데이트한 Picky로 바꾸고 있어요", 남은 일 수, "지금 바꾸기" | 2초마다 `hostStatus`. Host 프로세스가 없어지면 붙기 |
| 기다림(지금 바꾸기) | 같은 제목, 멈춘 피클은 바뀐 뒤 이어 갈 수 있다는 안내 | `retireHost now`를 보냄. Host가 없어지면 붙기 |
| 붙기 | "업데이트한 Picky에 연결하고 있어요" | 새 Host를 띄우거나 붙은 뒤 없음. 옛 복사본을 정리 |

기다리는 동안 앱은 옛 Host의 세션 프로토콜로 붙지 않는다. 빌드가 다르면 그 프로토콜이 같다는 보장이 없다.

## 3. Sparkle

`willRelaunchApplication`은 붙은 Host의 실행 파일 경로(`proc_pidpath`)를 본다. 번들 밖, 즉 복사본에서 돌면 Host를 내리지 않는다. 번들이 바뀌어도 영향이 없다. 번들에서 도는 Host(복사 실패, 개발 빌드)는 예전처럼 SIGTERM으로 내린다. 업데이트 설치 확인(`confirmReadyUpdateInstall`)은 background 모드에서 응답 중인 Pickle을 끊기는 것으로 세지 않는다. 답을 기다리는 질문은 교체 때 끝나므로 지금처럼 센다. 끊기는 것이 없고 사용자가 "업데이트 후 재시작"을 누른 경우에는 다시 묻지 않고, 다운로드가 끝난 경우에는 지금처럼 묻는다.

## 4. 요청으로 멈춘 Host

background 앱은 붙어 있던 Host가 요청으로 0으로 끝나면(다른 앱의 "그 작업을 멈추고 시작", CLI의 `stopHost`, SIGTERM) 다시 띄우지 않는다. app 모드에서 0으로 끝난 Host와 같고, LaunchAgent의 `KeepAlive { SuccessfulExit = false }`와도 맞는다. 상태 패널은 "멈췄어요"와 "다시 시도"를 보인다. 앱은 Host의 자식이 아니라 종료 코드를 볼 수 없으므로, Host가 요청받은 종료 때 `Host/last-exit.json { runId, exitCode }`를 쓰고(`agentd/src/host/last-exit.ts`), 앱은 붙어 있던 run의 기록일 때만 읽는다. 크래시는 이 파일을 쓰지 않으므로 예전처럼 다시 띄운다. 75(교체)는 다음 Host를 기다려 붙는다.

## 5. 이어받지 않은 데몬

Host가 죽은 뒤 다른 빌드의 Host가 뜨면, 이어받지 않은 옛 데몬이 살아 있을 수 있다. 새 Host는 명령과 primary 시작을 붙잡은 채 그 데몬이 스스로 끝나기를 10초 기다리고, 그래도 남으면 내린다(`agentd/src/host/lingering-daemons.ts`, `docs/host-background-mode.md`의 "확인하지 못한 것"). 정상 교체는 데몬을 다 내리고 끝나므로 이 경우는 크래시 뒤에만 생긴다.

## 6. 알려진 한계

- 거절은 Host가 받는 명령에서 한다. Host 안에서 생기는 일은 거절하지 않고 기다린다. Pickle 완료를 메인 에이전트에 전하며 시작되는 메인 턴, 깨운 child의 예약 메시지, 세션에 전달되는 Cron 세션 작업이 그렇다. 두 번 연속 0일 때만 끝나므로 잘못 끝나지는 않고, 기다림이 길어질 수 있다.
- primary가 스스로 시작하는 일(메모리 정리, 패키지 설치)은 남은 일에 들어가지 않는다. 끊기면 다음 primary가 다시 한다.
- 기다리는 동안 데스크톱 앱이 옛 Host에 붙지 않는다. 그동안 끝난 Pickle의 macOS 배너는 U5부터 옛 Host가 수신함 항목으로 남기고, 새 Host에 붙은 앱이 수신함에서 본다([host-background-mode.md](host-background-mode.md) U5 절). 그 전에는 옛 Host의 메모리에 남았다가 Host와 함께 사라졌다. 남은 일이 Vault 값을 쓰면 앱이 없어 `vaultAppUnavailable`로 실패하고, 사용자가 정한 시간 제한이 없는 Vault 승인은 기다림을 끝나지 않게 한다. 배너를 다음 Host로 넘기거나 기다리는 동안 앱의 일부 채널만 붙이는 방법은 정하지 않았다.
- 기다림에는 시간 상한이 없다. 보고 없이 `waiting`에 남은 Task, 저장된 상태가 `running`으로 남은 Pickle이 있으면 "지금 바꾸기"를 누를 때까지 기다린다.
- Host가 데몬에 전한 Cron 작업이나 생성 명령은 그 데몬 연결이 끊겨도 답이 오거나 보낸 연결이 닫힐 때까지 남은 일로 남는다.
- 회의 녹음과 가상 회의는 남은 일에 들어가지 않는다. 녹음 중에 Host가 바뀌면 그 회의는 앱의 복구 흐름을 따른다. 남은 일에 넣으려면 `hostStatus.work`의 모양을 바꿔야 한다(계약 변경 제안).
- 빌드가 다른 Host가 남긴 데몬(Host가 오류로 죽은 경우)은 새 Host가 이어받지 않고, 10초 안에 스스로 끝나지 않으면 내린다(5절). 명령줄이 이 지원 폴더의 데몬 진입점일 때만 내리고, 그 사이 새 Host가 멈추면 그 자리에서 내린다.
- 지원 폴더의 `picky`, `picky-pi` 래퍼(`installInternalPickyCli`, `installBundledPiCli`)는 그것을 쓴 데몬의 Node 경로를 담는다. 데몬이 시작할 때마다 다시 쓰므로 새 Host의 primary가 뜨면 새 복사본을 가리킨다. 옛 Host가 끝나고 새 primary가 뜨기 전의 짧은 사이에는 옛 경로를 가리키지만, 앱은 새 Host에 붙은 뒤에 옛 복사본을 지우므로 그 사이에 깨지지 않는다. 앱이 붙기 전에 꺼지면 옛 복사본은 다음 실행 때 지운다.
