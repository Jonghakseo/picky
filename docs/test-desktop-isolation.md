# 테스트 데스크톱 격리

Picky의 대부분의 Swift 테스트는 오프스크린 렌더 또는 임시 상태로 실행된다. 이들은 로컬 개발자의 창, 포커스, 입력을 건드리지 않아야 한다. 반면 일부 계약은 WindowServer에서 실제 앱 활성화, key window, 외부 앱으로부터의 포커스 복귀를 확인해야 한다. 두 종류를 같은 로컬 pre-push에서 실행하면 사용 중인 데스크톱을 방해하고, 측정값도 사용자 활동에 흔들린다.

**2026-11-04 결정:** 일회용 로컬 macOS VM을 격리 환경으로 인정하고, UI 게이트는 로컬 VM(`scripts/vm-ui-gate/run.sh`)을 기본으로 실행한다. 사용자가 GitHub(GHA)로 돌리라고 할 때만 `isolated-ui-tests.yml`을 쓴다. POC 결과와 배경은 [로컬 macOS VM 활용](local-macos-vm-ideas.md) 3절에 있다.

## 실행 경계

| 범위 | 실행 위치 | 대상 |
| --- | --- | --- |
| 일반 테스트와 오프스크린 계약 | GitHub `full-checks.yml`(main push, 수동 실행, 릴리즈가 결과를 확인)이 전부, 로컬 pre-push는 나가는 커밋이 영향을 주는 것만 | 저장, 라우팅, 렌더 출력, 접근성 값 |
| WindowServer UI-effect 게이트 (기본) | 이 Mac의 일회용 Tart VM, `scripts/vm-ui-gate/run.sh` | 실제 활성화, key-window 순서, Finder에서 Hub로의 포커스 지연 |
| WindowServer UI-effect 게이트 (요청 시) | GitHub-hosted `xcode-27` VM, `isolated-ui-tests.yml` | 같은 계약. 성능 보정(`hub-focus-perf-calibrate`)도 여기서만 한다 |

격리로 인정하는 환경은 두 가지다. GitHub가 job마다 새로 주는 VM(`GITHUB_ACTIONS=true`와 `RUNNER_ENVIRONMENT=github-hosted`), 그리고 Apple Virtualization 게스트(`sysctl hw.model`이 `VirtualMac`으로 시작)다. 게스트 판정은 하드웨어 값이라 셸 변수로 꾸밀 수 없다. `pre-push-checks.sh --ui-effects`와 VM 게스트 스크립트가 같은 판정을 쓴다.

### 로컬 VM 경로

`scripts/vm-ui-gate/provision-golden.sh`가 골든 VM(`picky-ui-golden`)을 한 번 만든다. Cirrus Labs vanilla macOS 이미지에 고정 Xcode를 복사하고, 라이선스·first launch, `AppleKeyboardUIMode=3`, 화면 잠자기 해제를 넣는다. `run.sh`는 호스트에서 `build-for-testing`을 한 번 하고, 골든을 clone해 부팅한 뒤 계약마다 `test-without-building`으로 새 테스트 호스트를 띄우고, 끝나면 clone을 지운다. 계약 선택(`check-test-environment-isolation.py`), `TEST_RUNNER_` opt-in, 통과 로그 검사(`validate-ui-effect-test-log.py`), Hub 성능 보고서 검사는 GitHub 경로와 같은 파일을 쓴다. 로그는 `build/vm-ui-gate/<시각>/`에 남는다.

- 게스트 OS는 GitHub runner와 같은 major여야 한다. 지금은 macOS 27.0 게스트다(`scripts/vm-ui-gate/lib.sh`). macOS 26.6 게스트는 다이얼로그 포커스 동작이 달라 `PickyHubNativeFocusTests`가 실패했다. runner 이미지의 OS가 오르면 기반 이미지를 올리고 골든을 다시 만든다.
- 고정 Xcode가 바뀌면 골든을 다시 만든다. 게스트 스크립트는 정확한 Xcode 빌드를 확인하고 아니면 실패한다.
- Hub 성능 계약은 VM 예산 프로필(`github-hosted`, 렌더 p95 250ms)로 판정한다. 프로필 이름은 GitHub VM에서 왔지만 두 VM 모두에 쓴다.
- 도구 설치와 디스크 사용량은 [로컬 macOS VM 활용](local-macos-vm-ideas.md) 3절을 따른다.

### GitHub 경로

`.github/workflows/isolated-ui-tests.yml`이 UI-effect 모드를 호출한다. 이 워크플로는 고정된 GitHub-hosted `xcode-27` 이미지와 `/Applications/Xcode_27.1.app/Contents/Developer`를 사용한다. self-hosted runner나 저장소 변수를 대체 경로로 쓰지 않는다. GitHub-hosted runner는 각 job에 새 VM을 제공하며, 해당 이미지의 Xcode 목록에 Xcode 27.1 경로가 명시되어 있다. 이 이미지에는 Metal 도구체인이 없어서 워크플로가 먼저 내려받는다.

- [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
- [macOS 15 runner image, Xcode inventory](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-Readme.md#xcode)
- [Apple `NSApplication.ActivationPolicy.prohibited`](https://developer.apple.com/documentation/appkit/nsapplication/activationpolicy-swift.enum/prohibited)

GitHub의 이미지 구성은 변할 수 있다. 따라서 `PICKY_DEVELOPER_DIR`의 Xcode 27.1이 사라지거나 Finder/WindowServer를 사용할 수 없으면, 스크립트가 실행 불가 또는 측정 불가로 실패해야 한다. 없는 데스크톱을 가짜 fixture나 재시도로 통과 처리하지 않는다.

## 소스와 정책의 분리

워크플로는 수동 실행(`workflow_dispatch`) 전용이다. `ref` 없이 띄우면 실행한 브랜치 checkout의 `scripts/pre-push-checks.sh --ui-effects`를 실행한다. 릴리즈처럼 명시적 `ref`를 넘길 때는 해당 태그의 앱 소스를 checkout하고, 현재 기본 브랜치의 정책 스크립트를 `.ui-policy`에 별도로 checkout한다. 이는 오래된 태그가 UI 격리 명령을 포함하지 않아도 현재의 필수 검증을 적용하기 위한 것이다.

정책 스크립트는 테스트 소스를 현재 작업 디렉터리의 git root에서 찾고, 자신의 helper는 policy checkout에서 찾는다. 릴리즈의 기존 `release-policy` split checkout과 같은 원칙이다.

## 로컬 사용 규칙

일반 `./scripts/pre-push-checks.sh`와 `--swift-tests`는 상속된 opt-in까지 명시적으로 0으로 덮어쓴다. 별도 opt-in 없는 `xcodebuild test`도 기본적으로 UI-effect 테스트를 끈다. 일반 XCTest 앱 호스트는 run loop를 시작하기 전에 activation policy를 `.prohibited`로 설정해 전면 활성화를 금지한다. 오프스크린 AppKit 객체는 계속 사용할 수 있다. 개발자 데스크톱에서는 `--ui-effects`, `--hub-focus-perf`, `--hub-focus-perf-calibrate`를 실행할 수 없다(exit 78). UI 계약은 `scripts/vm-ui-gate/run.sh`로 VM에서 돌린다. GitHub 환경 변수를 위조해 데스크톱에서 우회하지 않는다.

오프스크린 테스트도 디스플레이가 켜져 있어야 한다. 디스플레이가 모두 잠들면 스크롤 위치와 애니메이션이 진행되지 않아 `PickyConversationCardViewTests`의 스크롤 테스트 4건이 실패한다. 2026-12-04에 디스플레이가 잠든 상태로 두 번 실행해 두 번 다 실패했고, 화면은 잠근 채 디스플레이만 깨우자 통과했다. 그래서 `scripts/pre-push-checks.sh`는 Swift 테스트 단계를 시작할 때 디스플레이가 잠들어 있으면 `caffeinate -d -u`로 깨우고 단계가 끝날 때까지 켜 둔다. 자리에 아무도 없을 때 에이전트가 시작한 push가 이 경우다. 깨운 디스플레이는 단계가 끝난 뒤 시스템의 디스플레이 잠자기 시간이 지나면 다시 꺼진다. 디스플레이가 이미 켜져 있으면 아무것도 하지 않으므로, 화면을 어둡게 하거나 잠그는 타이머는 그대로다. 단계 도중에 디스플레이가 잠드는 경우는 막지 않는다. `xcodebuild test`를 직접 돌릴 때는 `system_profiler SPDisplaysDataType | grep "Display Asleep"`로 확인하고, 잠들어 있으면 명령 앞에 `caffeinate -d -u`를 붙인다.

오프스크린 렌더, AX 값, OCR, 빌드 성공은 실물 마우스, 키보드 전달, Finder와의 포커스 순서, WindowServer 지연을 증명하지 않는다. 이 경계는 의도적으로 격리 VM의 UI 게이트가 맡는다.

## 릴리즈 게이트

릴리즈는 이 맥에서 `scripts/release-local.sh`가 만든다. 모든 채널에서 태그 커밋이 GitHub 전체 검사(`full-checks.yml`, 오프스크린 계약)를 통과해야 배포한다. 아래는 그와 별개인 WindowServer UI 게이트다. stable 태그에서 스크립트는 빌드·서명·notarization과 설치 게이트를 마친 뒤, 태그 worktree를 소스로 로컬 VM 게이트(`scripts/vm-ui-gate/run.sh --source <worktree>`)를 돌린다. 로그(`~/Library/Logs/picky-vm-ui-gate-<tag>.log`)의 첫 줄이 태그 커밋과 같고 통과로 끝나야 배포한다. 아니면 R2 업로드, Sparkle appcast 갱신, Slack 알림을 하나도 하지 않고 멈춘다. 그때 Apple notarization 제출은 이미 끝났을 수 있으나, 그 산출물은 로컬 릴리즈 worktree에만 남는다. Tart나 골든 VM이 없으면 빌드 전에 멈춘다.

사용자가 GitHub로 돌리라고 하면 `--github-ui-gate`를 준다. 그러면 예전처럼 시작할 때 `isolated-ui-tests.yml`을 태그 기준(`-f ref=<tag>`)으로 띄우고, 배포 직전에 `gh run watch`로 결과를 기다린다. 이미 끝난 run은 `--ui-gate-run <id>`, 이미 통과한 로컬 VM 로그는 `--local-ui-gate <log>`로 재사용한다.

beta·alpha 태그는 기본으로 게이트 없이 배포한다(2026-10 결정, GitHub-hosted macOS 분 과금 때문). 위 옵션 중 하나를 주면 게이트를 거친다. beta 사용자는 WindowServer 회귀를 먼저 겪을 수 있고, 같은 커밋을 stable로 승격할 때 게이트가 그 회귀를 막는다.

UI-effect 모드는 `build-for-testing`으로 한 번만 컴파일하고, 각 UI 계약을 `test-without-building`으로 따로 실행한다. 호출마다 새 테스트 호스트가 뜨므로 "계약마다 새 호스트에서 한 번" 규칙은 그대로다. 로컬 VM 경로도 같다.

두 격리 VM 모두 키보드 탐색 계약에 필요한 `AppleKeyboardUIMode=3`을 설정하고 정확한 Xcode 27.1 빌드 번호(`scripts/lib/pinned-toolchain.sh`)를 확인한다. 각 UI 계약은 새 호스트에서 한 번만 실행하며, 해당 테스트·suite·1건 실행의 실제 통과 로그를 모두 요구한다. skipped 또는 0건 실행은 실패다. 성능 검사는 7회 전환, 300ms 대조군, 새 JSON·PNG 증거를 유지한다. 렌더 준비 p95는 로컬 기준 100ms와 GitHub-hosted CI 기준 250ms로 분리하고, 포커스 획득 예산은 동일하게 유지한다. 조정 근거와 원시 샘플은 [성능 예산 기록](hub-focus-perf.md)에 남긴다.

push와 PR에서는 이 게이트가 자동으로 돌지 않는다. UI 포커스·활성화를 바꾼 변경은 merge 전에 `scripts/vm-ui-gate/run.sh`로 직접 돌린다. 사용자가 GitHub로 돌리라고 하면 `gh workflow run isolated-ui-tests.yml --ref <branch>`를 쓴다. 릴리즈 배포는 스크립트가 게이트 성공을 확인한 뒤에만 진행한다.

결과는 실행이 끝나고 계약별 통과 로그가 남은 뒤에만 증거가 된다. 워크플로 정의, 스크립트, 오프스크린 산출물만으로 UI-effect 통과를 주장하지 않는다.
