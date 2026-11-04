# 로컬 macOS VM 테스트 활용 아이디어

- 작성일: 2026-11-04 (KST)
- 상태: 아이디어 모음이다. VM을 띄우거나 아래 시나리오를 실행해 보지 않았다. 구현이나 정책 변경을 승인한 문서가 아니며, 각 항목은 사용자가 요청할 때 따로 시작한다.
- 계기: [govijr/terminal-mac](https://github.com/govijr/terminal-mac)(`7009117`, 0.2.0 build 6)으로 Picky E2E를 보강할 수 있는지 검토했다.

Apple Virtualization으로 이 Mac 안에 별도의 macOS 게스트를 띄우면, 개발자 데스크톱을 건드리지 않고 실제 WindowServer·TCC·설치 경로를 다룰 수 있다. 테스트·검증에 쓸 수 있는 아이디어를 모은다. 제품 런타임에서 VM을 쓰는 방향은 [로컬 컴퓨터 설계](picky-local-computer-design.md)가 다루며 이 문서의 범위가 아니다.

## 1. terminal-mac 검토 결과

도구 자체는 채택하지 않는다. 방향만 가져온다.

| Picky에 필요한 것 | terminal-mac 0.2.0 | 근거 |
| --- | --- | --- |
| 게스트에 앱 설치, env를 준 실행, `picky-debug`로 상태 확인 | 게스트 셸이 없다. 액션은 `status`·`screenshot`·`click`·`move`·`drag`·`scroll`·`type`·`key`뿐이고 공유 폴더는 자기 `tools`(읽기 전용)와 `exchange`다 | `Sources/TerminalMac/Guest.swift` `handle`, `VirtualMachine.swift` shares |
| PTT: 좌우를 구분하는 modifier를 누르고 있는 입력. Picky는 `.cgSessionEventTap`에서 `flagsChanged`를 본다 | `key`는 down/up을 바로 이어 보낸다. modifier만 주면 `Unknown key`, 누른 상태 유지 불가. 오른쪽 Option 더블탭(Quick Input)도 불가 | `press()`, `Picky/Companion/Dictation/GlobalPushToTalkShortcutMonitor.swift`, `Picky/Shortcuts/PickyPhysicalModifierChordDetector.swift` |
| 음성 입력 | VM에 오디오 장치를 구성하지 않는다. `picky-debug`에도 음성 파일 주입이 없다 | `VirtualMachines.configuration`, [picky-debug](picky-debug.md) |
| 결과로 판정 | 스크린샷과 좌표뿐이고 AX 조회가 없다. [E2E 매뉴얼](../e2e/README.md)은 클릭 좌표를 기대 결과로 쓰지 않는다 | |
| 한국어 입력 | `keyboardSetUnicodeString`이 IME를 건너뛰어 marked text 경로를 지나지 않는다 | `type` 액션 |
| 계약마다 새 호스트 | snapshot·clone이 없고, Setup Assistant와 게스트 권한 허용을 손으로 한다 | README "One-time guest setup" |
| 성숙도 | 2026-11-02 첫 커밋 이후 8커밋, 자체 서명. 실제 게스트 검증이 끝나지 않았다고 스스로 적었다 | `docs/VALIDATION.md` |

MIT 라이선스에 약 2.5k줄이라 읽고 차용하기는 쉽다. 가져올 만한 것은 두 가지다.

- **격리 판정.** 게스트 helper는 `sysctl hw.model`이 `VirtualMac`으로 시작할 때만 입력을 주입한다(`GuestGuard`). Picky의 UI-effect 모드는 지금 `GITHUB_ACTIONS`·`RUNNER_ENVIRONMENT` env로 격리를 판정한다. 같은 방식이면 개발자 데스크톱은 계속 거부하면서 로컬 VM은 허용할 수 있다.
- **게스트 안 입력 주입.** 게스트 helper가 `CGEvent`를 HID tap에 post해서 호스트의 커서와 클립보드를 건드리지 않는다. PTT에 쓰려면 modifier keycode(예: 오른쪽 Option 61)의 down과 up을 따로 보내는 동작을 더해야 한다. 합성한 modifier 이벤트가 좌우 구분 비트까지 Picky 탭에 전달되는지는 첫 스파이크에서 확인할 일이다.

## 2. 공통 기반

VM 관리는 이미 셸·clone·자동 로그인을 갖춘 도구를 쓴다.

| 후보 | 라이선스 | 특징 |
| --- | --- | --- |
| [Lume](https://cua.ai/docs/lume) | MIT | 복원 이미지에서 SSH·자동 로그인이 준비된 VM을 만든다. CLI·로컬 HTTP API·MCP 서버 |
| [Tart](https://tart.run/licensing/) | FSL. 개인 장비 무료, 서버 규모에 따라 유료 | OCI 이미지와 clone, Xcode 포함 이미지 |

흐름은 "권한을 받은 골든 이미지 → 실행마다 clone → SSH로 앱 설치·실행 → 버림"이다. 고정 서명 identity(`Signing.local.xcconfig`)로 빌드해야 다시 빌드해도 게스트의 TCC 허용이 유지된다.

공통 제약:

- Apple 라이선스상 macOS 게스트는 호스트당 동시에 2대까지다.
- 이미지는 수십 GB, VM 한 대가 CPU 4개와 RAM 8GB 안팎을 쓴다. Xcode 빌드와 겹치면 무겁다.
- VM의 GPU와 타이밍은 호스트와 다르다. 성능 예산은 [hub-focus-perf](hub-focus-perf.md)처럼 별도 프로필로 판정한다.

## 3. 테스트·검증 활용

우선순위 순서다.

1. **로컬 UI 게이트.** [테스트 데스크톱 격리](test-desktop-isolation.md)의 UI-effect 모드를 로컬 VM에서 돌린다. 지금은 Actions 비용 때문에 beta·alpha 태그가 게이트 없이 배포되는데, VM이면 beta에도 게이트를 다시 걸 수 있다. 정책 변경이 필요하다(5절).
2. **첫 실행과 권한 온보딩.** 개발 Mac은 권한이 이미 허용돼 있어 `PickyOnboardingCoordinator`의 첫 경로를 다시 볼 수 없다. 권한 없는 이미지에서 요청 순서, 거부 후 안내, 거부 상태의 동작을 본다.
3. **실제 설치본 업데이트.** `scripts/sparkle-install-smoke.py`는 임시 폴더의 앱 사본만 바꾼다. 직전 버전을 설치하고 권한까지 받은 VM에서 Sparkle 업데이트 후 TCC 유지, Host·데몬 교체, `agentd-connection.json` 재생성을 확인한다.
4. **Gatekeeper와 quarantine.** quarantine 속성이 남은 DMG를 깨끗한 Mac에서 열어 notarize·staple 결과를 사용자 경로로 확인한다. [alpha 빌드](alpha-test-build.md)는 `xattr -dr`로 이 경로를 건너뛴다.
5. **최소 OS 매트릭스.** `MACOSX_DEPLOYMENT_TARGET`은 14.2다. macOS 14·15·26 게스트에서 릴리즈 후보 스모크를 돌려 HUD, ScreenCaptureKit, 이벤트 탭의 OS별 차이를 잡는다.
6. **전원 손실 내성.** Pickle이 진행 중일 때 VM을 강제로 끄고 다시 부팅해 `picky.db`, 세션 저장, dock 레이아웃 복구를 확인한다. 호스트에서는 할 수 없는 실험이다.
7. **E2E 시나리오 실행.** [INPUT 여정](../e2e/scenarios/input-routing.md)의 INPUT-001·002를 Quick Input 텍스트로 넣고, `picky-debug state`와 저장 상태로 판정한다. 음성 PTT는 오디오 장치나 주입 경로가 생길 때까지 제외한다.
8. **그 밖의 검증.**
   - `picky device`·`picky chrome`을 실제 에이전트 시나리오로 반복 실행한다.
   - 원격 명령이 Mac 화면 캡처, 대화 선택, 포커스를 바꾸지 않는다는 불변식을 스크린샷과 맨 앞 앱으로 판정한다.
   - 동작 줄이기, 대비 증가, 키보드 탐색, 다른 로케일, 해상도와 Retina 배율을 바꿔 본다.
   - 개인 데이터가 없는 데스크톱에서 마케팅·블로그 화면을 녹화한다.
   - LaunchServices 누적 같은 환경성 이슈를 호스트를 오염시키지 않고 재현한다.

## 4. 결정이 필요한 것

- **로컬 UI 게이트 정책.** [테스트 데스크톱 격리](test-desktop-isolation.md)는 self-hosted runner나 저장소 변수를 대체 경로로 쓰지 않고, UI-effect 모드에 GitHub-hosted env를 요구한다. 로컬 VM을 새 격리 등급으로 인정할지, 그 판정을 `hw.model` 가드로 할지 정해야 한다.
- **릴리즈 게이트.** stable은 지금처럼 GitHub-hosted 게이트를 유지하고 beta에만 로컬 VM 게이트를 더할지, 아니면 로컬 VM으로 일원화할지 정해야 한다.

## 5. 첫 스파이크에서 확인할 것

1. Lume이나 Tart로 골든 이미지를 만들고, clone 시간과 디스크 사용량을 잰다.
2. 게스트에 Picky를 설치하고 `PICKY_AGENTD_RUNTIME=mock`으로 실행해 Host와 primary가 뜨는지 본다.
3. 게스트 helper가 합성한 오른쪽 Option down/up이 Picky의 PTT 탭에서 `flagsChanged`로, 좌우 구분까지 인식되는지 본다.
4. 골든 이미지에서 허용한 TCC 권한이 clone과 재빌드 후에도 유지되는지 본다.
5. `--ui-effects` 한 계약을 VM에서 돌려 통과 로그가 GitHub-hosted 실행과 같은 형태로 남는지 본다.
