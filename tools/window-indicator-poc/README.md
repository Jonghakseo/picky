# 조작 중인 창 표시 PoC (2026-10-31)

[`docs/device-control-design.md`](../../docs/device-control-design.md) 8.11절의 측정에 쓴 도구와 그 결과다. 제품 코드가 아니다. 설계 문서의 `PoC L1`~`L8`은 아래 "잠금 해제 후 확인" 표의 단계 이름이다. PoC 단계에서는 앱 코드를 바꾸지 않았고, 구현 뒤에는 `prod-check.sh`와 `prod-chrome.sh`로 실제 컨트롤러를 같은 창에 띄워 다시 확인했다.

1차 측정 때는 화면이 잠겨 있어 잠금과 상관없는 항목만 쟀고, 잠금 해제 뒤 `live.sh`와 `fix.sh`로 화면 항목을 확인했다. 당시 캡처는 저장소에 두지 않았다.

## 구현 방식

- 표시 창은 일반 레벨(`.normal`)의 클릭 통과 패널이다. `order(.above, relativeTo: 대상 창 id)`로 대상 창 바로 위에 끼운다. 그러면 대상을 덮은 다른 창 아래로는 OS가 알아서 숨겨 주므로, 가림을 직접 계산하지 않는다. 이름표 자리를 고를 때만 위를 덮은 창 목록을 쓴다.
- 대상 창 위치는 `CGWindowListCopyWindowInfo`로 주기적으로 읽는다. 권한은 필요 없다.
- 창 순서는 주기 확인과 앱 활성화 알림 두 경로로 다시 맞춘다.

## 확인한 것

| 항목 | 결과 |
|---|---|
| 다른 앱 창 바로 위에 끼우기 | 된다. 나중에 뜬 다른 앱 창(B)은 표시 창보다 위에 있다(`B IND A`) |
| 순서가 깨지는 경우 | 대상 창이 앞으로 오면 표시 창이 대상 아래에 깔린다. 다시 끼우기를 끄면 `B A IND`로 굳고, 켜면 0.1초 주기 확인이 바로 `B IND A`로 되돌린다 |
| 이동 따라가기(30Hz) | 60fps 이동의 약 3분의 1 프레임만 관측된다. 지연 중앙값 19~24ms, p90 30~40ms. 빠른 이동(1000px/s)이면 20~40px 뒤처진다. 움직이는 동안 숨겼다가 멈추고 150ms 뒤 다시 띄우는 방식은 의도대로 동작했다 |
| 최소화와 복원 | 지니 애니메이션 동안 숨는다. 최소화가 끝나면 창이 목록에서 빠져 숨김을 유지하고, 복원하면 다시 끼운다(PoC에서 버그를 찾아 고쳤다) |
| 이름표 자리 | 위를 덮은 창이 있으면 보이는 구간 가운데로 옮기고, 메뉴 막대에 붙은 창이면 안쪽으로 내린다(로그 기준, 화면 확인은 남음) |
| 디스플레이 3대 | 좌표 변환이 맞는다(배율 1·2, LG의 음수 좌표 포함). 두 화면에 걸친 창은 테스트 앱 창이 AppKit 제약으로 한 화면에 밀려 들어가서 시험하지 못했다 |
| 비용 | 창 하나 읽기 0.24ms, 전체 목록 0.36ms, 위를 덮은 창 0.18ms. CPU는 30Hz에서 1.0~1.7%, 10Hz에서 0.4~0.9%, 5Hz에서 0.1~0.4% |
| Chrome 창 찾기 | 임시 Chrome 창 3개를 디스플레이 3대에 놓고 비교했다. 페이지가 돌려준 `screenX/screenY/outerWidth/outerHeight`, Chrome이 아는 창 위치, macOS 창 목록 위치가 셋 다 정확히 같았다. 확대 비율은 Chromium 소스상 영향이 없다(`LocalDOMWindow::screenX`는 `RootWindowRect` 그대로이고, 확대 보정은 `innerWidth`에만 들어간다) |
| Chrome 보이는 탭 판정 | `document.visibilityState`는 쓸 수 없다. 엔진이 `emulateFocus`(`Emulation.setFocusEmulationEnabled`)를 켜서 백그라운드 탭도 `visible`이 된다(같은 탭을 raw CDP로 읽으면 `hidden`). 한 번도 보인 적 없는 백그라운드 탭은 `outerWidth/outerHeight`가 0이다 |
| Chrome 확인 비용 | 엔진 경유 `evaluate_script`는 1회 약 190ms(명령마다 node 프로세스를 하나 띄운다). 명령만 실행하면 82ms, 확인 후 명령은 259ms, 둘을 동시에 돌리면 180ms다 |

## 보완안 (구현에 반영할 것)

1. 표시 창은 대상 창 바로 위에 끼운다. 앱 활성화 알림을 받으면 바로 다시 끼우고, 3~10Hz 주기로 순서를 확인한다.
2. 창이 움직이는 동안은 숨기고, 멈추면 다시 띄운다. 실제 드래그에서 AX 이동 알림이 매끄럽게 따라오는지(L7)를 본 뒤 실시간 추적을 다시 판단한다.
3. 확인 주기는 상황에 맞춘다. 창이 멈춰 있으면 5~10Hz, 위치 변화가 보이면 30Hz로 올린다. CG 호출은 메인 스레드 밖에서 한다.
4. 창이 목록에서 빠지거나 화면 밖이면 숨긴다. 돌아오면 그 시점에 다시 끼운다. 그래야 현재 Space에 붙는다.
5. Chrome은 입력 명령에만, 명령과 동시에 확인한다. 보이는 탭인지는 `outerWidth/outerHeight > 0`과 Chrome 창 위치 일치로 판정하고, 창 id는 탭별로 기억한다. 탭을 오갔을 때도 이 신호가 맞는지는 L8로 확인한다. 맞지 않으면 창 제목과 `document.title`이 같은지로 대신한다.

## 잠금 해제 후 확인 (`live.sh`, `fix.sh`)

| 단계 | 결과 |
|---|---|
| L1 실제 앱 모서리 | Slack, Telegram의 창 곡선과 테두리(반경 16pt 가정)가 맞았다. 대신 화면을 꽉 채운 창(Slack, Zed)은 바깥 테두리가 화면 밖이나 투명한 메뉴 막대 영역으로 나갔다. Chrome에 다 덮인 Zed는 메뉴 막대 아래에 파란 선 하나만 남았다 → 보완 6, 7 |
| L2 대상의 가림 상태 | 테두리 창이 위에 있어도 대상 앱은 자기 창을 "보임"으로 판단했다 |
| L3 화면 공유 | `sharingType = .none`이면 ScreenCaptureKit 캡처에서 빠진다 |
| L4 활성화 | 다시 끼우기를 켜면 대상 앱 활성화, 덮던 앱 활성화, Picky 활성화 모두 순서가 맞았다. 끄면 대상 앱 활성화 때 테두리가 대상 아래에 깔렸다. Picky가 활성화돼도 테두리 창이 혼자 앞으로 나오지는 않았다 |
| L5 전체 화면 | 처음에는 표시되지 않았고 0.1초마다 다시 끼우기를 헛돌았다 → 보완 8 뒤 안쪽 테두리와 이름표가 표시됐다 |
| L6 Mission Control | 테두리 창이 빈 창으로 잡히지 않았다(`.transient`) |
| L7 실제 드래그 | AX 이동 알림은 0.9초 동안 11번이라 실시간 추적용으로 부족했다. 실시간 추적은 테두리가 10~15px 뒤처졌고, 숨김 방식은 끄는 동안 사라졌다가 놓으면 나타났다 |
| L8 Chrome | 테두리 창이 위에 있어도 페이지는 `visible`이었다. 탭 판정은 실패했다. 한 번 보였다가 뒤로 간 탭도 `outerWidth`가 창 크기 그대로였다. 엔진을 거치면 뒤 탭에서도 `requestAnimationFrame`이 돌고 `visibilityState`는 `visible`, `hasFocus`는 `true`다. 창을 완전히 덮어도 같았다(포커스 흉내). macOS 창 목록의 Chrome 창 제목은 앞 탭 제목과 같았다 → 보완 5 수정 |

## 보완 (PoC에 반영해 확인함)

6. 화면 끝이나 메뉴 막대에 닿은 변은 창 안쪽에 그린다. 최대화한 창에서 네 변과 안쪽 이름표가 보였다.
7. 위를 덮은 창 때문에 보이는 면적이 15% 미만이면 테두리와 이름표를 숨기고 칩만 남긴다. 다 덮인 창은 아무것도 안 그렸고, 절반 덮인 창은 그렸다.
8. 전체 화면 창에는 끼우기가 통하지 않는다(다른 Space). 이때는 모든 Space 표시와 전체 화면 보조 창 설정을 켜고 앞으로 올린다. 다시 끼우기가 1초에 5번 넘게 실패하면 2초 쉰다.

보완 5 수정: Chrome의 보이는 탭은 페이지 안 신호로 판정하지 않는다. 페이지의 창 좌표와 macOS 창 위치가 같고, 그 창 제목(`kCGWindowName`, 화면 기록 권한이 없으면 AX 창 제목)이 `document.title`로 시작하면 보이는 탭으로 본다. 같은 창에 제목이 같은 탭이 둘이면 틀릴 수 있다(알려진 한계).

## 남은 것

- Stage Manager는 사용자 설정을 바꿔야 해서 확인하지 않았다.
- 두 화면에 걸친 창은 테스트 창이 한 화면으로 밀려 들어가 확인하지 못했다.
- 전체 화면에서는 이름표가 앱 위쪽 내용을 조금 가린다(클릭은 통과한다).
- Chrome 확인 호출은 `--waitForStableDom false`일 때 약 190ms, 기본값이면 300~370ms다.

## 다시 재기

```bash
tools/window-indicator-poc/build.sh           # 측정 도구를 build/window-indicator-poc에 빌드
tools/window-indicator-poc/build.sh harness   # prod-*.sh용 Harness.app도 빌드(아래 참고)
tools/window-indicator-poc/quiet.sh
```

- 작업 폴더는 `build/window-indicator-poc/`다(`WI_POC_WORK`로 바꿀 수 있다). 바이너리, fifo, 창 id, 임시 Chrome 프로필이 여기 생기고 로그와 캡처는 `out/`에 쌓인다.
- `quiet.sh`는 앱을 활성화하거나 커서를 움직이지 않는다. `active.sh`, `occl.sh`, `live.sh`, `fix.sh`는 테스트 앱을 활성화하고, `live.sh`는 전체 화면, Mission Control, 실제 커서 드래그까지 한다. 화면 잠금을 풀고 손을 뗀 상태에서 돌린다. `DRY=1 live.sh`는 커서와 Mission Control 단계를 건너뛴다.
- `prod-check.sh`와 `prod-chrome.sh`는 `Harness.swift`로 Picky의 `PickyDeviceControlWindowIndicatorController`를 띄운다. `build.sh harness`는 `PICKY_DERIVED_DATA_PATH`(기본 `~/Library/Caches/Picky/AgentDD`)의 Debug 빌드에 링크하므로, 이 컨트롤러가 들어간 빌드가 먼저 있어야 한다.
- Chrome 단계는 자체 프로필과 포트 9333으로 띄운 임시 Chrome만 쓴다. 사용자 Chrome에는 붙지 않는다. `chrome.mjs`, `bgtab.mjs`, `tabsignal.mjs`는 스크립트가 부르지 않는 개별 측정이다. 작업 폴더에서 `node ../../tools/window-indicator-poc/chrome.mjs <Chrome pid>`처럼 실행한다.
- 창 좌표는 측정한 Mac의 디스플레이 배치(내장 1728×1117, DELL은 CG x 1728~3648, LG는 그 오른쪽 세로)에 맞춰 적었다. 다른 배치에서는 스크립트의 좌표부터 고친다.
- 작업 폴더의 `Harness.app`을 지울 때는 먼저 LaunchServices 등록을 푼다. `AGENTS.md`의 DerivedData 정리에 나온 `lsregister` 전체 경로로 `-u -R build/window-indicator-poc`를 실행한다.
