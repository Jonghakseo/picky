# 로컬 macOS VM 테스트 활용 아이디어

- 작성일: 2026-11-04 (KST)
- 상태: 아이디어 모음이다. 3절의 UI 게이트만 POC로 실행했고(2026-11-04), 나머지 항목은 실행하지 않았다. 구현이나 정책 변경을 승인한 문서가 아니며, 각 항목은 사용자가 요청할 때 따로 시작한다.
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

## 3. UI 게이트 POC (2026-11-04)

`scripts/vm-ui-gate/`로 GitHub-hosted UI 게이트의 7개 계약을 이 Mac의 일회용 VM에서 돌렸다. 기존 `pre-push-checks.sh --ui-effects`와 정책 문서는 바꾸지 않았다. 별도 진입점이다.

```sh
scripts/vm-ui-gate/provision-golden.sh   # 한 번. Xcode 고정 버전이 바뀌면 다시
scripts/vm-ui-gate/run.sh                # 증분 build-for-testing → clone → 7개 계약 → VM 삭제
scripts/vm-ui-gate/run.sh --skip-build --only 'Suite/test()' --keep-vm
```

```mermaid
flowchart LR
  H[호스트: build-for-testing<br/>AgentDD 증분] --> S[products.tar + xctestrun<br/>읽기 전용 공유]
  G[picky-ui-golden<br/>macOS 27.0 + Xcode 27.1] -->|tart clone| V[일회용 VM]
  S --> V
  V -->|hw.model VirtualMac 확인| T[계약마다 test-without-building<br/>새 테스트 호스트]
  T --> O[build/vm-ui-gate/&lt;시각&gt;/ 로그·성능 보고서]
```

| 단계 | 결과 |
| --- | --- |
| 도구 | Tart 2.41.1(`openai/tart` 릴리즈, Developer ID notarize, SHA256 확인). Homebrew tap 공식은 최신 brew에서 설치되지 않아 `~/.local/opt`에 직접 설치했다 |
| 기반 이미지 | `ghcr.io/cirruslabs/macos-golden-gate-vanilla:27.0`(admin/admin, SSH, 자동 로그인). 압축 약 24GB, 받는 데 20분대 |
| 골든 준비 | Xcode 27.1(27A9275)을 SSH tar 스트림으로 복사, 라이선스·first launch, `AppleKeyboardUIMode=3`, 화면 잠자기 끔. 3~4분 |
| 실행 1회 | 호스트 증분 빌드 + clone + 부팅 + 7개 계약 + 삭제가 76초. 계약은 각 2~9초 |
| 판정 | 7개 모두 계약별 로그에 "1 test passed"가 남았다(`validate-ui-effect-test-log.py`). Hub 포커스 성능은 VM 예산 프로필로 통과, 렌더 p95 37ms, 키 획득 p95 43ms |
| 격리 가드 | `guest-run.sh`는 `hw.model`이 `VirtualMac`으로 시작하지 않으면 exit 78로 거부한다. 호스트(`Mac16,7`)에서 거부, 게스트(`VirtualMac2,1`)에서 허용을 확인했다 |

배운 것:

- **게스트 OS는 runner와 같은 major여야 한다.** 처음 쓴 macOS 26.6.2 게스트에서는 `PickyHubNativeFocusTests`가 결정적으로 실패했다. 다이얼로그가 뜬 뒤 first responder가 창에 머물러 Space가 Cancel에 닿지 않았다. 11-02 GitHub 실행(macOS 27.0.1)은 같은 단계에서 first responder가 Cancel 버튼이었다. 회귀 전 커밋(`0463dde06^`)도 26.6.2에서 똑같이 실패해 코드 회귀가 아님을 확인했고, 27.0 게스트로 바꾸자 통과했다. 최소 지원 OS가 14.2이므로, macOS 26 사용자가 Hub 다이얼로그에서 키보드 포커스를 잃는지는 따로 확인할 일이다.
- **virtiofs 공유는 framework 심볼릭 링크를 따라가지 못한다.** `ditto`가 "Too many levels of symbolic links"를 낸다. Xcode는 SSH tar 스트림으로, 테스트 산출물은 tar 파일 하나로 넘긴다. 게스트는 Sparkle framework 링크가 살아 있는지 확인하고 아니면 실패한다.
- **SSH 세션에서 실행해도 GUI 계약이 돈다.** 자동 로그인한 Aqua 세션이 있으면 `xcodebuild test-without-building`이 테스트 호스트를 그 세션에 띄웠다. `launchctl asuser` 우회는 필요 없었다.
- **디스크.** 이미지 하나가 디스크에서 약 28GB, 골든은 그 위에 Xcode 몫이 더해진다. clone은 APFS copy-on-write라 실행마다 늘지 않는다. 받은 OCI 캐시는 `tart prune --entries caches`로 지울 수 있다.

이 POC가 증명하지 않은 것:

- GitHub-hosted 실행과 같은 커밋을 나란히 돌려 비교하지 않았다. 일치 근거는 11-02 GitHub 로그와 현재 main의 VM 결과뿐이다.
- 반복 실행에서의 안정성(flaky 비율), 두 VM 동시 실행, 호스트가 바쁠 때의 성능 예산은 재지 않았다.
- `pre-push-checks.sh`, 릴리즈 스크립트, 정책 문서에는 연결하지 않았다(5절 결정 사항).

## 4. 테스트·검증 활용

우선순위 순서다.

1. **로컬 UI 게이트.** [테스트 데스크톱 격리](test-desktop-isolation.md)의 UI-effect 모드를 로컬 VM에서 돌린다. 지금은 Actions 비용 때문에 beta·alpha 태그가 게이트 없이 배포되는데, VM이면 beta에도 게이트를 다시 걸 수 있다. POC는 3절, 정책 변경은 5절.
2. **첫 실행과 권한 온보딩.** 개발 Mac은 권한이 이미 허용돼 있어 `PickyOnboardingCoordinator`의 첫 경로를 다시 볼 수 없다. 권한 없는 이미지에서 요청 순서, 거부 후 안내, 거부 상태의 동작을 본다.
3. **실제 설치본 업데이트.** `scripts/sparkle-install-smoke.py`는 임시 폴더의 앱 사본만 바꾼다. 직전 버전을 설치하고 권한까지 받은 VM에서 Sparkle 업데이트 후 TCC 유지, Host·데몬 교체, `agentd-connection.json` 재생성을 확인한다.
4. **Gatekeeper와 quarantine.** quarantine 속성이 남은 DMG를 깨끗한 Mac에서 열어 notarize·staple 결과를 사용자 경로로 확인한다. [alpha 빌드](alpha-test-build.md)는 `xattr -dr`로 이 경로를 건너뛴다.
5. **최소 OS 매트릭스.** `MACOSX_DEPLOYMENT_TARGET`은 14.2다. macOS 14·15·26·27 게스트에서 릴리즈 후보 스모크를 돌려 HUD, ScreenCaptureKit, 이벤트 탭의 OS별 차이를 잡는다.
6. **전원 손실 내성.** Pickle이 진행 중일 때 VM을 강제로 끄고 다시 부팅해 `picky.db`, 세션 저장, dock 레이아웃 복구를 확인한다. 호스트에서는 할 수 없는 실험이다.
7. **E2E 시나리오 실행.** [INPUT 여정](../e2e/scenarios/input-routing.md)의 INPUT-001·002를 Quick Input 텍스트로 넣고, `picky-debug state`와 저장 상태로 판정한다. 음성 PTT는 오디오 장치나 주입 경로가 생길 때까지 제외한다.
8. **그 밖의 검증.**
   - `picky device`·`picky chrome`을 실제 에이전트 시나리오로 반복 실행한다.
   - 원격 명령이 Mac 화면 캡처, 대화 선택, 포커스를 바꾸지 않는다는 불변식을 스크린샷과 맨 앞 앱으로 판정한다.
   - 동작 줄이기, 대비 증가, 키보드 탐색, 다른 로케일, 해상도와 Retina 배율을 바꿔 본다.
   - 개인 데이터가 없는 데스크톱에서 마케팅·블로그 화면을 녹화한다.
   - LaunchServices 누적 같은 환경성 이슈를 호스트를 오염시키지 않고 재현한다.

## 5. 결정이 필요한 것

- **로컬 UI 게이트 정책.** [테스트 데스크톱 격리](test-desktop-isolation.md)는 self-hosted runner나 저장소 변수를 대체 경로로 쓰지 않고, UI-effect 모드에 GitHub-hosted env를 요구한다. 로컬 VM을 새 격리 등급으로 인정할지, 그 판정을 POC의 `hw.model` 가드로 할지 정해야 한다. 인정하면 `--ui-effects`가 GitHub env 대신 VirtualMac 가드도 받게 하거나, `scripts/vm-ui-gate/`를 공식 진입점으로 올린다.
- **게스트 OS 고정.** GitHub runner 이미지의 OS가 오르면 골든도 따라가야 한다. Xcode처럼 `pinned-toolchain.sh`에 게스트 OS를 함께 고정할지 정한다.
- **릴리즈 게이트.** stable은 지금처럼 GitHub-hosted 게이트를 유지하고 beta에만 로컬 VM 게이트를 더할지, 아니면 로컬 VM으로 일원화할지 정해야 한다.

## 6. 남은 스파이크

1. 게스트에 Picky를 설치하고 `PICKY_AGENTD_RUNTIME=mock`으로 실행해 Host와 primary가 뜨는지 본다.
2. 게스트 helper가 합성한 오른쪽 Option down/up이 Picky의 PTT 탭에서 `flagsChanged`로, 좌우 구분까지 인식되는지 본다.
3. 골든 이미지에서 허용한 TCC 권한이 clone과 재빌드 후에도 유지되는지 본다.
4. 같은 커밋을 GitHub-hosted 게이트와 VM 게이트로 나란히 돌리고, VM 게이트를 10회 반복해 flaky 비율을 잰다.
