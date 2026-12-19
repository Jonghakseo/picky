# Picky 기기 제어(AX) 계획

_상태: 계획, AX PoC, 외부 사례 조사(Peekaboo 실측 포함), Cua Driver 비교 실측 완료, 제품 구현 전 · 작성일: 2026-10-21 · 갱신: 2026-10-25_

에이전트가 사용자의 Mac 앱을 직접 조작하는 기능의 계획이다. 화면에 그리는 오버레이 DSL과 비슷한
모양의 전용 DSL로 동작을 적고, 전용 도구 하나가 실행한다. 기본 원칙은 **사용자의 커서와 포커스를
빼앗지 않는 것**이고, 그래서 macOS 접근성(AX) API로 요소를 직접 누르고 값을 넣는다. 피키 마스코트가
대상 요소로 날아가 누르는 모습을 보여 줘서 지금 무엇을 하는지 드러낸다.

[로컬 컴퓨터 설계](./picky-local-computer-design.md)의 "내 Mac 직접 제어" 경로를 구체화한 문서다.
격리된 Linux 데스크톱 안은 그 문서가 맡는다.

## 1. 결정

| # | 결정 | 이유 |
|---|---|---|
| 1 | 응답 본문 태그가 아니라 실행 결과가 돌아오는 경로로 실행한다. 표면은 도구(`device_control`), `picky device` CLI·스킬, 저장된 자동화로 나뉘고 모두 같은 실행기와 엔진을 쓴다([설계](./device-control-design.md) 2절) | 결과(성공·실패·시간 초과·실패 시점 스냅샷)가 모델에게 돌아가야 다음 행동을 고칠 수 있다. 스트리밍 중 반쯤 파싱된 태그가 실행되면 안 되고, 승인 카드와 중단이 붙어야 한다. 다른 Pickle과 스크립트도 같은 안전 규칙 아래 써야 한다 |
| 2 | 대상은 AX 요소로 지정하고, 좌표 클릭은 기본 경로에서 뺀다 | 좌표 클릭은 실제 커서를 움직인다. AX 요소 지정은 해상도, 스크롤, 창 위치가 바뀌어도 같은 요소를 찾는다 |
| 3 | 커서·포커스를 빼앗아야 하면: 최근 30초간 사용자 입력(HID 입력, 앱 전환)이 없으면 묻지 않고 가져가고, 있으면 묻는다 | 자리를 비운 사용자에게는 기다림이 없고, 쓰고 있는 사용자에게는 예고 없는 탈취가 없다 |
| 4 | 묻는 카드는 잠시 손을 떼 달라는 안내를 함께 보여 준다. 승인 뒤에도 사용자 입력이 잠깐 멈출 때 시작한다 | 승인 직후 사용자 손이 아직 마우스 위에 있으면 입력이 섞인다 |
| 5 | 사용자 입력에 따른 중단은 조작 방식마다 다르다. 커서·포커스를 가져간 동안에는 어떤 입력이든 그 자리에서 멈추고 제어를 돌려준다. 백그라운드 조작은 다른 앱의 입력에는 계속하고, 사용자가 조작 중인 앱을 앞으로 가져오면 진행 중인 동작을 끝낸 뒤 멈추며, 조작 중인 창을 클릭하거나 그 창에 입력하면 바로 멈춘다(7절 9번). 어느 경우든 입력을 뒤로 미뤄 두었다가 실행하지 않는다 | 사용자가 언제든 이긴다. 로컬 컴퓨터 설계 3절의 "사람 hold 중 봇 입력 거부"와 같은 원칙이다. 백그라운드 키 입력은 그 앱의 키보드 포커스를 따라가므로, 사용자가 같은 창을 쓰기 시작하면 글자가 섞이고 스냅샷이 낡는다. macos-harness도 사용자가 에이전트가 쓰는 앱을 건드리면 멈춘다 |
| 5a | (2026-10-25 수정) 결정 5의 백그라운드 규칙 중 "조작 중인 앱을 앞으로 가져오면 멈춘다"는 뺀다. 맨 앞의 앱도 조작하고, 멈추는 신호는 사용자의 실제 클릭·키 입력(하드웨어 이벤트)뿐이다. 시간 기준 판정은 쓰지 않는다([설계](./device-control-design.md) 8.5절) | 앱이 스스로 앞으로 오는 경우(대화창 열기)를 사용자 전환과 구분할 수 없어 실행이 멈췄고, 이어진 요청은 맨 앞이라는 이유로 거절됐다 |
| 6 | 기기 제어 중에는 커서 표시 설정과 무관하게 피키 마스코트와 "조작 중" 표시를 띄운다 | 보이지 않는 조작은 허용하지 않는다. 커서를 꺼 둔 사용자도 무엇이 움직이는지 알아야 한다 |
| 7 | 실행 주체는 Swift 앱이다. agentd 도구는 앱에 요청을 보내고 결과를 받는다 | 손쉬운 사용(TCC) 권한, 마스코트 애니메이션, HUD 승인 카드가 모두 앱에 있다. 포인터 오버레이 요청과 같은 방향이다 |
| 8 | 원격(PWA) 경로에서 시작한 세션은 이 도구를 쓸 수 없다 | `AGENTS.md`의 원격 규칙: 원격 동작은 데스크톱 입력·커서 표현·권한 창을 일으키지 않는다 |
| 9 | 동의는 두 축으로 나눈다. "내 Mac을 조작해도 되나"는 턴 단위 승인(설정에서 항상 허용 가능), "내 커서를 가져가도 되나"는 결정 3의 30초 규칙이다. 관찰(SNAPSHOT, WAIT_FOR, READ)은 승인 없이 된다 | 백그라운드 AX 조작은 포커스를 뺏지 않지만 사용자 데이터는 바꾼다. Clicky와 Codex 모두 앱 조작 자체에 승인을 받는다(3.3절) |
| 10 | 승인 전 입력 거부는 프롬프트가 아니라 앱의 실행기가 강제한다 | 모델 지시만으로는 막을 수 없다. Clicky는 드라이버 정책 파일을 다시 쓰고 데몬을 재시작해서 막는다 |
| 11 | 브라우저 작업은 Chromium 계열이면 Cua 브라우저 도구(CDP)로 한다. 기본은 Cua가 띄우는 격리 프로필이고(로그인 없음), 사용자의 로그인된 프로필은 명시적 승인 뒤에만 붙는다. 사용자 탭은 명시적으로 지시받았을 때만 쓴다. 주소창·탭 전환 단축키는 실행기가 거부한다 | 백그라운드로 보낸 탭 전환 단축키도 사용자 눈앞의 탭을 바꾼다. Chrome 웹 요소에 AX 클릭은 효과가 없었고 CDP 경로는 모두 적용됐다(2.6절). 로그인 프로필 연결은 Chrome 원격 디버깅을 켜는 화면 변화가 따른다 |
| 12 | 안내 모드: 피키가 대상 위에 `TARGET`을 띄우고 사용자가 직접 누르면 화면을 다시 읽어 다음 단계를 보여 준다. 사용자가 방법을 물을 때, 커서를 가져갈 수 없을 때("위치만 보여 주기"), 캔버스처럼 조작할 수 없는 화면일 때 쓴다. 문법과 진행 규칙은 [설계](./device-control-design.md) 4.9절 | 커서를 뺏지 않는 원칙에 가장 잘 맞는다. 화면 그리기 DSL에 붙는 기능이라 기기 제어보다 먼저 만들 수 있다 |
| 13 | 실행 엔진은 Cua Driver를 앱에 임베드한다. 2026-10-24 실측(2.6절)에서 네이티브, WKWebView, Chrome(CDP) 조작이 맨 앞 앱과 커서를 건드리지 않고 적용됐다. 텔레메트리는 소스상 모든 전송이 끔 설정으로 막히므로(2.6절 5번), Picky가 띄우는 모든 Cua 프로세스에 끔 설정을 강제하는 조건으로 쓴다. DSL, 동의·빼앗기 정책, 마스코트 연출, 승인 UX는 Picky가 소유한다 | Chromium 백그라운드 클릭, 가려진 Electron 트리, 다른 Space 창은 비공개 SPI가 필요하다. 직접 구현하면 같은 SPI를 다시 파야 한다. Clicky가 같은 임베드 방식으로 출시했다(3.3절) |
| 14 | Cua Driver를 Picky 실행기가 감싸고, 실행기가 7절의 계약(스냅샷 영수증, 결과 봉투, 키보드 포커스 확인, 세션 권한 고정, 모호하면 거부)을 강제한다. 모델은 Cua를 직접 호출하지 않는다 | Cua는 조작 수단이고 안전 규칙의 주인은 Picky여야 한다. 이 규칙들은 Peekaboo 4.3이 가장 엄격하게 구현해 두었다(3.4절). Cua 정책 파일은 실행기 아래의 두 번째 잠금으로 쓴다 |
| 15 | Peekaboo는 제품 의존성으로 쓰지 않고, 개발 중 실행기 결과를 교차 확인하는 기준 도구로 쓴다 | SPM 라이브러리가 `swift-tools-version: 6.2`라 Picky의 Xcode 16.3(Swift 6.1)으로 빌드할 수 없다. CLI는 Homebrew 설치와 별도 권한 승인이 필요해서 추가 설치 없는 제품 원칙과 맞지 않는다 |

## 2. PoC 결과 (2026-10-21)

도구: [`tools/ax-control-poc/`](../tools/ax-control-poc/README.md). 실행 중인 Picky.app의 agentd 아래에서
돌렸고, 프로세스는 손쉬운 사용 권한을 이어받았다(`AXIsProcessTrusted() == true`).

### 2.1 스냅샷: 실제 앱 읽기 전용 측정

| 앱 | 노드 | 걸린 시간 | 누를 수 있는 요소 중 라벨 있음 | 텍스트 입력 | 압축 후 크기 |
|---|---|---|---|---|---|
| Finder | 435 | 377ms | 145개 중 118개 | 22/22 쓰기 가능 | 약 4.8k 토큰 |
| Chrome (창 3개, 탭 4개) | 1865 | 276ms | 1157개 중 805개 | 5/5 | 약 12.5k 토큰 |
| Slack (Electron) | 785 | 68ms | 767개 중 481개 | 3/3 | 약 6.6k 토큰 |
| Discord (Electron) | 1294 | 122ms | 899개 중 484개 | 1/1 | 약 9.2k 토큰 |

"압축 후"는 라벨 없는 Group·Image·ScrollArea 줄과 좌표를 뺀 결과다. 제품에서는 대상 창 하나와
보이는 영역으로 범위를 줄이면 더 작아진다. Chrome 웹 트리에는 DOM `id`(`#email`)와
`<label>`에서 온 이름이 그대로 들어와서, `role` + 이름 + `id`로 요소를 고르기에 충분했다.

### 2.2 제어: 비활성 픽스처 앱 (네이티브 + WKWebView) 과 임시 프로필 Chrome

| 동작 | 네이티브 AppKit | WKWebView (비활성) | Chrome 웹 |
|---|---|---|---|
| 버튼·링크·div `role=button` `AXPress` | 됨 | 됨 | 됨 |
| 체크박스 `AXPress` | 됨 | 됨 | 됨 |
| select / 팝업: 팝업 `AXPress` 후 메뉴 항목 `AXPress` | 됨 | 됨 | 됨 |
| 텍스트 `AXValue` 쓰기 | 됨 (한글 포함) | **성공 코드만 오고 값 안 바뀜** | 확인 안 함 |
| 텍스트 `AXSelectedText` 쓰기 | 됨 | **성공 코드만 오고 값 안 바뀜** | **값 안 바뀜** |
| `AXFocused` 후 `CGEvent.postToPid` 유니코드 키 | 안 들어감 | 됨 (한글 포함) | 됨 (그 순간 Chrome이 맨 앞이었음) |
| 메뉴 막대 경로 `AXPress` | 됨 | - | - |
| 페이지 전환 뒤 요소 대기(폴링 100ms) | - | 약 1.0초에 찾음 | 약 0.95초에 찾음 |

모든 AX 동작에서 맨 앞 앱과 마우스 위치가 바뀌지 않았다. 동작 하나에 1~150ms가 걸렸다.

### 2.3 유휴 감지 신호

- `CGEventSource.secondsSinceLastEventType(.hidSystemState, anyInput)`는 사용자의 실제 마우스·키 입력에 0으로 돌아가고, AX 동작에는 영향받지 않았다.
- `postToPid` 키 입력은 깨끗한 조건 4번 중 3번 리셋하지 않았다. 나머지 1번은 사용자 입력과 겹친 것으로 보이지만 확정하지 못했다. 제품은 피키가 보낸 입력 시각을 따로 기록해서 그 직후 리셋을 사용자 입력으로 세지 않는다.
- `.combinedSessionState` 값은 HID 값보다 크게 나와 판단 근거로 쓰지 않는다.
- 앱 전환은 `NSWorkspace.didActivateApplicationNotification`으로 받는다. 피키가 일으킨 활성화는 제외한다.

### 2.4 알게 된 제약

1. **공개 AX API(`kAXWindowsAttribute`)는 현재 Space의 창(과 최소화된 창)만 돌려준다.** 다른 Space에 있던 Telegram, Zed, KakaoTalk, 캘린더, TextEdit, Safari는 창이 0개로 나왔다. 숨긴 앱도 창이 보이지 않는다. 다만 Cua Driver는 AppKit 창을 CGWindowID로 찾아 AX 요소를 복구해서 Space 전환 없이 조작한다(SwiftUI 창은 불가, 3.2절). 공개 API만 쓰면 이런 대상에 "빼앗기" 경로(Space 전환, 숨김 해제)가 필요하다.
2. **실패를 성공 코드로 돌려주는 경우가 있다.** WKWebView 텍스트 쓰기가 그랬다. 모든 동작은 실행 뒤 값을 다시 읽어 확인한다.
3. **팝업 `AXPress`는 실제 메뉴를 화면에 연다.** 백그라운드 앱도 메뉴 추적 상태에 들어간다. 항목을 바로 고르거나, 못 찾으면 `AXCancel`로 닫는다. select는 한 프리미티브로 묶는다.
4. **Chrome 웹 액션은 접근성 모드에 따라 달라진다.** 사용자 Chrome은 처음부터 웹 트리를 보였지만 웹 요소에 `AXShowMenu`만 나열됐다. 새로 띄운 Chrome은 `AXEnhancedUserInterface`를 켜고 1초 넘게 지나야 웹 트리가 생겼고, 그 뒤에는 `AXPress`가 나열되고 동작했다. 이 플래그는 창 관리 도구(Rectangle 등)의 창 이동과 충돌한다고 알려져 있으니, 켤 때는 필요한 동안만 켜고 원래 값으로 되돌린다.
5. **텍스트 입력은 대상마다 길이 다르다.** 네이티브는 `AXValue`, 웹은 포커스 후 `postToPid` 키가 통했다. 백그라운드 네이티브 입력칸에는 `postToPid`가 들어가지 않았다.
6. **앱을 새로 띄우면 포커스를 가져간다.** `open -g`로도 새 Chrome이 맨 앞이 됐다. OPEN은 빼앗기 정책을 거친다.

### 2.5 확인하지 못한 것

- 비활성 Chrome 웹 입력칸에 대한 `postToPid` (실험 중 테스트 창이 닫혀 중단)
- Qt(Telegram), 자체 렌더러(Zed), KakaoTalk, Safari, Numbers 같은 iWork 앱의 트리 품질 (측정 당시 다른 Space)
- Electron 앱의 `AXManualAccessibility` 효과 (Slack·Discord는 플래그 없이도 웹 트리와 `AXPress`가 나왔다)
- 스크롤 영역 밖 요소에 대한 `AXScrollToVisible`
- 보안 입력칸(비밀번호), 시스템 설정, 권한 대화상자의 거부 동작

### 2.6 Cua Driver 0.38.0 비교 실측 (2026-10-24)

`cua-driver-rs-v0.38.0` darwin-arm64 릴리스를 `/tmp`에 받아(SHA-256이 릴리스 `checksums.txt`와 일치)
`CuaDriver.app`은 실행하지 않고 CLI만 썼다. 데몬은 `serve --embedded --socket <비공개 경로> --no-overlay`로
띄웠고 `check_permissions`가 `attribution: host`, 손쉬운 사용·화면 기록 허용을 돌려줬다. Picky 아래에서 띄운
자식 프로세스가 Picky의 권한을 그대로 이어받는다는 뜻이다. 하네스는
[`tools/ax-control-poc/cua-compare.py`](../tools/ax-control-poc/cua-compare.py)이고, 단계마다 픽스처 상태줄이나
탭 제목이 실제로 바뀌었는지와 맨 앞 앱·커서를 확인했다. 측정 중 사용자가 Mac을 쓰고 있었으므로 HID 유휴 시간으로
사용자 입력이 섞인 단계를 따로 표시했다.

| 동작 | 네이티브 AppKit | WKWebView | Chrome AX 경로 | Chrome 브라우저 도구(CDP) |
|---|---|---|---|---|
| 버튼·div 버튼 클릭 | 적용, `unverifiable` | 적용, `unverifiable` | **적용 안 됨**(대상 못 찾음 또는 `suspected_noop`) | 적용, `unverifiable` |
| 체크박스 클릭 | 적용 | 적용 | **`suspected_noop`** | 적용 |
| 텍스트 `set_value` | 적용, `confirmed` | **적용 안 됨**, `unverifiable` | 적용, `unverifiable` | - |
| 텍스트 `type_text` 한글 | 적용, `confirmed` | 적용(합성 키 이벤트) | 적용(합성 키 이벤트) | `browser_type` 적용 |
| select | `set_value Pro` 적용 | **실패**(옵션 노출 안 됨) | `set_value` 적용, `click`은 거부(`select_menu_would_raise_window`) | `browser_select` 적용 |
| 메뉴 경로 `invoke_menu` | 적용 | - | - | - |
| 링크 이동 뒤 제목 대기 | - | - | 7초 안에 못 찾음 | 1.7초에 찾음(페이지 타이머 1.2초 포함) |
| 숨긴 앱 버튼 클릭 | 2번 중 1번만 적용, 앱은 숨김 유지 | - | - | - |

- 맨 앞 앱은 모든 조작 단계에서 그대로였다. 커서가 바뀐 단계는 모두 사용자 입력이 섞인 단계였다.
- `launch_app`(새 Chrome 인스턴스)은 `self_activation_suppressed: true`를 돌려줬지만, 맨 앞 앱이 바뀌었는지는 사용자 입력과 겹쳐 판정하지 못했다. `browser_prepare`로 띄운 격리 Chrome은 `side_effects.foregrounded_window: false`를 포함한 부작용 목록을 함께 돌려줬다.
- 시간: 창 스냅샷 80~130ms(요소 수십 개 기준), AX 조작 호출 0.4~0.75초(조작 뒤 새 창을 300ms 지켜보는 대기 포함), 합성 키 입력 0.75~1.35초, `browser_navigate` 0.17초.
- 사용자 Chrome의 `AXEnhancedUserInterface`는 건드리지 않았다. Cua는 자기가 띄운 테스트 Chrome에만 켰다.

알게 된 것:

1. **WKWebView 첫 스냅샷이 비어 있다.** 픽스처를 띄운 직후 첫 `get_window_state`에는 웹 영역이 없었고 두 번째 읽기부터 나왔다. 대상이 없으면 한 번 더 읽는 규칙이 필요하다.
2. **토큰은 세션에 묶이고, 조작 뒤에도 재사용된다.** `cua call`은 호출마다 일회용 세션이라 `session` 이름을 고정해야 이전 스냅샷 토큰이 통한다. 같은 토큰으로 두 번째 조작을 해도 거부하지 않았다. 7절 1번의 1회용 영수증은 실행기가 직접 강제해야 한다.
3. **대상 앱이 자기를 활성 앱으로 여긴다.** 조작마다 픽스처의 `NSApp.isActive`가 `true`로 바뀌었다(창을 올리지 않고 입력 라우팅만 바꾸는 기법). 사용자의 맨 앞 앱은 그대로였다. 활성 여부에 따라 동작이 달라지는 앱에서는 부작용이 있을 수 있다.
4. **팝업 select 중 들어간 `ㅗ`.** 네이티브 select를 `set_value`로 바꾸는 단계에서 픽스처 입력칸에 하네스가 넣지 않은 `ㅗ`가 들어갔다. 사용자는 그때 포커스가 잡힌 상태에서 직접 눌렀을 것이라고 확인했다. 누출로 보지 않지만, 팝업을 여는 조작은 실제 메뉴를 화면에 띄우므로 사용자가 쓰는 중에는 피하는 편이 안전하다. 그래서 팝업을 여는 네이티브 경로는 4절의 빼앗기 규칙(최근 30초 입력 없음)을 거치게 둔다.
5. **텔레메트리는 끄면 보내지 않지만, 프로세스마다 꺼야 한다.** `cua-driver-rs-v0.38.0` 태그(`85e2b13`)의 `libs/cua-driver/rust/crates/cua-driver/src/telemetry.rs` 기준이다.
   - 전송 대상은 PostHog(`https://eu.i.posthog.com/capture/`) 하나이고, 모든 전송 함수(설치 등록, 릴리스 설치, CLI 완료, MCP 세션·도구 완료, 권한 화면, 업데이트 이벤트)가 먼저 `is_enabled()`를 확인한다.
   - `is_enabled()`의 우선순위는 `DO_NOT_TRACK`(비어 있지 않고 `0`/`false`가 아니면 끔) → `CUA_DRIVER_RS_TELEMETRY_ENABLED` → `CUA_TELEMETRY_ENABLED` → `CUA_TELEMETRY` → `~/.cua/config.toml`의 `[telemetry] enabled = "off"` → 텔레메트리 홈의 `config.json`(`telemetry disable`이 씀) → 기본값 켬이다.
   - 페이로드는 이벤트 이름, 무작위 설치 ID, 제품 버전, OS 종류·주 버전, 아키텍처, 전송 방식, 그리고 CLI 이벤트면 명령·도구 이름·성공 여부·시간 구간이다. 화면, 앱 이름, 입력 텍스트는 없고 `$geoip_disable: true`다.
   - 업데이트 확인(GitHub 릴리스 조회)은 `CUA_DRIVER_RS_UPDATE_CHECK=false`로 따로 끈다. 소스에 그 밖의 외부 주소는 설치 스크립트, 확장·스킬 다운로드처럼 명시적인 명령에서만 쓰인다.
   - **이번 PoC는 실제로 전송했다.** 끔 변수를 데몬에만 줬고, 직접 실행한 `cua-driver --version`, `describe`, `call`과 하네스의 `call`에는 주지 않았다. 설치 기록 파일은 전송 성공 뒤에만 써지므로(`capture_install_locked`), 설치 등록과 릴리스 설치 이벤트가 나갔고 CLI 호출마다 완료 이벤트도 나갔을 것이다. 이후 `cua-driver telemetry disable`로 영구히 끄고 `reset-id`로 로컬 ID를 지웠다. 하네스는 모든 호출에 끔 변수를 넘기도록 고쳤다.
   - 제품 조건은 7절 8번에 둔다. Picky가 띄우는 모든 Cua 프로세스에 `DO_NOT_TRACK=1`과 끔 변수를 주고, `CUA_DRIVER_TELEMETRY_HOME`을 Picky 앱 지원 폴더로 옮겨 그 안에 `telemetry disable` 설정을 미리 써 둔다. 통합 테스트에서 외부 연결이 없는지 한 번 관찰한다.
6. **Cua가 남기는 파일.** `~/.cua-driver`, `~/Library/Caches/CuaDriver/BrowserProfiles`, `~/Library/Application Support/CuaDriver/BrowserProfiles`가 생겼다. 제품에서는 텔레메트리 홈과 브라우저 프로필 위치를 Picky 앱 지원 폴더 아래로 옮길 수 있는지 확인한다.

## 3. 외부 사례 조사 (2026-10-21)

### 3.1 지형도

| 계열 | 대표 | 방식 | 이 계획과의 관련 |
|---|---|---|---|
| 모델 쪽 API | Anthropic computer tool, OpenAI computer tool, Gemini Computer Use | 스크린샷과 좌표 액션. 실행은 각 하네스가 한다. Gemini는 좌표를 0~999로 정규화한다 | 낮다. 좌표 기반이라 커서를 빼앗는 경로가 기본이다 |
| macOS 백그라운드 드라이버 | Codex Computer Use(비공개), [Cua Driver][cua-how](MIT), [macos-harness][harness](MIT), [Open Claudex][claudex](MIT, Swift), [macos-computer-use-kit][kit](MIT) | AX 우선, 안 되면 대상 프로세스에 이벤트 직접 전달, 전용 가상 커서 | 높다. 이 계획과 같은 구조다 |
| 요소 ref 기반 브라우저 | [Playwright MCP][pw], Stagehand | 접근성 스냅샷에 `ref`를 붙이고 그 ref로 액션 | `SNAPSHOT`과 `ref=` 설계의 원형이다 |
| 비전 중심 에이전트 | UI-TARS-desktop, Agent S3, OmniParser V2, Windows용 UFO² | 화면 이해 모델이나 스크린샷 파서 | AX가 비어 있는 화면(캔버스, 게임, 원격 데스크톱)의 대비책 정도다 |
| 커서 곁 버디 | Clicky(공개 저장소 MIT, 이후 버전 비공개) | 커서 옆 캐릭터가 화면을 보고 가리키며, 최신 버전은 Cua Driver로 조작까지 한다 | 제품 모양이 같다. 3.3절 |
| 범용 macOS 자동화 | Peekaboo, AXorcist(Swift AX 래퍼) | 캡처, AX, 입력. 기본이 포그라운드다 | 커서를 빼앗지 않는 원칙과 맞지 않는다 |

### 3.2 백그라운드 드라이버들의 공통 기법

1. **동작 사다리.** Cua Driver 기준으로 ① AX 요소 액션 → ② 같은 창에 좌표 이벤트를 백그라운드 전달 → ③ 브라우저면 CDP로 DOM 조작 → ④ 포그라운드로 실행하고 이전 앱 복원. ④번이 이 문서의 빼앗기 정책 자리다. [cua-how]
2. **결과 등급.** Cua는 `confirmed / unverifiable / suspected_noop / partial / refused`와 다음 단계 추천(`escalation`)을 돌려준다. "Electron, Catalyst, 웹 콘텐츠는 적용하지 않은 쓰기를 성공으로 돌려준다"고 문서에 적혀 있고, 2.4절 2번의 WKWebView 결과와 같다. macos-computer-use-kit도 `action_sent`와 `verified`를 나눈다.
3. **다시 읽을 때 diff만 반환.** macos-harness와 macos-computer-use-kit 모두 두 번째 스냅샷부터 바뀐 부분만 보낸다. 2.1절의 Chrome 스냅샷이 약 12.5k 토큰이라 필요하다.
4. **비공개 SPI.** [cua-blog]
   - `SLEventPostToPid`(SkyLight): Chromium 렌더러가 버리는 백그라운드 클릭을 통과시킨다. 웹의 사용자 제스처 검사는 `(-1,-1)` 미끼 클릭을 먼저 보내 넘긴다.
   - `SLPSPostEventRecordTo`: 창을 올리지 않고 입력 라우팅만 바꾼다(yabai의 focus-without-raise).
   - `_AXObserverAddNotificationAndCheckRemote`: 가려진 Electron 앱의 AX 트리가 멈추지 않게 한다.
   - 다른 Space의 AppKit 창을 CGWindowID로 찾아 AX 요소를 복구한다. 앱의 앞쪽 AX 요소 id 2,000개까지 탐색하고, SwiftUI 창은 트리를 잃는다. [cua-platform]
5. **텍스트 입력.** 네이티브는 `AXValue`, 웹과 Electron은 포커스 후 키 이벤트나 클립보드 붙여넣기(원래 클립보드 복원)를 쓴다. IME가 키 이벤트를 가로채서 한중일 문자는 붙여넣기를 권장한다. [claudex-compat]
6. **사용자 개입 감지.** macos-harness는 사용자가 그 앱을 건드리면 4.75초 멈춘다. Codex의 잠금 상태 사용은 로컬 입력을 감지하면 다시 잠근다. [codex-cu]
7. **안전장치.** Codex는 앱별 승인과 "항상 허용" 목록을 두고, 터미널, 자기 자신, 관리자 인증·권한 창은 조작하지 않는다. macos-computer-use-kit은 비밀번호 관리자, Secure Input 입력칸, 잠금·로그아웃 단축키를 막는다.
8. **가상 커서.** Cua는 커서가 대상까지 가는 데 기본 600ms를 쓰고, 여러 단계를 한 번에 실행할 때는 단계당 120ms로 줄인다. macos-harness는 포인터, 대상 번쩍임, 창 테두리, 일시정지 상태를 나눈다. 에이전트가 찍는 스크린샷에서는 자기 커서를 ScreenCaptureKit 필터로 뺀다.
9. **앱별 요령 파일.** macos-harness는 `instructions/com.tinyspeck.slackmacgap.md`처럼 앱마다 팁 파일을 두고 그 앱을 다룰 때만 모델에게 준다.

### 3.3 Clicky 1.0.50 (로컬 설치본)

소스가 공개되지 않은 버전이라 `/Applications/Clicky.app` 번들 리소스, 설정 파일, 앱 바이너리 문자열로
확인했다. 일부는 문자열에서 추론한 내용이다.

- **임베드 구조.** `Contents/Helpers/cua-driver`(0.21.0)를 앱이 직접 띄운다. 환경 변수는 `CUA_DRIVER_EMBEDDED=1`, `CUA_DRIVER_HOST_BUNDLE_ID`, `CUA_DRIVER_PARENT_LIVENESS_STDIN`, 텔레메트리·업데이트 확인 끔이고, 소켓은 `/tmp/clicky-cua-driver-*`다. 에이전트는 번들된 Codex 런타임이고, 드라이버는 `computer-use` MCP 서버로 붙는다. Cua의 임베드 문서대로 자식 프로세스가 앱의 손쉬운 사용·화면 기록 권한을 이어받는다. [cua-embed]
- **턴 단위 동의.** 관찰 도구는 항상 허용하고, 입력 도구는 사용자가 그 턴을 허락할 때까지 거부한다. 모델이 `<COMPUTER_USE_REQUEST>`에 1인칭 요청 문장을 쓰면 HUD에 Allow / Not now 카드가 뜨고 같은 문장을 음성으로 읽는다. 허락한 턴이 끝나면 다시 읽기 전용이 되고, 설정의 "Always allow computer use"가 켜져 있으면 묻지 않는다.
- **강제 위치.** 앱이 `~/Library/Application Support/Clicky/cua-driver-policy.yaml`(허용 도구 목록)과 `cua-driver-managed-policy.rego`를 다시 쓰고 데몬을 재시작한다. 입력 허용 상태에서도 `click`, `right_click`, `type_text`, `press_key`, `hotkey`, `scroll`은 `delivery_mode: [background]`만 허용해서 포그라운드 조작이 원천적으로 불가능하다. rego는 주소창 단축키와 탭 전환 단축키를 거부한다.
- **브라우저.** 기본 브라우저에 `--new-window`로 자기 창을 열어 작업하고, URL 이동은 `launch_app`으로만 한다. 스크린샷에 페이지가 보이는 것은 사용자 창에서 작업해도 된다는 허락이 아니라고 지시문에 적혀 있다.
- **안내 모드.** `[TARGET:x,y,r:label]`, `[HOVER:x,y,r:label]`을 쓰면 Swift가 그 반경 안의 사용자 클릭이나 호버를 감지하고, 화면을 다시 찍어 다음 단계를 모델에게 묻는다. 최대 라운드, 유휴 시간 초과가 있고, 엉뚱한 곳을 누르면 안내를 조용히 끝낸다. 모델이 생각하는 사이 사용자가 먼저 움직였으면 "새 스크린샷만 믿어라"는 문구를 붙여 다시 묻는다. 그리기 태그로는 `[POINT]`, `[HIGHLIGHT]`, `[SHAPE: line|arrow|circle|curve|polygon]`이 있다.
- **커서.** 설정에 cua-driver 에이전트 커서의 궤적 값(`arc_size 0.25`, `spring 0.72` 등)과 테마 도구가 있다. 조작은 드라이버 커서가 보여 주고 버디 캐릭터는 따로 있는 것으로 보인다(확정 아님). 버디가 직접 날아가서 누르는 연출은 Picky가 차별화할 수 있는 지점이다.

### 3.4 Peekaboo 4.3.0 (로컬 설치본, 2026-10-22 실측)

Homebrew로 설치된 CLI를 PoC 픽스처(비활성 네이티브 창, WKWebView 창)에만 썼다. 사용자 앱은 조작하지 않았다.
권한은 Peekaboo 자체 서명 데몬이 쥐고(화면 기록, 손쉬운 사용, 이벤트 합성), CLI는 소켓으로 데몬에 붙는다.

| 동작 | 결과 | 맨 앞 앱 / 커서 |
|---|---|---|
| `see` (창 단위 AX 스냅샷) | 요소 ID, 역할, 라벨, 좌표, 값 쓰기 가능 여부. 수집 39ms, CLI 왕복 약 0.3초 | 변화 없음 |
| `set-value` 한글 | `confirmed` (값을 다시 읽어 확인) | 변화 없음 |
| `click` 네이티브 버튼·체크박스, WKWebView 버튼 | 실제로 눌렸지만 결과는 `unverifiable`, 다시 관찰하라는 안내(`observe_before_retry`) | 변화 없음 |
| `type "abc한글"` 네이티브 입력칸 | `confirmed`. 2.2절에서 `postToPid`로는 안 됐던 경우다 | 변화 없음 |
| `type` 웹 입력칸 | 거부. 그 앱의 키보드 포커스가 다른 창에 있어 엉뚱한 곳에 입력될 수 있다는 이유 | - |
| `action AXPress` | 거부. 메뉴처럼 화면에 UI를 띄울 수 있으니 `--foreground`가 필요하다는 이유 | - |
| 같은 스냅샷으로 두 번째 조작 | 거부(`SNAPSHOT_STALE`) | - |

가져올 규칙:

1. **스냅샷 영수증.** 조작은 새로 찍은 정확한 창 스냅샷의 ID에 묶이고, 한 번 조작하면 그 스냅샷은 폐기된다. 오래된 화면을 보고 두 번 누르는 사고를 구조로 막는다.
2. **결과 봉투.** 모든 응답이 `outcome`에 `dispatch_state`(보냈는지), `effect`(`confirmed`/`unverifiable`/`refused` 등), `evidence`(`verified_change`/`delivery_accepted`/`request_refused`), `requires_fresh_observation`, `escalation`, `retry_safety`를 담는다. 입력이 반쯤 들어간 뒤의 재시도는 안전하지 않다고 명시한다.
3. **키보드 포커스 확인.** 백그라운드 키 입력은 앱이 가진 키보드 포커스를 따라가므로, 대상 창이 그 포커스를 갖지 않으면 보내지 않는다. 2.2절 PoC가 놓친 위험이다.
4. **화면에 UI를 띄우는 동작 구분.** `AXPress`, `AXShowMenu`처럼 메뉴나 창을 띄울 수 있는 동작은 상태만 바꾸는 동작(`AXIncrement` 등)과 따로 분류한다. 2.4절 3번(팝업이 실제 메뉴를 연다)과 같은 관찰이다.
5. **세션 권한 고정.** 에이전트 세션은 시작할 때 "백그라운드 전용" 권한으로 고정되고, 포그라운드 조작은 사람이 새 세션을 열어야만 가능하다. 넓히려는 요청은 실행 전에 거부된다.
6. **모호하면 거부.** 대상이 여러 개 맞거나, 스냅샷과 창 대상 지정을 섞는 등 해석이 둘이 될 수 있는 요청은 실행하지 않고 고칠 방법(`escalation: correct_request`)을 돌려준다.

제품 의존성으로 쓰지 않는 이유는 결정 15에 있다. 라이브러리 구성(`PeekabooAutomationKit`,
`PeekabooBridge`, MIT)과 Bridge 호스트 구조는 [peekaboo-pkg], [peekaboo-bridge]에 있다.

### 3.5 이 계획에 반영한 것

- 결정 9~15를 추가했다.
- 4절 흐름에 조작 승인과 안내 모드를 넣었다.
- 7절에 실행기 계약을 새로 두고, 6절의 결과 형식을 그쪽으로 옮겼다.
- 피키 마스코트는 에이전트가 찍는 스크린샷에서 빠져야 한다(5절).
- 2.6절 실측 뒤 결정 11, 13을 고치고, 7절에 세션 이름 고정, 1회용 영수증 강제, 팝업 조작 제한, 텔레메트리 차단, 대상별 경로(7.1)를 넣었다.

## 4. 동의와 빼앗기 정책

```mermaid
flowchart TD
  A[입력 동작 실행] --> P{이 턴 조작 승인 또는 항상 허용?}
  P -- 아니오 --> PA[HUD 카드와 음성: 무엇을 할지 묻기]
  PA -- 거절/무응답 --> F[단계 실패로 모델에 보고]
  PA -- 허락 --> B
  P -- 예 --> B{백그라운드로 가능?}
  B -- 예 --> R[실행 후 값 다시 읽기]
  B -- 아니오 --> C{최근 30초 사용자 입력·앱 전환 없음?}
  C -- 예 --> T[제어 가져가기]
  C -- 아니오 --> Q[HUD 카드: 잠깐 써도 될지 또는 위치만 보여 줄지]
  Q -- 써도 됨 --> W[사용자 입력이 잠깐 멈추면 시작] --> T
  Q -- 보여 주기 --> G[TARGET 안내 모드: 사용자가 직접 누름] --> R
  Q -- 거절/무응답 --> F
  T --> U{가져간 동안 사용자 입력?}
  U -- 예 --> S[즉시 멈추고 제어 반환, 중단으로 보고]
  U -- 아니오 --> X[실행 후 원래 앱·포커스 복원]
```

관찰 동작(SNAPSHOT, WAIT_FOR, READ)은 이 흐름을 거치지 않는다. 조작 승인은 턴이 끝나면 풀린다.

빼앗기가 필요한 경우: 앱 실행·활성화(OPEN/ACTIVATE), 다른 Space나 숨긴 앱의 창, AX로 넣을 수 없는
텍스트·키 입력, 좌표 클릭 대체 경로. 실행 엔진이 백그라운드 경로(3.2절 4번)를 갖추면 다른 Space 창과
좌표 클릭은 이 목록에서 빠진다. 30초 기준값은 설정으로 빼지 않고 상수로 시작한다.

## 5. 표현

- 피키가 대상 요소의 AX 프레임으로 날아가서(`BlueCursorView`의 기존 `navigatingToTarget` 비행), 도착하면 누르는 모션을 하고, 그 순간 AX 동작을 실행한다. 성공하면 작은 리플, 실패하면 고개를 젓는다.
- 여러 단계는 커서로 돌아오지 않고 다음 대상으로 바로 이어 간다. 스크립트가 끝나면 커서 곁으로 돌아온다.
- 상태는 View가 아니라 `PickyInteractionState`에 기기 제어 상태로 둔다. 음성 응답의 가리키기와 덮어쓰지 않게 하기 위해서다.
- 커서 표시를 꺼 둔 사용자도 제어 중에는 마스코트를 띄운다. Reduce Motion에서는 비행 없이 대상 하이라이트만 보여 준다.
- 중단은 기존 메인 취소 pill과 esc 두 번을 쓴다.
- 가려진 창의 요소는 창을 올리지 않고, 그 창의 보이는 가장자리에서 표시한다.
- 에이전트가 찍는 스크린샷에서는 마스코트와 조작 중 표시를 뺀다(ScreenCaptureKit 필터).
- 안내 모드(결정 12)에서는 피키가 대상 위에 머물고, 사용자가 반경 안을 누르면 다음 대상으로 옮겨 간다.

## 6. DSL

DSL과 표면별 레이어는 [기기 제어 설계](./device-control-design.md)로 옮겼다. 2026-10-21 초안의 동사 목록은
그 문서 4절이 실측을 반영해 대체한다(`SELECT`는 `SET`으로 합치고, 체크박스는 `SET checked=`로 쓰며, `OPEN`과
`TYPE`의 경로를 7.1절에 맞췄다).

## 7. 실행기 계약

```mermaid
flowchart LR
  M[모델] -->|picky_device_run DSL| A[agentd 도구]
  A -->|요청| E[Picky 앱 실행기]
  E -->|허용된 호출만| C[Cua Driver 자식 프로세스]
  C -->|원시 결과| E
  E -->|결과 봉투| A --> M
  E -.-> V[피키 마스코트 연출]
  E -.-> P[Cua 정책 파일: 두 번째 잠금]
```

실행기는 Cua Driver의 결과를 그대로 넘기지 않는다. 아래 규칙은 엔진을 바꿔도 유지되는 Picky의 계약이다.

1. **스냅샷 영수증.** SNAPSHOT은 창 하나(CGWindowID)와 그 프로세스 세대에 묶인 ID를 낸다. `ref=`는 그 ID에서 나온 것만 받는다. 입력 동작 하나가 실행되면 그 창의 스냅샷은 폐기되고, 다음 입력 동작 전에 다시 관찰해야 한다. 같은 스크립트 안에서는 실행기가 직전 동작 뒤에 자동으로 다시 찍고, 그 결과를 결과 봉투에 넣는다. 관찰 동작(SNAPSHOT, WAIT_FOR, READ, EXPECT)은 스냅샷을 폐기하지 않는다.
2. **결과 봉투.** 단계마다 다음 필드를 돌려준다.

   | 필드 | 값 |
   |---|---|
   | `dispatched` | 입력을 실제로 보냈는지 |
   | `effect` | `confirmed`, `unverifiable`, `suspected_noop`, `partial`, `refused` |
   | `evidence` | `verified_change`(다시 읽어 확인), `delivery_accepted`(보냈지만 확인 못 함), `request_refused` |
   | `retry_safe` | 그대로 다시 시도해도 되는지. 텍스트가 일부 들어갔을 수 있으면 `false` |
   | `next` | `none`, `observe_before_retry`, `correct_request`, `needs_takeover`(4절 빼앗기 흐름), `needs_approval` |
   | `elapsed_ms`, `snapshot` | 걸린 시간, 새 스냅샷(같은 창 두 번째부터는 바뀐 부분만) |

   `confirmed`는 AX로 값을 다시 읽어 확인한 경우에만 쓴다. 성공 코드만 받은 쓰기는 `unverifiable`이다(2.4절 2번).
3. **키보드 포커스 확인.** TYPE, KEY, 웹 SET_VALUE의 키 입력 경로는 대상 창이 그 앱의 키보드 포커스를 가졌을 때만 보낸다. 아니면 `refused`와 `next: needs_takeover`를 돌려준다.
4. **UI를 띄우는 동작.** 팝업, 메뉴, 시트를 열 수 있는 동작은 같은 단계 안에서 닫히거나 항목 선택까지 끝나야 한다(SELECT, MENU). 끝내지 못하면 `AXCancel`로 닫고 `partial`로 보고한다. 웹 select는 메뉴를 열지 않는 `browser_select`를 쓰고, 네이티브 팝업을 여는 경로는 2.6절 4번이 풀릴 때까지 빼앗기 규칙을 거친다. 메뉴 막대 명령은 `invoke_menu`를 쓴다.
5. **세션 권한 고정.** 실행기는 턴마다 `observe_only`, `background`, `takeover_allowed` 중 하나를 쥔다. 처음은 `observe_only`이고, 조작 승인(결정 9)이 `background`로, 빼앗기 흐름(4절)이 그 단계에 한해 `takeover_allowed`로 올린다. 스크립트 인자로는 올릴 수 없다. 같은 범위를 Cua 정책 파일에도 써서 실행기에 버그가 있어도 드라이버가 막게 한다.
6. **모호하면 거부.** 대상 지정자가 둘 이상의 요소에 맞거나, 스냅샷 이후 창이 사라지거나 다른 세대의 프로세스가 됐으면 실행하지 않고 `effect: refused`, `next: correct_request` 또는 `observe_before_retry`를 돌려준다. 실행기가 비슷한 요소를 골라 추측 실행하지 않는다.
7. **차단 목록.** 터미널, Picky 자신, 비밀번호 관리자, 시스템 인증·권한 창, Secure Input 입력칸은 조작하지 않는다(3.2절 7번). 주소창·탭 전환 단축키 거부는 결정 11을 따른다.
8. **드라이버 실행 조건.** Cua 데몬은 Picky가 자식 프로세스로 `--embedded`, 비공개 소켓, `--no-overlay`(마스코트는 Picky가 그린다)로 띄운다. Picky가 띄우는 모든 Cua 프로세스(데몬, 진단용 CLI 포함)에 `DO_NOT_TRACK=1`, `CUA_DRIVER_RS_TELEMETRY_ENABLED=false`, `CUA_DRIVER_RS_UPDATE_CHECK=false`, `CUA_DRIVER_TELEMETRY_HOME=<Picky 앱 지원 폴더>`를 주고, 그 폴더에 `telemetry disable` 설정을 미리 써 둔다(2.6절 5번). 앱은 CLI 클라이언트를 거치지 않고 소켓으로 데몬과 직접 통신한다. Picky 세션마다 고정된 Cua `session` 이름을 쓰고, 세션이 끝나면 `end_session`으로 격리 브라우저까지 정리한다.

9. **사용자 개입.** 커서·포커스를 가져간 단계에서는 HID 입력이 하나라도 들어오면 바로 멈추고(`partial`, `next: user_took_over`) 원래 앱과 포커스를 돌려준다. 백그라운드 단계는 다음처럼 다룬다. 감지는 앱 전환 알림과 맨 앞 창 ID 비교, 그리고 대상 창 안의 마우스 클릭·키 입력이다. 전역 `mouseMoved` 모니터는 쓰지 않는다(`AGENTS.md`).

   | 사용자 행동 | 백그라운드 조작 |
   |---|---|
   | 다른 앱에서 입력·이동 | 계속한다 |
   | 조작 중인 앱을 앞으로 가져옴 | 진행 중인 동작을 끝내고 다음 동작 전에 멈춘다. 사용자가 그 앱을 떠나면 화면을 다시 읽고 이어간다. 30초 안에 떠나지 않으면 `partial`, `next: user_took_over`로 끝낸다 |
   | 조작 중인 창을 클릭하거나 그 창에 입력 | 바로 멈추고 `partial`, `next: user_took_over`로 끝낸다. 같은 요청 안에서 자동으로 이어가지 않고 다음 행동을 묻는다 |

   피키 자신이 일으킨 앱 전환과 합성 입력은 실행기가 기록해 두고 사용자 입력으로 세지 않는다(2.3절).

### 7.1 대상별 경로

엔진은 하나(Cua Driver)이고, 실행기가 대상의 종류를 보고 그 안의 경로를 고른다. 모델이 쓰는 DSL은 같다.
`CLICK ref=…`가 네이티브 창에서는 Cua `click`(AX)으로, Chrome 탭에서는 `browser_click`(CDP)으로 바뀐다.
`ref`는 그 경로의 스냅샷(창 단위 `get_window_state` 또는 탭 단위 `get_browser_state`)에서 나온 것만 받는다.

| 대상 | 경로 | 근거 |
|---|---|---|
| 네이티브 AppKit·SwiftUI 앱 | Cua AX 도구(`click`, `set_value`, `type_text`, `invoke_menu`) | 2.6절에서 모두 적용 |
| Chrome·Edge·Brave 웹 페이지 | Cua 브라우저 도구(CDP). 기본은 Cua가 띄우는 격리 프로필, 로그인 프로필은 결정 11의 승인 뒤 | 같은 페이지에 AX 클릭은 효과 없음, CDP는 모두 적용 |
| Safari, WKWebView를 쓰는 앱, Firefox | Cua AX 도구. 텍스트는 `type_text`(합성 키), select는 미지원으로 보고 | Cua 문서상 브라우저 도구가 지원하지 않는 표면. 2.6절에서 WKWebView `set_value`와 select 실패 |
| Electron 앱(Slack, VS Code 등) | Cua AX 도구부터, 웹 콘텐츠 입력이 막히면 `needs_takeover` | 미측정(8절 3번). Cua 문서는 Electron 웹 콘텐츠의 백그라운드 키 입력을 거부한다고 적는다 |
| 캔버스·게임·원격 데스크톱 | 기기 제어 대상에서 뺀다. 안내 모드(결정 12)로 대신한다 | AX 트리가 없고 좌표 입력은 커서 원칙과 맞지 않는다 |

이 계약은 픽스처 기반 계약 테스트로 지킨다. 각 동작과 대상 종류(네이티브, WKWebView, Chrome, Electron)마다
"앱 상태가 실제로 바뀌었고, 맨 앞 앱·커서·키보드 포커스는 그대로였는가"를 확인한다. Cua의 검증 방식과 같다
([cua-how] 마지막 절). 같은 시나리오를 Peekaboo로도 돌려 결과 등급이 어긋나는 곳을 찾는다(결정 15).

## 8. 다음 단계

1. (완료, 2.6절) Cua Driver를 임시 폴더에 받아 픽스처, 숨긴 앱, 테스트 Chrome에서 비교 실측했다.
2. (완료, 2.6절 5번) 텔레메트리 차단 조건을 소스로 확인했다. 제품 통합 테스트에서 7절 8번 설정으로 외부 연결이 없는지 한 번 관찰한다.
3. 다른 Space 창과 Electron 앱(Slack, Discord)의 Cua 조작, Electron에서 CDP 경로가 가능한지를 측정한다.
4. `cua-compare.py`를 7절 계약 테스트의 기준선으로 키운다. 엔진과 무관하게 같은 시나리오를 돌린다.
5. [설계](./device-control-design.md) 7절 순서로 구현한다(실행기, 브리지·CLI, DSL·메인 도구와 마스코트, Pickle·스킬, 자동화). 승인·빼앗기 카드 문구는 `picky-ux-writing` 스킬로 정한다. 화면 그리기 DSL에 `TARGET`/`HOVER` 안내 모드를 붙이는 일은 이와 따로 먼저 할 수 있다. 기기 제어 없이 출시할 수 있는 가장 작은 단계다.
6. 2.5의 남은 항목을 사용자 확인을 받아 측정한다(다른 Space 앱은 사용자가 그 Space에 있을 때).

[cua-how]: https://cua.ai/docs/cua-driver/concepts/how-cua-driver-works
[cua-platform]: https://cua.ai/docs/cua-driver/concepts/platform-support
[cua-embed]: https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/Skills/cua-driver/EMBEDDING.md
[cua-blog]: https://github.com/trycua/cua/blob/main/blog/inside-macos-window-internals.md
[harness]: https://github.com/browser-use/macos-harness
[claudex]: https://github.com/OpenCodexLabs/open-codex-computer-use
[claudex-compat]: https://github.com/OpenCodexLabs/open-codex-computer-use/blob/main/docs/compatibility.md
[kit]: https://github.com/sur-cai/macos-computer-use-kit
[pw]: https://playwright.dev/mcp/snapshots
[codex-cu]: https://developers.openai.com/codex/app/computer-use
[peekaboo-pkg]: https://github.com/openclaw/Peekaboo/blob/main/Package.swift
[peekaboo-bridge]: https://github.com/openclaw/Peekaboo/blob/main/docs/bridge-host.md
