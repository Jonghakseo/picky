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
- `fixture <fixture.html 절대 경로>`: 활성화 코드를 부르지 않는 테스트 앱. 네이티브 창과 WKWebView 창을 띄우고 상태가 바뀔 때마다 한 줄씩 출력한다. 그래도 셸에서 직접 실행하면 뜨면서 활성화될 수 있다(아래 참고).
- `ax-act <pid> <step>...`: AX로 조작하고 단계마다 맨 앞 앱, 마우스 위치, HID 유휴 시간을 전후로 기록한다. 단계 문법은 파일 머리 주석에 있다. `role`을 `창제목일부/role`로 쓰면 창 범위를 좁힌다.

`build-fixture-app.sh [출력 폴더]`는 같은 픽스처를 번들 ID `day.picky.devctl.fixture`인 `Fixture.app`으로 빌드한다(기본 `/tmp/axpoc`, 실행은 하지 않는다). `PickyDeviceControlLiveTests`가 이 번들 ID를 조작한다. `open -g -n -o <로그> Fixture.app --args Fixture.app/Contents/Resources/fixture.html`로 백그라운드에 띄우고, 끝나면 종료한다. 실행 파일을 셸에서 직접 실행하면(`Fixture.app/Contents/MacOS/fixture <html>`) 픽스처가 뜨면서 활성화돼 사용자의 키 입력을 가져갈 수 있다(2026-12-04에 세 번 모두 그랬고, 한 번은 45초가량 맨 앞에 머물렀다). 같은 번들 ID의 픽스처가 둘 떠 있으면 실행기가 "More than one window matches"로 거절한다. 창이 둘(네이티브, WKWebView)이라 창이 여러 개인 앱의 메뉴 호출 확인에도 쓴다.

`build-fixture-app.sh`는 `Holder.app`(번들 ID `day.picky.devctl.holder`, `holder-app.swift`)도 같이 만든다. 창 하나뿐인 앱으로, 앞 앱 복원 확인에서 "사용자가 쓰던 앞 앱" 역할을 한다. 픽스처의 "Come forward" 버튼은 `NSApp.activate(ignoringOtherApps: true)`를 불러 스스로 앞으로 나오는 앱을 흉내 낸다. 라이브 테스트의 앞 앱 확인은 `TEST_RUNNER_PICKY_LIVE_FIXTURE_IN_FRONT=1`(셸이 픽스처를 먼저 앞으로 올린 뒤)과 `TEST_RUNNER_PICKY_LIVE_HOLDER=day.picky.devctl.holder`로 켠다. 테스트마다 새 픽스처를 띄운다(이름 칸에 값이 남아 있으면 `Name`으로 못 찾는다).

`build-fixture-app.sh`는 `EditProbe.app`(번들 ID `day.picky.devctl.editprobe`, `edit-probe-app.swift`)도 만든다. 입력칸이 받은 편집 콜백, 명령(`insertTab:` 등), 입력칸 액션, 기본 버튼, 키 창 변화를 한 줄씩 출력하는 앱이다. 엔진의 `set_value`·`type_text`·키 입력을 "엔진이 뭐라고 답했나"가 아니라 "앱이 무엇을 봤나"로 판정할 때 쓴다. 인자는 파일 머리 주석에 있다.

`build-fixture-app.sh`는 `PanelProbe.app`(번들 ID `day.picky.devctl.panelprobe`, `panel-probe-app.swift`)도 만든다. 샌드박스로 서명한 채팅 창 흉내 앱으로, Attach 버튼이 팝업 메뉴를 별도 창으로 열고(텔레그램의 첨부 메뉴처럼), File 항목이 Open 패널을 시트로 띄우며, Show Alert가 앱 모달 알림을, Attach Menu가 NSMenu를 띄운다. 일이 생길 때마다 한 줄씩 출력한다. 창을 화면에 띄우므로 VM에서만 쓴다. `PickyDeviceControlLiveTests.attachesAFileThroughAPopupMenuAndAnOpenPanelThroughARealDaemon`이 이 앱을 조작한다(`PICKY_LIVE_CUA_SOCKET`, 사이드바 장소 아래의 파일 `PICKY_LIVE_PANEL_FILE`). 패널 탐색은 Picky가 직접 손쉬운 사용으로 하므로 테스트 호스트(빌드한 `Picky.app`)에도 손쉬운 사용 권한이 있어야 한다. 2026-12-16에는 `scripts/vm-ui-gate`의 골든 VM을 복제해, 권한을 받은 작은 호스트 앱이 엔진을 자식으로 띄우게 하고 `build-for-testing` 산출물을 `test-without-building`으로 돌렸다.

`event-probe [초] [--synthetic-only]`(`event-probe.swift`)는 `keyDown`·`leftMouseDown` 전역 모니터를 달고 이벤트마다 `eventSourceStateID`, `eventSourceUnixProcessID`, `PickyDeviceControlInterventionPolicy.Origin.classify`의 답을 JSON 한 줄로 낸다. 전역 모니터는 다른 앱이 받는 이벤트만 보므로 픽스처를 앞에 두고 쓴다. `--synthetic-only`를 주면 하드웨어로 분류된 이벤트(사용자의 실제 타이핑과 클릭)는 개수만 세고 키 코드나 위치를 읽지 않는다. 사용자가 Mac을 쓰는 중에 돌릴 때는 이 옵션을 쓴다.

`focus-probe <pid>`(`focus-probe.swift`)는 읽기 전용이다. 그 앱에서 손쉬운 사용이 보고하는 키 창·주 창, 포커스된 요소의 역할·값·선택 범위, 앱 활성 여부, 사용자가 고른 입력 소스를 JSON 한 줄로 낸다.

사용자 앱에는 `ax-snapshot`만 쓰고, `ax-act`는 픽스처나 임시 프로필 브라우저에만 쓴다.

## 엔진 버전을 올리기 전 비교 (`docs/device-control-design.md` 8.7절)

`scripts/fetch-cua-driver.sh`의 버전을 바꾸기 전에, 지금 버전과 새 버전을 같은 시나리오로 돌려 달라진 점을 본다. Picky가 띄운 셸에서 실행한다.

```bash
tools/ax-control-poc/build-fixture-app.sh                          # /tmp/axpoc에 Fixture, Holder, EditProbe
# 새 릴리스 tarball을 받아 checksums.txt와 SHA-256을 대조하고 cua-driver만 푼다.
# 지금 버전은 scripts/fetch-cua-driver.sh가 build/cache/cua-driver/<버전>/에 받아 둔다.
tools/ax-control-poc/engine-check.py run old build/cache/cua-driver/<지금 버전>/cua-driver
tools/ax-control-poc/engine-check.py run new <새 cua-driver>
tools/ax-control-poc/engine-check.py compare old new
tools/ax-control-poc/live-engine-tests.sh old build/cache/cua-driver/<지금 버전>/cua-driver
tools/ax-control-poc/live-engine-tests.sh new <새 cua-driver> --no-build
```

- `engine-check.py run <이름> <cua-driver> [--scenario <이름>] [--post-action-wait none]`: 데몬을 `PickyCuaDriverLaunchPlan`과 같은 인자·환경 변수로 띄우고, 실행기와 같은 요청(호출마다 새 연결, 같은 세션 이름, `<snapshot_id>:<row>` 토큰)을 보낸다. 단계마다 엔진의 답(거절 코드, `effect`, 경로, `committed`), 앱이 본 것, 대상의 값, 앱의 키 창, 맨 앞 앱, 입력 소스를 `/tmp/cuapoc/engine-check-<이름>-<시나리오>.json`에 남긴다. 전체 시나리오는 3분가량 걸린다.
- `--post-action-wait none`은 입력 호출(click, set_value, type_text, press_key, hotkey, scroll)마다 `post_action_wait: "none"`을 보낸다. 실행기는 0.77.0부터 이 가운데 set_value, type_text, scroll에 이 인자를 보내므로, 엔진을 올릴 때는 이 옵션을 준 실행도 같이 비교한다.
- 시나리오: `fixture`(픽스처의 네이티브·WKWebView 조작, 거절 코드, 창 트리 모양, 엔진이 쉬는 동안 여는 것과 종료), `fields`(입력칸에 `set_value`·`type_text`), `edges`(줄바꿈·탭이 든 값, 편집할 수 없는 칸, 도구 호출 닫는 태그로 끝나는 글, 전역 이벤트 모니터가 엔진의 키를 보는지), `keys`(창이 둘인 앱에서 포커스가 일반 뷰에 있을 때의 키), `minimized`, `hidden`, `dialog`(자기 창을 닫는 버튼), `long`(긴 값에 걸리는 시간. 실행기는 호출 하나에 30초를 준다).
- `engine-check.py compare <이름>...`: 단계별로 나란히 놓고, 답·앱이 본 것·값·키 창이 다른 줄에 표시한다. 창 트리(`elements` 키, `tree_markdown`)와 목록 항목 키도 대조한다.
- `live-engine-tests.sh <이름> <cua-driver> [--front | --front-operate] [--no-build]`: `PickyDeviceControlLiveTests`를 그 바이너리로 돌린다. 기본은 엔진 프로세스 테스트와 백그라운드 조작 테스트이고, 단계별 판정을 출력한다. `--front`는 테스트 앱을 맨 앞에 두는 두 테스트도 돌린다. 1분가량 키보드 포커스가 테스트 앱으로 가므로 사용자에게 먼저 알리고, 끝나면 원래 앞 앱을 되돌린다. `--front-operate`는 둘 중 앞 앱 조작만 돌린다(20초가량). 엔진 바이너리는 작업 폴더로 복사해서 쓴다. 테스트 호스트가 `~/Documents` 안의 파일을 실행하면 macOS가 사용자에게 문서 폴더 접근을 묻기 때문이다.

호스트 데스크톱에서는 돌리지 않는다. 테스트 앱이 키보드 포커스를 가져갈 수 있다. 2026-12-19(0.73.0 → 0.77.0)에는 `scripts/vm-ui-gate`의 골든 VM을 복제해 돌렸다. 복제본의 시스템 설정에서 `/usr/libexec/sshd-keygen-wrapper`에 손쉬운 사용과 화면 기록을 허용하면 SSH로 띄운 셸과 엔진이 권한을 갖는다(`tart run --vnc-experimental`로 게스트 화면을 눌렀다. SIP 때문에 `TCC.db`에 직접 쓸 수는 없다). 화면 기록이 없으면 창 제목이 비어 시나리오가 창을 찾지 못한다. 사용자 앞 앱 역할로 `Holder.app`을 먼저 맨 앞에 둔다. `live-engine-tests.sh` 대신 호스트에서 `build-for-testing`한 산출물을 게스트에 옮겨 `test-without-building -xctestrun`으로 `PickyDeviceControlLiveTests`를 돌렸다. 2026-12-22(0.77.0 → 0.84.0)에는 VM을 `CI=1 tart run --vnc-experimental`로 띄우고 엔진의 `cua-driver permissions vnc`로 게스트 화면을 눌러 같은 권한을 줬다(호스트 화면을 쓰지 않는다). VM에는 사용자의 앞 앱이 없으니 배경 조작 라이브 테스트도 Holder를 맨 앞에 둔 채 돌린다(`live-engine-tests.sh`는 Holder가 떠 있으면 멈추므로 그 검사에서 Holder를 빼고 썼다). 픽스처가 맨 앞이면 팝업이 메뉴를 열고, `invoke_menu` 바로 뒤에는 메뉴 막대의 메뉴가 아직 닫히는 중이라 팝업 단계가 거절된다. 자세한 결과와 주의점은 design 8.7에 있다.

주의할 것:

- 테스트 앱은 모두 `open -g`로 띄운다. 시나리오는 앱이 맨 앞에 뜬 채로 시작하면 멈추고, 같은 앱이 이미 떠 있어도 멈춘다.
- `press_key`·`hotkey`로 들어가는 글자는 그 순간 사용자가 고른 입력 소스를 따른다(두벌식이면 `a`가 `ㅁ`). 두 실행의 값이 그것만 다르면 엔진 차이가 아니다. 단계마다 입력 소스가 기록된다.
- 앱의 키 창은 실행마다 다르게 시작할 수 있고, 키로 가는 동작(페이지 스크롤, 메뉴)은 키 창에 따라 답이 달라진다. `compare`가 키 창 차이를 같이 보여 주니, 답이 다를 때 먼저 그것을 본다.
- 앞 앱 되돌리기 테스트(`putsTheHolderBackAfterTheFixtureComesForward`)는 2026-12-04 기준으로 엔진 버전과 상관없이 실패한다(픽스처의 "Come forward"를 눌러도 맨 앞으로 나오지 않는다). 고치기 전까지는 두 버전의 결과가 같은지만 본다.
- 끝나면 남은 프로세스가 없는지 보고(`pgrep -lf 'axpoc|cua-driver serve'`), `/tmp/axpoc`를 지우기 전에 LaunchServices 등록을 풀어 준다: `lsregister -u -R /private/tmp/axpoc`. `open`으로 띄운 앱은 등록이 남는다.

## Cua Driver 처음 비교 (`docs/device-control-plan.md` 2.6절)

엔진을 고를 때 쓴 최초의 비교다. 엔진 버전을 올릴 때는 위의 `engine-check.py`를 쓴다.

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
