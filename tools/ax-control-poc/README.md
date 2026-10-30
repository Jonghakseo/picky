# AX 기기 제어 PoC

[`docs/device-control-plan.md`](../../docs/device-control-plan.md) 2절의 측정에 쓴 도구다. 제품 코드가 아니고,
손쉬운 사용 권한이 있는 프로세스(예: Picky가 띄운 터미널·agentd 아래)에서 실행해야 한다.

```bash
mkdir -p /tmp/axpoc
swiftc -O tools/ax-control-poc/ax-snapshot.swift -o /tmp/axpoc/ax-snapshot
swiftc -O tools/ax-control-poc/ax-act.swift -o /tmp/axpoc/ax-act
swiftc -O tools/ax-control-poc/fixture-app.swift -o /tmp/axpoc/fixture
```

- `ax-snapshot <bundle-id> | --pid <pid> [--print] [--menu]`: 읽기 전용 스냅샷과 통계(노드 수, 시간, 라벨 있는 조작 요소, 텍스트 입력). `--enable-web`은 대상 앱의 `AXEnhancedUserInterface`/`AXManualAccessibility`를 켜고 끄지 않는다. 사용자 앱에 썼다면 직접 되돌린다.
- `fixture <fixture.html 절대 경로>`: 스스로 활성화하지 않는 테스트 앱. 네이티브 창과 WKWebView 창을 띄우고 상태가 바뀔 때마다 한 줄씩 출력한다.
- `ax-act <pid> <step>...`: AX로 조작하고 단계마다 맨 앞 앱, 마우스 위치, HID 유휴 시간을 전후로 기록한다. 단계 문법은 파일 머리 주석에 있다. `role`을 `창제목일부/role`로 쓰면 창 범위를 좁힌다.

`build-fixture-app.sh [출력 폴더]`는 같은 픽스처를 번들 ID `day.picky.devctl.fixture`인 `Fixture.app`으로 빌드한다(기본 `/tmp/axpoc`, 실행은 하지 않는다). `PickyDeviceControlLiveTests`가 이 번들 ID를 조작한다. LaunchServices로 열면 인자를 못 받으니 `Fixture.app/Contents/MacOS/fixture Fixture.app/Contents/Resources/fixture.html`로 직접 실행하고, 끝나면 종료한다. 창이 둘(네이티브, WKWebView)이라 창이 여러 개인 앱의 메뉴 호출 확인에도 쓴다.

`build-fixture-app.sh`는 `Holder.app`(번들 ID `day.picky.devctl.holder`, `holder-app.swift`)도 같이 만든다. 창 하나뿐인 앱으로, 앞 앱 복원 확인에서 "사용자가 쓰던 앞 앱" 역할을 한다. 픽스처의 "Come forward" 버튼은 `NSApp.activate(ignoringOtherApps: true)`를 불러 스스로 앞으로 나오는 앱을 흉내 낸다. 라이브 테스트의 앞 앱 확인은 `TEST_RUNNER_PICKY_LIVE_FIXTURE_IN_FRONT=1`(셸이 픽스처를 먼저 앞으로 올린 뒤)과 `TEST_RUNNER_PICKY_LIVE_HOLDER=day.picky.devctl.holder`로 켠다. 테스트마다 새 픽스처를 띄운다(이름 칸에 값이 남아 있으면 `Name`으로 못 찾는다).

`event-probe [초]`(`event-probe.swift`)는 `keyDown`·`leftMouseDown` 전역 모니터를 달고 이벤트마다 `eventSourceStateID`, `eventSourceUnixProcessID`, `PickyDeviceControlInterventionPolicy.Origin.classify`의 답을 JSON 한 줄로 낸다. 전역 모니터는 다른 앱이 받는 이벤트만 보므로 픽스처를 앞에 두고 쓴다.

사용자 앱에는 `ax-snapshot`만 쓰고, `ax-act`는 픽스처나 임시 프로필 브라우저에만 쓴다.

## Cua Driver 비교 (`docs/device-control-plan.md` 2.6절)

```bash
swiftc -O tools/ax-control-poc/observe.swift -o /tmp/cuapoc/observe
# 릴리스 tarball을 /tmp/cuapoc에 받아 checksums.txt와 SHA-256을 대조한 뒤 압축을 푼다.
# CuaDriver.app은 실행하지 않는다(LaunchServices 등록과 자체 권한 요청을 피한다).
# 텔레메트리는 프로세스마다 자기 환경 변수로 정한다. 데몬뿐 아니라 `cua-driver call`, `--version`,
# `describe` 같은 모든 호출에 아래 세 변수를 줘야 한다. 한 번 `cua-driver telemetry disable`을 해 두면 영구히 꺼진다.
export DO_NOT_TRACK=1 CUA_DRIVER_RS_TELEMETRY_ENABLED=false CUA_DRIVER_RS_UPDATE_CHECK=false
CUA_DRIVER_EMBEDDED=1 <압축 해제 경로>/cua-driver serve --embedded --socket /tmp/cuapoc/cua.sock --no-overlay --no-permissions-gate &
python3 tools/ax-control-poc/cua-compare.py --cua <cua-driver> --socket /tmp/cuapoc/cua.sock \
  --observe /tmp/cuapoc/observe --fixture-log <fixture 로그> --fixture-pid <pid> \
  --fixture-html "$PWD/tools/ax-control-poc/fixture.html" --hidden --chrome
```

- `observe <pid>`: 맨 앞 앱, 마우스 위치, HID 유휴 시간, 대상 앱 숨김·활성 상태를 JSON 한 줄로 출력한다.
- `cua-compare.py`: 픽스처(네이티브, WKWebView), 숨긴 앱, `--chrome`이면 임시 프로필 Chrome까지 같은 시나리오를 돌리고, 단계마다 "실제로 적용됐는가, Cua가 뭐라고 보고했는가, 맨 앞 앱·커서가 그대로였는가, 사용자 입력이 섞였는가"를 표로 낸다.
- Chrome 브라우저 도구(CDP) 경로는 `browser_navigate`가 `file://`을 받지 않아 픽스처를 `python3 -m http.server`로 띄워 손으로 돌렸다(2.6절 표의 마지막 열).
- 끝나면 `end_session`, 데몬 종료, 픽스처와 HTTP 서버 종료를 확인한다. Cua는 `~/.cua-driver`와 `~/Library/{Caches,Application Support}/CuaDriver`를 남긴다.

`ops.html`은 웹 페이지 동작(confirm 대화상자, 보이는/숨은 파일 입력, 스크롤하면 더 불러오는 목록) 실측용이다. `python3 -m http.server`로 띄우고 `PickyDeviceControlLiveTests`의 `PICKY_LIVE_OPS_URL`로 넘긴다(design 8.5.5).
