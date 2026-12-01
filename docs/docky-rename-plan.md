# Picky → Docky, Pickle → Maki 이름 변경 계획

- 버전: 1.0
- 작성일: 2026-12-01 (KST)
- 상태: 계획. 아직 어떤 단계도 시작하지 않았다. 0단계의 결정이 끝나기 전에는 코드를 바꾸지 않는다.
- 코드 조사 기준: Picky `19415a081` (0.23.11 릴리즈 직후)
- 범위: 제품 이름 Picky(피키)를 Docky(도키)로, 독립 작업 단위 Pickle(피클)을 Maki(마키)로 바꾼다. 화면 문구부터 번들 ID, 데이터 경로, CLI, 코드 식별자, 저장소, 도메인까지 포함한다.

## 1. 목표와 원칙

**목표.** 마지막 단계가 끝나면 제품, 설치된 앱, 사용자 Mac에 남는 파일, 저장소 어디에도 Picky와 Pickle이라는 이름이 남지 않는다. 남겨도 되는 것은 9절의 허용 목록(과거 기록)뿐이다.

**원칙.**

1. **하위호환이 먼저다.** 지금 Picky를 쓰는 사용자는 이름이 바뀌는 동안 설정, 세션, 회의 기록, Vault 값, 연결 토큰, 크론 잡, 폰 페어링, 직접 만든 스크립트를 하나도 잃지 않는다. 다시 해야 하는 일은 macOS 권한 재허용 하나뿐이다(5.3절). 이것만은 OS가 막아서 피할 수 없다.
2. **읽기는 두 이름 모두, 쓰기는 새 이름만.** 호환 기간에는 옛 이름(`picky`, `pickle-*`, `picky://`, `PICKY_*`, `pickleAgent.*`)을 계속 받는다. 새로 저장하거나 출력하는 값은 처음부터 새 이름만 쓴다. 그래야 호환 코드를 걷어낼 때 지울 곳이 읽기 쪽 한 군데로 모인다.
3. **위험한 변경은 혼자 나간다.** 문구 변경, 내부 이름 변경, 정체성(번들 ID) 이전은 서로 다른 릴리즈로 낸다. 문제가 생기면 어느 변경 때문인지 바로 알 수 있어야 한다.
4. **호환 코드는 한곳에 모은다.** 옛 이름을 아는 코드는 단계 1에서 만드는 호환 모듈(`legacy-names`, 6.1절) 안에만 둔다. 다른 파일에 옛 이름이 새로 들어오면 가드(9절)가 막는다.
5. **로컬 우선을 지킨다.** 이전 진행 상황을 알려고 원격 분석을 붙이지 않는다. 옛 사용자가 얼마나 남았는지는 지금도 쓰는 배포 서버 통계(`scripts/dl-stats.sh`, 업데이트 피드 요청)로만 본다.

## 2. 먼저 정할 것 (0단계 결정 게이트)

아래가 정해지기 전에는 단계 1을 시작하지 않는다. "추천"은 이 문서를 쓴 시점의 판단이다.

| # | 결정 | 왜 먼저 정해야 하나 | 추천 |
| --- | --- | --- | --- |
| D1 | **Docky라는 이름을 쓸 수 있는가** | 2026-10-28에도 새 버전(0.9.7)이 나온 macOS 독 대체 앱 [Docky](https://www.getdocky.com/)가 있다(GPLv3, [변경 기록](https://www.getdocky.com/changelog)). 같은 플랫폼이고 같은 "독" 개념이다. 예전에는 같은 이름의 Linux 독 앱도 있었다([Launchpad](https://launchpad.net/docky)). 상표, 검색 노출, 사용자 혼동 위험이 모두 크다. | 상표 검색과 법률 검토를 먼저 한다. 문제가 있으면 이 문서의 이름만 바꿔 그대로 쓴다(이 계획은 이름에 의존하지 않는다). |
| D2 | Maki를 쓸 수 있는가, 영어 복수형 | 개수를 세는 문구가 많아서 "3 Makis"와 "3 Maki" 중 하나를 매일 보게 된다. | 상표 검토를 거친 뒤, 문구에서는 "Makis"를 쓴다. 영어 사용자는 셀 수 있는 명사로 읽는다. |
| D3 | 새 도메인 | 업데이트 피드, 웹사이트, 백엔드, Google OAuth 검증, 개인정보처리방침이 모두 도메인에 묶여 있다. | `docky.day`처럼 지금 구조(`dl.`, `api.`)를 그대로 옮길 수 있는 도메인 하나. |
| D4 | 새 번들 ID와 식별자 접두어 | 한 번 정하면 다시 바꾸기 가장 어렵다. | `com.jonghakseo.docky`. AGENTS.md의 "maintainer's namespace" 원칙을 유지한다. 개발 빌드는 `com.jonghakseo.docky.dev`. |
| D5 | 한국어 표기 | 지금 한국어 UI는 제품 이름을 라틴 문자 "Picky"로 쓰고 Pickle은 한글 "피클"로 쓴다(`design/UX_WRITING.md` 69행). | 같은 규칙을 이어서 제품은 "Docky", 작업 단위는 "마키". 도키와 피키는 둘 다 모음으로 끝나서 제품 이름 뒤 조사는 그대로다. |
| D6 | 앱 안의 "독(dock)" UI 이름 | "Docky의 독", "the Docky dock"처럼 겹친다. | UX writing 검토에서 정한다. 독 UI 이름을 바꾸지 않고, 문장에서 "Docky"와 "독"이 한 구에 붙지 않게 다듬는 쪽을 먼저 시도한다. |
| D7 | 새 아이콘과 로고 | 단계 2와 단계 4에 함께 나가야 한다. | 단계 2 전에 확정한다. |
| D8 | Keychain 이전 방식 | 단계 1에서 시작해야 단계 4가 쉬워진다(5.2절, S1 스파이크). | 브랜드 이름이 들어가지 않는 data protection keychain 접근 그룹으로 옮긴다. S1이 실패하면 B안(5.2절). |
| D9 | 호환 기간 길이 | 단계 5의 날짜를 정한다. | Docky 첫 정식 릴리즈부터 최소 6개월. 그리고 옛 피드 요청이 4주 연속으로 0에 가까울 때(8절). |
| D10 | picky.day 도메인을 계속 소유할지 | "흔적 0"과 "남이 옛 도메인을 사서 옛 사용자를 노리는 위험" 사이의 선택이다. | 등록은 계속 유지하고 리다이렉트만 둔다. 사용자 눈에 보이는 흔적이 아니고, 남이 가져가는 위험이 더 크다. |

## 3. 새 이름 대응표

| 분류 | 지금 | 바뀐 뒤 | 호환 기간 동안 옛 이름 |
| --- | --- | --- | --- |
| 제품 이름 (영어/한국어 UI) | Picky / Picky(피키) | Docky / Docky(도키) | 화면에서는 바로 바꾼다 |
| 작업 단위 | Pickle, Pickles / 피클 | Maki, Makis / 마키 | 화면에서는 바로 바꾼다 |
| 앱 파일 | `Picky.app` | `Docky.app` | 이전 브리지(단계 4)가 옮긴다 |
| 번들 ID | `com.jonghakseo.picky` (`.dev`, `.tests`) | `com.jonghakseo.docky` (D4) | 옛 앱은 브리지 릴리즈가 마지막 |
| 로그 subsystem, 큐 라벨 등 | `com.jonghakseo.picky.*` 계열 식별자(번들 ID와 Keychain 포함 23종 중 나머지: 와치독, 큐, 설정 저장, 진단) | `com.jonghakseo.docky.*` | 없음 |
| Keychain 서비스 | `com.jonghakseo.picky.secrets`, `.vault`, `.azure-openai`, `.connectors` | 접근 그룹 방식(D8) 또는 `com.jonghakseo.docky.*` | 이전 코드만 읽는다 |
| UserDefaults | 도메인 `com.jonghakseo.picky`, 키 `picky.*`(PWA 저장 키와 합쳐 약 25개) | 도메인 `com.jonghakseo.docky`, 키 `docky.*` | 첫 실행에 한 번 복사 |
| 데이터 폴더 | `~/Library/Application Support/Picky` | `~/Library/Application Support/Docky` | `Picky` 자리에 심볼릭 링크 |
| 기본 작업 폴더 | `…/Picky/Workspace` | `…/Docky/Workspace` | 링크로 열림 |
| 캐시, 로그, 임시 폴더 | `Caches/Picky`, `Logs/Picky`, `$TMPDIR/Picky*` | `Docky` | 없음 (지워져도 되는 것) |
| URL 스킴 | `picky://meeting`, `hub`, `inbox`, `settings`, `pickle`, `reminder`, `panel`, `session` | `docky://…`, `pickle` 경로는 `maki` | 두 스킴 모두 등록하고 받는다 |
| CLI 실행 파일 | `/usr/local/bin/picky`, `Application Support/Picky/bin/picky` | `docky` | `picky`는 같은 CLI를 부르는 얇은 래퍼 |
| CLI 명령 | `pickle-*` 20개 (106개 중) | `maki-*` | `pickle-*`는 도움말에 안 보이는 별칭 |
| `<pickle>` 인자, 출력 필드 | `pickle`, `pickleId` 등 | `maki`, `makiId` | 입력은 둘 다 받고, `--json` 출력은 호환 기간 동안 두 키를 함께 낸다 |
| 환경변수 | `PICKY_*` 266개 | `DOCKY_*` | 사용자가 직접 쓰는 몇 개만(4.4절) 옛 이름도 읽는다 |
| 코어 설정 키 | `pickleAgent.*` 7개 (`model`, `defaultCwd`, `thinkingLevel`, `autoName`, `autoNameModel`, `autoRoute`, `autoRouteModel`) | `makiAgent.*` | 불러올 때 옮기고, `picky settings-get pickleAgent.*`도 받는다 |
| MCP 설정 키 | `mcp.json`의 서버별 `pickyScope` | `dockyScope` | 두 키 모두 읽고, 고쳐 쓸 때만 새 키로 바꾼다 |
| 번들 스킬 | `picky-cli`, `picky-device`, `picky-chrome`, `picky-ui-customise` | `docky-*` | 설치기가 옛 관리 사본을 지운다 |
| 설치 마커 | `managedBy: "picky"` | `"docky"` | 설치기가 두 값 모두 자기 것으로 본다 |
| Pi 확장, 명령 | `picky-handoff`, `/handoff-to-picky` | `docky-handoff`, `/handoff-to-docky` | 옛 명령을 별칭으로 둔다 |
| 연결 정보 파일 | `Application Support/Picky/agentd-connection.json` | `…/Docky/…` | 링크로 같은 파일이 열린다 |
| 크론 래퍼 | `Application Support/Picky/bin/picky-pi` | `…/Docky/bin/docky-pi` | `picky-pi`는 같은 래퍼로 남긴다 |
| 앱-데몬 프로토콜 | 메서드와 필드 48개 (`createPickle`, `pickleSessionId` …) | `createMaki`, `makiSessionId` … | 앱 밖에서 부르는 것만 옛 이름을 받는다(6.3절) |
| 메인 에이전트 도구 | `picky_start_pickle`, `picky_steer_pickle`, `picky_abort_pickle`, `picky_pickle_sessions`, `picky_manage_pickle_groups`, `picky_handoff`, `picky_side_steer`, `read_picky_user_guide` | `docky_start_maki` 등 | 새 세션에는 새 이름만 준다. 세션 파일에 남은 옛 도구 호출은 HUD 활동 표시(`PickyMainActivityChipPolicy`)와 도구 기록 분류가 두 이름을 모두 알아본다 |
| 앱 기능 이름 (앱-데몬 프로토콜) | `picky_screen_overlay`, `picky_device_control` | `docky_*` | 앱과 데몬이 한 번들이라 한 번에 바꾼다(단계 3) |
| Pi 확장 이름 (Picky 내장) | `picky-auto-name`, `picky-cli-context`, `picky-connectors`, `picky-fast-mode`, `picky-github`, `picky-inbox`, `picky-main-compaction`, `picky-memory`, `picky-runtime-contract`, `picky-system-prompt`, `picky-vault` | `docky-*` | 확장이 세션 파일에 남긴 기록(예: 메모리 색인)을 읽을 때 두 이름을 받는다 |
| 시스템 프롬프트 섹션 이름 | `picky_main_agent` 등 | `docky_main_agent` | 섹션은 Pi 세션 파일에 저장된다. 이름을 바꾸면 기존 세션에서 옛 섹션이 그대로 남고 새 섹션이 더해질 수 있다. 단계 2 전에 Pi의 섹션 동작을 확인하고, 필요하면 섹션 id는 브랜드 없는 이름(`main_agent_rules`)으로 한 번만 바꾼다 |
| 메인 에이전트 기본 이름, 가상 회의 기본 페르소나 | `"Picky"` | `"Docky"` | 사용자가 직접 지은 이름은 그대로 둔다 |
| PWA | 이름 `Picky`, 저장 키와 이벤트 이름 `picky.*`, `picky:*`, 캐시 `picky-shell-*`, IndexedDB `picky-offline`, 빌드 표시 `<meta name="picky-build">` | `docky*` | 첫 로드에서 저장 키와 오프라인 DB를 옮기고 옛 캐시를 지운다. 게이트웨이는 캐시된 옛 PWA가 보낸 옛 빌드 표시도 알아본다 |
| 폰 기기 쿠키 | `picky_remote` (`agentd/src/gateway/http/request-context.ts`) | `docky_remote` | **두 이름을 모두 읽는다.** 이름만 바꾸면 페어링된 폰이 모두 로그아웃된다. 옛 쿠키로 들어오면 새 이름으로 다시 내려 준다 |
| Notion 연결 클라이언트 이름 | MCP OAuth `clientName: "Picky"` (`agentd/src/features/connectors/connectors-service.ts`) | `"Docky"` | 이미 받은 토큰은 그대로 쓴다. 새로 연결할 때부터 새 이름이 Notion 동의 화면에 보인다. 다시 연결을 요구하지 않는지 단계 2에서 확인한다 |
| 백엔드 | Worker `picky-backend`, D1 `picky-backend-auth`, `appName: "Picky"`, 쿠키 접두어 `picky`, `api.picky.day` | `docky-*`, `api.<새 도메인>` | 앱에 연결되기 전이라 호환이 필요 없다(6.2절) |
| 웹사이트, 배포 | `picky-day/`, `picky.day`, `dl.picky.day`, GitHub `Jonghakseo/picky` | `docky-day/`, 새 도메인 | 301 리다이렉트, 옛 피드는 브리지만 계속 가리킨다 |
| 저장소 내부 | 디렉터리 `Picky/`, `PickyTests/`, `Picky.xcodeproj`, `Packages/PickySyntax`, `picky-day/`, `picky-backend/`, 타입과 파일 이름 | `Docky*`, `Maki*` | 없음 (단계 3에서 한 번에) |

## 4. 현재 상태 인벤토리 (`19415a081` 기준)

숫자는 11절의 명령으로 다시 뽑을 수 있다. 저장소는 추적 파일 4,889개 중 3,107개에 `picky`(대소문자 무시)가 86,413번 나오고, 경로에 `picky`가 든 파일이 2,144개, `pickle`이 든 파일이 177개다.

### 4.1 사용자가 보는 문구

| 위치 | 규모 | 메모 |
| --- | --- | --- |
| `Picky/Resources/Localizable.xcstrings` | 전체 4,769키 중 값에 이름이 든 키 573개, 값 1,066개. 이 중 `Picky.app` 파일 이름, `picky` 명령, 입력 예시(`picky-gmail`)를 말하는 값을 빼면 568키, 값 1,056개(en 569, ko 487) | 키는 거의 의미 키라 값만 바꾸면 된다. 빼 둔 값은 6.2절 1번의 규칙을 따른다. 키 자체에 이름이 든 28개도 모두 en 값이 있어서 키는 그대로 둔다(단계 3에서 정리). |
| `Picky/Resources/InfoPlist.xcstrings`, `Picky/Info.plist` | 권한 설명 4개 | macOS 권한 창에 그대로 뜬다. |
| `Picky.xcodeproj/project.pbxproj` | `INFOPLIST_KEY_CFBundleDisplayName`, `CFBundleName`, `NSScreenCaptureUsageDescription` (Debug와 Release 각각) | pbxproj의 화면 녹화 설명은 `Info.plist`와 문구가 다르다. 둘 중 하나로 합친다. |
| Swift 안에 직접 쓴 문구 | 후보 319곳, 실제로 바꿀 곳은 약 50개 파일 | 메뉴 이름 기본값(`PickyAppMenuInstaller`), `AppBundleConfiguration`의 기본 앱 이름, IPS 수집기의 `app_name == "Picky"` 비교, 터미널 `TERM_PROGRAM=Picky`, 받아쓰기 어휘(`BuddyDictationManager`, OpenAI와 Azure 전사 프롬프트의 "Picky는 앱 이름이며 피키라고 적는다"), Hub 플러그인 카탈로그의 `provider: "Picky"`. |
| 와치독 알림 도우미 | `Picky/Watchdog/PickyWatchdogAlertHelper/main.swift` | 별도 실행 파일이라 문구 카탈로그를 안 거친다. |
| agentd의 사람용 문구 | 문자열 리터럴에 이름이 든 비테스트 파일 282개 | CLI 도움말과 출력, HUD와 폰에 보이는 오류, 알림, `status-cli`의 "Main agent Picky", 게이트웨이의 메인 방 이름 `MAIN_ROOM_TITLE = "Picky"`, 통계의 기본 폴더 이름 `"Picky"`. |
| 폰 PWA | `agentd/web` 문구 303곳, i18n 파일 4개, `manifest.webmanifest` | 홈 화면에 설치된 PWA의 이름은 다시 설치해야 바뀔 수 있다(브라우저마다 다름, 단계 2에서 확인). |
| 에이전트가 읽는 글 | `agentd/src/domain/picky-runtime-contract.ts` 64곳, 번들 스킬 4개(`picky-cli` 54곳, `picky-ui-customise` 24곳 등), 도구 설명과 결과 문장, `contracts/prompts/`, `contracts/context/` | 모델이 사용자에게 Maki라고 말하게 하려면 여기를 같이 바꿔야 한다. 시스템 프롬프트 섹션이 바뀌므로 바뀐 날 한 번 프롬프트 캐시를 다시 쓴다. |
| 문서 | `docs/` 228개 파일, `docs/user-manual.md` 537곳, `design/UX_WRITING.md` 용어표 | 매뉴얼은 웹사이트로 생성된다. |
| 웹사이트, 가이드, 영상 | `picky-day/` 콘텐츠 53개(블로그 6개), Hub 가이드 미디어 212개, 런치 영상 | 가이드와 영상은 다시 렌더한다. |

### 4.2 정체성과 시스템에 등록된 것

| 항목 | 현재 값 | 바꿀 때 생기는 일 |
| --- | --- | --- |
| 번들 ID | `com.jonghakseo.picky` (`project.pbxproj`, 스크립트, 테스트 포함 55개 파일) | macOS가 다른 앱으로 본다. 권한, 로그인 항목, 알림 허용, UserDefaults, Keychain 접근이 모두 새로 시작된다. |
| Sparkle | `SUFeedURL = https://dl.picky.day/appcast.xml`, `SUPublicEDKey` | 일반 업데이트로는 번들 ID와 파일명을 동시에 바꿀 수 없다(5.1절). |
| 샌드박스 | 꺼져 있다(`ENABLE_APP_SANDBOX = NO`, Hardened Runtime 켜짐) | 데이터 폴더와 다른 앱의 UserDefaults 도메인을 그대로 읽을 수 있다. 이전이 쉬워지는 조건이다. |
| Keychain | Swift `SecItem` 파일 기반 keychain: `.secrets`(`PickySecretStore`), `.vault`(`PickyVaultValueStore`), `.azure-openai`. agentd는 `security` 명령으로 `.connectors`를 쓴다(`agentd/src/platform/keychain.ts`). | 파일 기반 keychain 항목은 만든 앱만 묻지 않고 읽는다. 5.2절. |
| 로그인 항목 | `PickyLoginItemController` (앱 번들 기준) | 새 앱이 다시 등록하고, 옛 앱은 해제하고 떠나야 한다. |
| LaunchAgent | 사용자 Mac의 `dev.pi.cron.plist`(Cron 패키지 소유)가 `PI_CRON_PI_BIN=…/Application Support/Picky/bin/picky-pi`, node 경로 `…/Picky.app/Contents/Resources/agentd-runtime/bin/node`, PATH에 `Picky/bin`, `Picky/shims`, `Picky/Tools/gh-bin`를 들고 있다. 메인테이너 전용 `com.picky.distribution-health`, `com.picky.feedback-poll`도 있다. | 경로를 새로 써 주지 않으면 크론 잡이 멈춘다. 지금도 required-Cron 검사가 `PI_CRON_PI_BIN`을 고쳐 쓰는 코드(`moveToBundledPi`)가 있으니 거기에 붙인다. |
| `/usr/local/bin/picky` | `ShellCommandInstaller`가 설치하는 래퍼. 앱 경로(`PICKY_APP_PATH`)를 들고 있다. | 앱이 옮겨지면 래퍼를 다시 써야 한다. |
| TCC 권한 | 화면 녹화, 마이크, 음성 인식, Apple Events, 손쉬운 사용, 알림 | 5.3절. |

### 4.3 사용자 Mac에 저장된 옛 이름

데이터 폴더(`~/Library/Application Support/Picky`)에는 `Settings/settings.json`, `Core/`, `Host/picky.db`, `Host/meetings/`, `sessions/`, `Auth/auth.json`, `Remote/`(폰 페어링, Web Push 키), `Workspace/`, `bin/`, `shims/`, `skills/`, `Models/`(SpeakerKit) 등이 있다. 이름 때문에 손봐야 하는 것은 다음이다.

| 저장된 것 | 옛 이름이 들어간 부분 | 처리 |
| --- | --- | --- |
| 절대 경로 | `picky.json`의 `cwd`와 `sessionFilePath`, 세션의 작업 폴더, 코어 설정 `pickleAgent.defaultCwd` 기본값, 크론 LaunchAgent | 폴더를 옮기고 옛 자리에 링크를 두므로 옛 경로도 계속 열린다. 앱이 직접 가진 값은 이전할 때 새 경로로 고쳐 쓴다. |
| Pi 세션 폴더 | Pi는 작업 폴더 경로로 세션 폴더 이름을 만든다. 예: `~/.pi/agent/sessions/--Users-…-Application Support-Picky-Workspace--/` | 기본 작업 폴더가 바뀌면 새 세션은 새 폴더에 쌓인다. 옛 세션 파일은 그대로 두고, 메인 대화 기록 검색(`conversation_history`)이 두 폴더를 모두 읽게 한다. |
| 저장된 링크 | 세션 메시지, 수신함 항목, 회의 메모에 든 `picky://…` | 호환 기간에는 두 스킴을 받는다. 단계 5 전에 Docky가 자기 저장소의 링크를 한 번 고쳐 쓴다. |
| 설정 키 | `pickleAgent.*`, UserDefaults `picky.*`, `mcp.json`의 `pickyScope` | 표 3의 방식. |
| 크론 잡 | `~/.pi/agent/cron/jobs.json`의 잡 프롬프트 (이 Mac에서 `picky` 21곳) | 사용자가 쓴 글이라 자동으로 고치지 않는다. 별칭이 계속 받고, 단계 5 전에 고칠 곳을 보여 주고 사용자 확인 뒤 바꾼다. |
| 메모리 | `~/.pi/memory`의 메모 중 `picky` 명령이나 Pickle을 말하는 것 | 크론 잡과 같다. 단계 5 전에 메모리 정리(dreaming)의 검토 제안으로 고칠 곳을 올린다. 사용자 확인 없이 바꾸지 않는다. |
| 설치된 스킬과 확장 | `~/.pi/agent/skills/picky-*`, `~/.pi/agent/extensions/picky-handoff` | 관리 마커가 있는 사본만 지우고 새 이름으로 설치한다. 개발자가 직접 링크한 확장은 건드리지 않고 알린다. |
| 테마 문서, 자동화 파일 | `picky ui-theme-*`로 만든 문서, `automations/<이름>.picky-device` | 읽을 때 두 이름을 받는다. |
| PWA 저장소 | 폰 브라우저의 `localStorage` 키, 서비스 워커 캐시 | 첫 로드에서 옮기고 옛 캐시를 지운다. |
| 프로젝트 메모리, 프로젝트 크론 | Pi는 프로젝트 범위를 Git 정체성으로 나눈다 | GitHub 저장소 이름을 바꾸면 메인테이너의 프로젝트 메모리와 프로젝트 잡이 따로 떨어질 수 있다. 단계 3에서 확인한다. |

### 4.4 사용자나 외부가 직접 부르는 이름

- **CLI.** 명령 106개 중 `pickle-*`가 20개다(`pickle-abort`, `pickle-answer`, `pickle-archive`, `pickle-create`, `pickle-followup`, `pickle-group-*` 6개, `pickle-list`, `pickle-model`, `pickle-notify`, `pickle-queue`, `pickle-rename`, `pickle-show`, `pickle-steer`, `pickle-unarchive`, `pickle-wait`). 메인 에이전트, Pickle, 크론 잡, 사용자의 스크립트, Stream Deck 플러그인(`picky ptt`)이 부른다.
- **URL 스킴.** `picky://` 경로 8종. 링크는 대화, 수신함, 회의 메모에 저장되고 사용자가 다른 앱에 붙여 넣기도 한다.
- **환경변수.** 266개 대부분은 앱과 데몬 사이, 스크립트, 테스트용이다. 사용자나 개발 문서가 직접 쓰라고 안내하는 것은 `PICKY_NODE_PATH`, `PICKY_APP_SUPPORT_DIR`, `PICKY_AGENTD_RUNTIME`, `PICKY_AGENTD_PORT`, `PICKY_AGENTD_ROOT`, `PICKY_CUA_DRIVER_PATH`, `PICKY_DERIVED_DATA_PATH`, 서명 관련 `PICKY_CODE_SIGN_IDENTITY` 등이다. 이것들만 옛 이름도 읽는다.
- **외부 소비자.** Pi 핸드오프 확장(연결 정보 파일과 `createPickleFromHandoff`), 크론 잡 러너(`picky-pi` 래퍼), Edge 읽어 주기(연결 정보 파일의 HTTP 주소), `picky-debug`, 메인테이너 스크립트.

### 4.5 코드 식별자 (단계 3 대상)

| 대상 | 규모 |
| --- | --- |
| Swift `Picky*` 식별자 | 서로 다른 이름 4,112개, 사용 49,716곳 |
| Swift `*Pickle*` 식별자 | 446개, 4,804곳 |
| TypeScript `*Picky*` 식별자 | 487개, 6,243곳 |
| TypeScript `*Pickle*` 식별자 | 440개, 6,995곳 |
| 경로 | `Picky/` 1,248개, `PickyTests/` 450개, `picky-day/` 166개, `Packages/` 68개, `.agents/` 40개, `agentd/` 38개, `picky-backend/` 32개 |
| 계약 fixture | `contracts/` 118개 파일 |
| 아키텍처 가드 | `scripts/check-architecture-rules.js`와 `scripts/architecture-rules/`의 경로와 이름 목록 |

## 5. 외부 동작 확인 결과

### 5.1 Sparkle: 일반 업데이트로는 정체성을 바꿀 수 없다

- Sparkle은 내려받은 업데이트에서 설치할 번들을 **설치된 앱의 파일명**으로 찾고, 못 찾으면 **같은 번들 ID**로 찾는다([`Autoupdate/SUInstaller.m`](https://github.com/sparkle-project/Sparkle/blob/2.x/Autoupdate/SUInstaller.m)의 "Try matching on bundle identifiers in case the user has changed the name of the host app"). 파일명과 번들 ID가 둘 다 바뀐 Docky.app은 찾지 못한다.
- 번들 ID는 그대로 두고 파일명만 바꿔도, Sparkle은 사용자가 정한 이름을 존중해 기존 경로(`Picky.app`)에 설치한다([이슈 #782 메인테이너 답변](https://github.com/sparkle-project/Sparkle/issues/782)).
- 패키지(`.pkg`) 업데이트는 어디에든 설치할 수 있지만, 매번 관리자 인증이 필요하고 자동 설치가 안 되며, 서명 키를 교체하는 대비책을 쓸 수 없다([Package Updates](https://sparkle-project.org/documentation/package-updates/)).
- **결론.** 옛 Picky의 마지막 업데이트로 "브리지" 빌드를 보내고, 그 빌드가 Docky를 내려받아 설치한 뒤 넘겨준다(6.4절). 관리자 인증이 필요 없고, 서명 검증(Developer ID 팀 ID와 EdDSA)을 우리 코드에서 한다. EdDSA 키는 Docky에서도 같은 키를 쓴다. 키 자체에는 이름이 없다.

### 5.2 Keychain

- 지금 앱은 `SecItem` API를 `kSecUseDataProtectionKeychain` 없이 써서 **파일 기반 keychain**에 저장한다. Apple은 파일 기반 keychain이 사실상 폐기 방향이고 data protection keychain을 기본으로 쓰라고 권한다([TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)).
- 파일 기반 항목의 접근 제어는 ACL(`SecAccess`)이고, data protection keychain은 코드 서명 entitlement에서 오는 **접근 그룹**으로 제어한다. 이 entitlement는 프로비저닝 프로필로 승인받아야 한다(TN3137 "Implementation differences").
- **A안 (추천, 스파이크 S1).** 단계 1의 Picky에서 Keychain을 data protection keychain으로 옮기고, 팀 ID로 시작하는 브랜드 없는 접근 그룹(예: `<TEAMID>.shared-secrets`)에 둔다. 단계 4의 Docky가 같은 그룹을 선언하면 묻지 않고 읽는다. 앞으로 이름을 또 바꿔도 Keychain은 영향을 받지 않는다. 확인할 것: Developer ID 배포 앱에 `keychain-access-groups`를 주는 프로비저닝 프로필을 만들 수 있는가, 지금의 서명과 공증 스크립트(`scripts/package-signed-app.sh`, `scripts/release-local.sh`)에 프로필을 넣을 수 있는가. 이 문서를 쓰는 시점에는 확인하지 않았다.
- **B안 (S1이 안 될 때).** Docky는 옛 앱이 만든 항목을 읽을 때마다 macOS 허용 창을 띄우게 된다. Vault에 Chrome 비밀번호를 가져온 사용자는 항목이 수백 개라 이 방식은 쓸 수 없다. 대신 이전 중에 브리지 Picky가 옛 정체성으로 값을 읽고, 새 항목을 만들면서 Docky.app을 신뢰하는 앱으로 넣는다(`SecAccess`의 trusted application 목록). 어느 쪽이든 값은 파일이나 프로세스 인자로 내보내지 않는다.
- agentd의 `.connectors` 항목은 `/usr/bin/security`로 만들어서 그 도구가 신뢰 앱으로 들어 있다. 서비스 이름만 바꿔 복사하면 된다. 이것도 S1에서 실제로 확인한다.

### 5.3 macOS 권한 (TCC)

- TCC는 앱 경로가 아니라 코드 서명에서 나온 앱 정체성(designated requirement)으로 허용을 기록한다. 번들 ID가 바뀌면 designated requirement가 바뀌므로 모든 권한을 다시 받아야 한다. Apple 공식 문서에서 이 규칙을 직접 설명한 곳은 찾지 못했다. AGENTS.md의 서명 설명("macOS TCC grants survive rebuilds"는 같은 서명 정체성일 때만)과 단계 4의 VM 검증으로 확인한다.
- 권한은 옮길 수 없다. Docky의 첫 실행 화면에서 다시 허용받는 흐름을 따로 만든다(6.4절). 시스템 설정에는 옛 "Picky" 항목이 남는다. Docky가 지워 줄 수 있는지(`tccutil reset <service> com.jonghakseo.picky`를 사용자 권한으로 실행)는 단계 4의 VM에서 확인한다.

## 6. 단계별 계획

```mermaid
flowchart LR
  S0["단계 0: 결정과 스파이크"] --> S1["단계 1: 호환 기반<br/>Picky 이름으로 출시"]
  S1 --> S2["단계 2: 겉 이름 변경<br/>화면과 에이전트는 Docky"]
  S1 --> S3["단계 3: 내부 이름 변경<br/>코드와 저장소"]
  S2 --> S4["단계 4: 정체성 이전<br/>브리지 Picky에서 Docky.app으로"]
  S3 --> S4
  S4 --> S5["단계 5: 호환 제거<br/>기간과 지표 충족 후"]
```

단계 2와 단계 3은 서로 기다리지 않는다. 단계 4는 둘 다 끝난 뒤에 한다. 단계마다 별도 릴리즈다.

### 6.0 단계 0: 결정과 스파이크

- 2절의 D1~D10을 정하고 이 문서의 이름과 표를 갱신한다.
- **S1 Keychain 스파이크.** 5.2절 A안을 개발 서명 빌드와 Developer ID 서명 빌드에서 각각 확인한다.
- **S2 브리지 스파이크.** Tart VM(`scripts/vm-ui-gate/`)에서 최소 앱 두 개(옛 ID, 새 ID)로 "옛 앱이 새 앱을 내려받아 검증하고 `/Applications`에 설치한 뒤 실행하고 스스로 종료" 흐름을 만들어 본다. Gatekeeper 격리 속성, 공증 확인, 관리자 권한 없이 `/Applications`에 쓸 수 있는지(옛 앱을 설치한 사용자가 관리자가 아닐 때 포함)를 본다.
- **S3 권한 스파이크.** 같은 VM에서 새 ID 앱의 권한 재허용 흐름과 `tccutil` 정리를 확인한다.
- 산출물: 이 문서의 결정표 갱신, 스파이크 결과 절 추가.

### 6.1 단계 1: 호환 기반 (사용자 눈에는 변화 없음)

Picky 이름 그대로 내는 릴리즈다. 새 이름을 **받을 준비**와 이름이 한곳에서 나오게 하는 정리만 한다.

1. **이름 상수 한곳으로.** 앱 이름, 데이터 폴더 이름, 번들 ID 접두어, URL 스킴, CLI 이름을 Swift와 TypeScript 각각 한 파일에서만 정의한다. agentd에는 이미 `PICKY_APP_DIRECTORY_NAME`(`agentd/src/platform/app-support-dir.ts`)이 있다. Swift는 `PickyAppSupport.defaultRoot()`, `AppBundleConfiguration`, `PickyDeepLink`, `ShellCommandInstaller`에 흩어진 리터럴을 모은다.
2. **호환 모듈 `legacy-names`.** 옛 이름을 새 이름으로 바꿔 읽는 함수만 둔다(스킴, CLI 명령, 설정 키, 환경변수, `mcp.json` 키, PWA 저장소 키, 설치 마커). 단계 5에서 이 모듈을 통째로 지운다.
3. **두 이름 받기.**
   - `docky://`를 `picky://`와 함께 등록하고 처리한다(`PickyDeepLink`, `PickyAppControlResponder`, `BubbleLayout`의 링크 판정, PWA의 링크 판정).
   - CLI가 `maki-*` 명령을 받는다. 이 단계에서는 `pickle-*`가 도움말에 보이고 `maki-*`는 숨긴다(단계 2에서 뒤집는다). 실행 파일 이름 `docky`도 같은 CLI로 설치한다.
   - 코어 설정이 `makiAgent.*`를 읽고 쓸 수 있게 하되, 이 단계에서는 저장을 옛 키로 한다. 키 전환은 단계 2에서 한다. 옛 앱으로 되돌아가도 설정이 사라지지 않게 하려는 것이다.
   - `DOCKY_*` 환경변수를 먼저 읽고 없으면 `PICKY_*`를 읽는다(4.4절의 사용자용 변수만).
   - 설치기가 `managedBy`의 두 값을 자기 것으로 본다.
   - 게이트웨이가 폰 기기 쿠키 `docky_remote`와 `picky_remote`를 모두 받는다. 내려 주는 이름은 단계 2에서 바꾼다.
   - HUD의 도구 활동 표시와 도구 기록 분류가 메인 에이전트 도구의 새 이름(`docky_start_maki` 등)을 옛 이름과 같이 다룬다.
   - Pi 확장이 세션 파일에 남긴 기록을 읽는 코드가 확장 이름 `docky-*`도 받는다.
4. **Keychain 이전 (S1 A안).** 파일 기반 항목을 브랜드 없는 접근 그룹으로 옮긴다. 옮긴 뒤 옛 항목은 단계 4가 끝날 때까지 지우지 않는다.
5. **백엔드 이름 정리(6.2절)를 여기서 먼저 해도 된다.** 앱에 연결되기 전이라 지금 바꾸는 비용이 가장 싸다.
6. **가드 추가.** 9절의 이름 가드를 경고 모드로 넣고, 지금 개수를 기준값으로 고정한다.

검증: 스킴, CLI 별칭, 설정 키, 환경변수 우선순위, 설치 마커 각각에 행동 테스트를 하나씩 둔다(옛 이름과 새 이름으로 같은 결과). Keychain 이전은 VM에서 실제 서명 빌드로 확인한다. `pnpm --dir agentd run test:ci`, 관련 Xcode 테스트, CLI e2e(`agentd/src/host/cli-parity-e2e.test.ts`).

완료 조건: 옛 이름만 쓰는 사용자에게 아무 변화가 없고, 새 이름으로 부르는 모든 접점이 같은 결과를 낸다.

되돌리기: 이 릴리즈만 되돌려도 데이터와 설정은 옛 형식 그대로다(3번의 "저장은 옛 키" 규칙). Keychain은 옛 항목을 지우지 않았으니 옛 빌드도 읽는다. 단, 이전 뒤에 사용자가 바꾼 값은 새 그룹에만 있어서 옛 빌드는 그 전 값을 본다. 되돌릴 때 릴리즈 노트에 적는다.

### 6.2 단계 2: 겉 이름 변경 (아직 번들 ID와 파일은 Picky)

1. **앱 문구.** 4.1절 표 전체. 바꾸는 규칙은 다음과 같다.
   - Picky → Docky. 한국어 UI도 라틴 문자 "Docky"로 쓴다(D5). 한글 "피키"가 있으면 "도키"로 바꾼다.
   - Pickle/Pickles/Pickle's → Maki/Makis/Maki's(D2), 피클 → 마키.
   - 피클 뒤 조사를 고친다. 피클이 → 마키가, 피클을 → 마키를, 피클은 → 마키는, 피클과 → 마키와, 피클이에요 → 마키예요, 피클이나 → 마키나, 피클이랑 → 마키랑, 피클이라는 → 마키라는, 피클이면 → 마키면. 정규식으로 바꾼 뒤 바뀐 한국어 문장을 하나씩 읽는다. 2026-12-01에 시험 삼아 한 번 바꿔 봤을 때 서식 지정자 어긋남 0, 깨진 조사 0이었다(그 변경은 원복했다).
   - 화면에서 실행 파일 이름이나 경로를 말하는 문구("Picky.app을 다시 설치해 주세요")는 단계 4 전까지 실제 파일 이름과 맞아야 한다. 이런 문구는 앱 이름 상수(단계 1)에서 실제 번들 파일 이름을 읽어 넣게 바꾼다.
   - 명령을 그대로 인용하는 문구는 새 명령으로 바꾼다(`docky maki-create`). 단계 1에서 이미 동작한다.
2. **표시 이름.** `CFBundleDisplayName`과 `CFBundleName`을 Docky로 바꾼다. 실행 파일과 `PRODUCT_NAME`, 번들 ID는 그대로 둔다. Finder와 `/Applications`에는 여전히 `Picky.app`으로 보인다. 단계 4까지의 알려진 불일치다.
3. **아이콘과 에셋.** 앱 아이콘(`Picky/Assets.xcassets/AppIcon.appiconset`), 메뉴바 글리프, PWA 아이콘, 파비콘, OG 이미지.
4. **에이전트.** 런타임 계약, 시스템 프롬프트 섹션, 도구 설명과 결과 문장, 프롬프트 빌더, `contracts/prompts/`, 번들 스킬 본문. 모델이 Docky와 Maki로 말하고, 명령은 `docky maki-*`를 쓰게 한다. 옛 명령을 모델에게 알려 주지 않는다(별칭은 사람과 옛 스크립트를 위한 것이다). 메인 에이전트 도구 이름도 여기서 바꾼다. 그 전에 10절 "세션 기록 속 옛 도구 이름"과 3절 "시스템 프롬프트 섹션 이름"의 확인을 끝낸다.
5. **스킬과 확장 이름.** `docky-cli`, `docky-device`, `docky-chrome`, `docky-ui-customise`, `docky-handoff`로 설치하고 관리 사본 `picky-*`를 지운다. `/handoff-to-picky`는 별칭으로 남긴다.
6. **CLI 도움말 뒤집기.** `maki-*`와 `docky`를 보이고, `pickle-*`와 `picky`를 숨긴다. `picky`로 부르면 표준 오류에 한 줄 안내를 낸다. 스크립트 출력(표준 출력)은 바꾸지 않는다.
7. **설정 키 전환.** 저장을 `makiAgent.*`로 바꾸고 불러올 때 옛 키를 옮긴다. `picky settings-*`의 노출 목록(`agentd/src/features/core-settings/cli-exposure.ts`, `Picky/App/Settings/PickySettingsCLIExposure.swift`)은 두 키를 모두 받는다.
8. **기본 이름.** 메인 에이전트 기본 이름과 가상 회의 기본 페르소나를 Docky로 바꾼다. 저장된 이름이 정확히 옛 기본값 "Picky"이면 기본값을 따르는 것으로 보고 같이 바꾼다. 사용자가 직접 지은 이름은 두지 않는다.
9. **받아쓰기 어휘.** "Docky", "도키"를 넣는다. "Picky", "피키"는 호환 기간 동안 같이 둔다(사용자가 습관대로 부를 수 있다).
10. **PWA.** 매니페스트 이름과 아이콘, 문구, `localStorage` 키 이전. 홈 화면에 이미 설치한 PWA의 이름이 바뀌는지 iOS Safari와 Android Chrome에서 확인하고, 안 바뀌면 원격 페이지에 다시 설치하는 방법을 안내한다.
11. **새 도메인과 웹사이트.** 새 도메인에 사이트를 열고, `picky.day`의 모든 경로를 같은 경로로 301 리다이렉트한다. 매뉴얼, 블로그, 가이드 캡션, 개인정보처리방침. Hub 가이드 미디어(212개)와 런치 영상은 새 이름과 아이콘으로 다시 렌더한다.
12. **백엔드.** 6.1절 5번에서 안 했으면 여기서 한다. Worker와 D1 이름, `appName`, 쿠키 접두어, `api.<새 도메인>`, Google OAuth 앱의 이름과 도메인과 개인정보처리방침 링크. OAuth 앱은 브랜딩 재검증을 받아야 하고, 그동안 동의 화면에 경고가 뜰 수 있다. 앱에 연결되기 전에 끝내는 게 가장 좋다.
13. **설명 문서.** `design/UX_WRITING.md` 용어표, `docs/user-manual.md`, `docs/i18n.md`의 예시.

검증: 문구 카탈로그 검사(`scripts/check-localizations.sh`), 관련 Xcode 테스트, agentd 테스트, 프롬프트 계약 테스트, Hub 가이드 렌더 결과 검수, 웹사이트 `pnpm check`, 실제 앱 화면 확인(VM UI 게이트).

완료 조건: 앱, 폰, 에이전트 답변, 웹사이트에서 사용자가 Picky나 Pickle을 보지 않는다. 예외는 Finder의 `Picky.app` 파일 이름과 macOS가 보여 주는 권한 목록뿐이다.

되돌리기: 문구와 에셋만 바뀐 릴리즈다. 설정 키는 옛 키도 읽으니 이전 릴리즈로 돌아가도 동작한다.

### 6.3 단계 3: 내부 이름 변경 (사용자 눈에는 변화 없음)

코드, 파일, 저장소를 한 번에 바꾼다. 다른 작업과 충돌이 크므로 **작업 동결 기간**을 잡고 한다.

1. **준비.** 동결 공지. 열린 작업을 모두 커밋하거나 정리한다. 바꾸기 전 기준으로 전체 테스트와 VM UI 게이트를 통과시킨다.
2. **치환 표.** 순서가 중요하다. 긴 이름부터 바꾼다(`PickyTests` → `DockyTests`를 `Picky` → `Docky`보다 먼저). 대소문자 변형을 모두 넣는다: `Picky`/`picky`/`PICKY`, `Pickle`/`pickle`/`PICKLE`, `Pickles`, `피클`/`피키`. `legacy-names` 모듈과 그 테스트, 이 문서, 9절의 허용 목록은 제외한다.
3. **기계적 치환을 영역별 커밋으로.** (a) 디렉터리와 파일 이름, Xcode 프로젝트, 타깃, 스킴, (b) Swift 식별자, (c) TypeScript 식별자, (d) 앱-데몬 프로토콜 메서드와 필드, (e) 환경변수, (f) 계약 fixture 재생성(`pnpm --dir agentd run gen:contracts` 등 생성기 사용), (g) 스크립트, 문서, `.agents/skills`, `AGENTS.md`, (h) `third-party/watchlist.json`. 각 커밋은 동작을 바꾸지 않는다. 치환 커밋 해시를 `.git-blame-ignore-revs`에 넣는다.
4. **프로토콜 이름.** 앱, Host, 데몬, PWA는 같은 번들에서 함께 나가므로 한 번에 바꾼다. 앱 밖에서 부르는 것만 옛 이름을 받는다: Pi 핸드오프 확장(`createPickleFromHandoff`), 크론 잡 러너, 캐시된 옛 PWA(재로드 전 한 번). 저장된 세션 파일의 필드 이름이 바뀌면 불러올 때 옮긴다(`agentd/src/protocol-session-fields.ts`의 필드 표와 생성기를 거친다).
5. **로그 subsystem과 큐 라벨.** 이 단계에서 `com.jonghakseo.docky.*`로 바꿔도 된다. 사용자 데이터가 아니다.
6. **GitHub 저장소 이름.** `Jonghakseo/picky` → `Jonghakseo/docky`. GitHub가 옛 주소를 리다이렉트한다. 로컬 체크아웃 폴더 이름, Pi 프로젝트 메모리와 프로젝트 크론 잡이 새 Git 정체성에서 이어지는지 확인한다.
7. **빌드 경로.** `~/Library/Caches/Picky/AgentDD` → `…/Docky/AgentDD`. 옛 DerivedData는 옮기지 않고 새로 빌드한다(AGENTS.md: 모듈 캐시에 절대 경로가 들어 있다). 옛 경로는 `lsregister -u -R`로 등록을 지운 뒤 삭제한다.

검증: 전체 Xcode 빌드와 테스트, `pnpm --dir agentd run test:ci`, 아키텍처 가드, pre-push 전체 검사, VM UI 게이트. 기계적 치환이라 행동 테스트는 새로 만들지 않는다. 기존 테스트가 모두 그대로 통과하는 것이 증거다.

완료 조건: 9절 가드에서 허용 목록 밖의 옛 이름이 0이다. 단, 번들 ID와 데이터 폴더처럼 단계 4에서 바뀌는 정체성 값은 단계 1의 이름 상수 한 곳에만 남는다.

되돌리기: 커밋 단위로 되돌린다. 사용자 데이터에 닿는 변경이 없다(4번의 세션 필드 이전은 예외라서 따로 커밋하고 옛 이름도 읽게 한다).

### 6.4 단계 4: 정체성 이전 (Picky.app → Docky.app)

두 릴리즈가 한 쌍으로 나간다.

**릴리즈 C: 브리지 Picky.** 옛 피드(`dl.picky.day/appcast.xml`)로 나가는 마지막 Picky다. 번들 ID는 그대로라 Sparkle이 평소처럼 설치한다.

**릴리즈 D: 첫 Docky.** 새 번들 ID, `PRODUCT_NAME = Docky`, 새 피드(`dl.<새 도메인>/appcast.xml`), 같은 EdDSA 공개키. 데이터 이전 코드는 Docky가 가진다. 브리지는 설치와 인계만 한다. 그래야 Picky를 거치지 않고 Docky를 직접 내려받은 사용자에게도 같은 이전이 돈다.

```mermaid
sequenceDiagram
  participant P as 브리지 Picky
  participant D as Docky
  participant FS as 디스크와 시스템
  P->>P: 시작 시 "Picky가 Docky로 바뀝니다" 안내
  P->>FS: Docky 내려받기, 팀 ID와 EdDSA 서명 확인
  P->>FS: /Applications/Docky.app 설치
  P->>P: Host와 데몬 정상 종료, 로그인 항목 해제
  P->>D: Docky 실행 (이전 요청 표시)
  D->>FS: 이전 잠금 획득, Picky가 안 떠 있는지 확인
  D->>FS: 데이터 폴더 이동, 옛 자리에 링크
  D->>FS: Keychain, UserDefaults, 경로 값, LaunchAgent, CLI 래퍼, 스킬 갱신
  D->>FS: 이전 완료 표시 기록
  D->>D: 권한 다시 허용받기 화면
  P-->>FS: 완료 표시를 본 뒤 Picky.app을 휴지통으로
```

Docky의 첫 실행 이전 순서는 다음과 같다. 각 단계는 다시 실행해도 같은 결과가 나와야 한다(중간에 꺼져도 다음 실행이 이어서 한다).

1. **잠금과 상호 배제.** 이전 잠금 파일을 잡는다. Picky의 Host가 떠 있으면(연결 정보 파일과 포트 17631) 이전하지 않고 Picky를 종료해 달라고 안내한다.
2. **데이터 폴더.** `Application Support/Picky`를 같은 볼륨 안에서 `Docky`로 이름만 바꾸고(원자적 이동, 회의 녹음이 커도 복사하지 않는다), 옛 자리에 `Picky → Docky` 심볼릭 링크를 만든다. 옛 절대 경로를 들고 있는 모든 것(Pi 세션, 사용자 스크립트, 크론)이 계속 열린다.
3. **앱이 가진 경로 값.** `picky.json`, 코어 설정의 기본 작업 폴더, 세션 작업 폴더처럼 앱이 쓴 값만 새 경로로 고친다. Pi 세션 파일은 건드리지 않는다.
4. **Keychain.** A안이면 할 일이 없다. B안이면 브리지가 넘긴 항목을 확인하고, 옛 항목은 완료 표시 뒤 지운다.
5. **UserDefaults.** `com.jonghakseo.picky` 도메인의 `picky.*` 키를 `docky.*`로 한 번 복사한다.
6. **시스템 등록.** 크론 LaunchAgent의 `PI_CRON_PI_BIN`, node 경로, PATH를 새 경로로 고친다(`moveToBundledPi`의 규칙과 같이 실행 중인 잡이 없을 때만). `/usr/local/bin/docky`를 설치하고 `/usr/local/bin/picky`를 같은 CLI를 부르는 래퍼로 다시 쓴다. 로그인 항목을 Docky로 등록한다.
7. **Pi 쪽.** 관리 스킬과 확장을 새 이름으로 다시 설치하고 옛 관리 사본을 지운다.
8. **완료 표시.** 데이터 폴더 안에 이전 기록(시각, 원래 버전, 단계별 결과)을 남긴다.
9. **권한.** 화면 녹화, 마이크, 음성 인식, Apple Events, 손쉬운 사용, 알림을 다시 허용받는 화면. 사용자는 "왜 또 묻는지"를 알아야 하므로 이름이 바뀌어서라는 한 문장을 같이 보여 준다(문구는 UX writing 검토).
10. **폰.** 페어링과 Web Push 키는 데이터 폴더에 있어서 그대로 이어진다. PWA 주소는 사용자의 Tailscale이나 Cloudflare 주소라 바뀌지 않는다.

**옛 피드 운영.** 옛 피드는 브리지 릴리즈를 최신으로 계속 내보낸다. 브리지보다 오래된 모든 Picky가 다음 업데이트 확인에서 브리지를 받는다. 더 오래된 GitHub 피드(`gh release … auto-update`, `docs/private-distribution-migration.md`)도 같은 브리지를 가리키게 한다.

**알려진 경계 상황과 처리.**

| 상황 | 처리 |
| --- | --- |
| 사용자가 업데이트를 미룬다 | 옛 Picky는 계속 동작한다. 호환 기간 동안 브리지 안내가 업데이트 창에 계속 뜬다. |
| Docky를 웹에서 직접 받았고 Picky도 있다 | Docky 첫 실행이 같은 이전을 한다. Picky가 떠 있으면 종료를 안내한다. |
| 이전 뒤 사용자가 휴지통이나 다른 폴더의 옛 Picky를 연다 | 브리지 Picky는 완료 표시를 보면 "Docky를 여세요"만 보여 주고 끝난다. 브리지보다 오래된 사본은 이 검사가 없다. 포트 17631이 이미 쓰이고 있어 Host가 뜨지 않는 것으로 막히지만, Docky가 꺼져 있으면 옛 사본이 새 데이터를 열 수 있다. 드문 경우라 알려진 한계로 기록하고, Docky가 데이터 형식 버전을 올려 옛 앱이 읽지 않게 한다. |
| 사용자가 `Picky.app` 이름을 바꿔 두었다 | 브리지는 자기 경로를 기준으로 휴지통에 넣는다. Docky는 항상 `/Applications/Docky.app`에 설치한다. `/Applications`에 쓸 수 없으면 `~/Applications`를 쓰고 알린다(S2에서 확인). |
| 이전 중 전원이 꺼졌다 | 잠금과 단계별 기록으로 다음 실행이 이어서 한다. 데이터 폴더 이동은 이름 바꾸기 한 번이라 반쯤 옮겨진 상태가 없다. |
| 이전이 실패했다 | 완료 표시가 없으면 브리지는 Picky.app을 지우지 않는다. 링크를 지우고 폴더 이름을 되돌리면 Picky가 그대로 열린다(Docky의 "이전 되돌리기" 메뉴와 진단 번들에 이 절차를 넣는다). |

검증: Tart VM에서 다음 시나리오를 모두 돈다. 옛 stable Picky 설치, 데이터 만들기(세션, 회의 녹음, Vault 항목 수백 개, 연결 토큰, 크론 잡, 폰 페어링, 로그인 항목, `/usr/local/bin/picky`) → Sparkle로 브리지 → Docky 설치와 이전 → 모든 데이터가 묻지 않고 열리는지, 크론 잡이 도는지, `picky pickle-list`와 `docky maki-list`가 같은 결과인지, 권한 재허용 흐름, 옛 Picky를 다시 열었을 때. 위 표의 상황마다 한 번씩. 새 사용자의 깨끗한 Docky 설치도 한 번.

완료 조건: 위 시나리오가 모두 통과하고, 사용자가 다시 해야 하는 일이 권한 허용뿐이다.

### 6.5 단계 5: 호환 제거

8절의 종료 조건을 만족하면 진행한다.

1. **사용자 글 먼저.** Docky가 크론 잡 프롬프트, 메모리, 사용자 스크립트(알 수 있는 범위)에 남은 `picky` 명령과 `pickle-*` 명령을 찾아 고칠 목록을 보여 준다. 메모리는 메모리 정리 검토로 올리고, 크론 잡은 바꾸기 전과 후를 보여 준 뒤 사용자가 확인하면 바꾼다. 확인하지 않은 것은 그대로 두고 안내만 남긴다.
2. **저장된 링크 다시 쓰기.** Docky 저장소(세션, 수신함, 회의)의 `picky://`를 `docky://`로 한 번 고쳐 쓴다.
3. **지우는 것.** `legacy-names` 모듈 전체, `picky://` 등록, `/usr/local/bin/picky`와 `picky-pi` 래퍼, `pickle-*` 별칭, `PICKY_*` 읽기, `pickleAgent.*`와 `pickyScope` 읽기, 설치 마커의 옛 값, `/handoff-to-picky`, 받아쓰기 어휘의 Picky와 피키, `Application Support/Picky` 링크(링크를 지우기 전에 그 경로를 가리키는 LaunchAgent와 설정이 없는지 확인), B안이면 옛 Keychain 항목, UserDefaults의 옛 도메인 파일.
4. **외부.** `picky.day` 리다이렉트는 D10에 따라 유지하거나 정리한다. 옛 피드는 브리지 하나만 남긴 정적 파일로 둔다(남이 바꿀 수 없게 도메인을 계속 소유하는 동안).
5. **가드를 실패 모드로.** 9절 가드의 기준값을 0으로 하고 경고를 실패로 바꾼다.

## 7. 데이터 이전 원칙 요약

- 복사하지 않고 옮긴다. 옮긴 자리에 링크를 둬서 옛 경로를 쓰는 모든 것이 계속 동작한다.
- 사용자가 쓴 글(프롬프트, 메모리, 스크립트)은 자동으로 고치지 않는다. 별칭으로 받고, 고칠 때는 보여 주고 확인받는다.
- 비밀값은 파일, 로그, 프로세스 인자로 내보내지 않는다.
- 모든 이전 단계는 다시 실행해도 같은 결과가 나오게 만들고, 단계별 결과를 기록한다.
- 이전 코드는 Docky가 가진다. 브리지는 설치와 인계만 한다.

## 8. 호환 기간과 종료 조건

- **시작:** 릴리즈 D(첫 Docky)가 stable로 나간 날.
- **종료 조건(모두 만족):**
  1. 시작부터 D9에서 정한 기간(추천 6개월)이 지났다.
  2. 옛 피드(`dl.picky.day/appcast.xml`) 요청이 4주 연속 주당 거의 0이다. 브리지 이전 버전의 요청을 따로 세려면 요청에서 앱 버전을 알아야 한다. Sparkle이 보내는 User-Agent에 앱 이름과 버전이 들어 있는지는 S2에서 확인하고, 들어 있으면 `scripts/dl-stats.sh`를 확장한다. 없으면 브리지 이전 버전과 이후 버전의 피드 요청 총량 변화로 판단한다.
  3. Docky의 진단 번들에서, 호환 경로(옛 CLI 이름, 옛 스킴, 옛 설정 키)가 쓰인 횟수를 로컬 로그로 보여 줄 수 있다. 원격으로 모으지 않는다. 메인테이너 자신의 Mac에서 4주 동안 0인지 확인한다.
- 종료 조건을 만족하지 못하면 단계 5를 미루고, 남은 경로를 쓰는 곳을 먼저 찾아 고친다.

## 9. 흔적 0을 확인하는 방법

- **이름 가드.** `scripts/architecture-rules/`에 규칙을 하나 더한다. 저장소 전체에서 `picky`, `pickle`, `피키`, `피클`(대소문자 무시)을 세고, 허용 목록 밖에서 기준값보다 늘면 실패한다. 단계 1에서 경고 모드로 지금 값을 기준으로 고정하고, 단계가 끝날 때마다 기준값을 낮춘다. 단계 5에서 0과 실패 모드가 된다. `platform-coupling.js`의 래칫과 같은 방식이다.
- **허용 목록(끝까지 남는 것).** `legacy-names` 모듈과 그 테스트(단계 5에서 삭제), 이 문서, 릴리즈 노트와 CHANGELOG의 과거 항목, Git 이력. 그 밖의 문서는 과거 결정을 설명하더라도 새 이름으로 쓰고, 필요하면 "옛 이름 Picky"라고 한 번만 적는다.
- **사용자 Mac 점검.** 단계 5 뒤 VM에서 `mdfind -name Picky`, `ls ~/Library/{Application Support,Caches,Logs,LaunchAgents,Preferences} | grep -i picky`, `security dump-keychain | grep -i picky`, `defaults domains | tr ',' '\n' | grep -i picky`, `~/.pi` 아래 관리 사본을 확인한다. 사용자가 직접 쓴 글과 Pi 세션 기록 안의 옛 이름은 사용자 데이터라 대상이 아니다.

## 10. 위험과 알려진 한계

| 위험 | 영향 | 대응 |
| --- | --- | --- |
| Docky 이름 충돌(D1) | 상표 분쟁, 검색에서 다른 앱에 묻힘 | 0단계 게이트. 바뀌어도 이 계획은 그대로 쓴다. |
| 권한 재허용 | 모든 사용자가 한 번씩 권한을 다시 줘야 한다. 화면 녹화는 앱을 다시 시작해야 적용된다. | 6.4절 9번의 안내 화면. 피할 방법은 없다. |
| Keychain A안이 안 됨 | B안은 브리지 구현이 복잡하다. | S1을 0단계에서 끝낸다. |
| 브리지보다 오래된 Picky 사본 | 이전 뒤 데이터를 열 수 있다. | 6.4절 표. 데이터 형식 버전을 올려 막는다. |
| 홈 화면 PWA 이름 | 브라우저에 따라 다시 설치해야 바뀐다. | 단계 2에서 확인하고 안내한다. |
| 단계 3 충돌 | 동결 중 다른 작업이 멈춘다. | 날짜를 정해 짧게(하루 안) 끝낸다. 영역별 커밋이라 중간에 멈춰도 빌드가 깨지지 않게 한다. |
| 프롬프트 캐시 | 단계 2에서 시스템 프롬프트가 바뀌어 모든 세션이 한 번 캐시를 다시 쓴다. | 릴리즈 노트에 적는다. 한 번뿐이다. |
| 세션 기록 속 옛 도구 이름 | 도구 이름을 바꾼 뒤 이어 쓰는 세션은 기록에 옛 도구 호출이 남아 있다. 프로바이더가 지금 도구 목록에 없는 이름의 과거 호출을 받아주는지 확인하지 않았다. | 단계 2 전에 Anthropic과 OpenAI 요청으로 확인한다. 거부되면 옛 도구 이름을 숨은 별칭으로 도구 목록에 남기거나, 이미 있는 세션만 옛 이름을 쓴다. |
| Google OAuth 재검증 | 검증 기간에 동의 화면 경고 | 백엔드가 앱에 연결되기 전에 끝낸다. |
| 옛 도메인 | 놓으면 남이 사서 옛 사용자를 노릴 수 있다(업데이트는 서명 검증으로 막히지만 웹페이지는 아니다). | D10. |

## 11. 인벤토리를 다시 뽑는 방법

이 문서의 숫자는 아래 명령으로 다시 확인한다. `rg`의 `-h`는 도움말이므로 파일 이름을 빼려면 `--no-filename`을 쓴다.

```bash
# 저장소 전체
git ls-files | wc -l
git grep -il picky | wc -l
git grep -io picky | wc -l
git ls-files | grep -ic picky; git ls-files | grep -ic pickle

# 정체성
git grep -ohE "com\.jonghakseo\.[A-Za-z0-9.\-]+" | sort | uniq -c | sort -rn

# 문구 카탈로그 (값에 이름이 든 키 수와 값 수, 주석과 키는 세지 않는다)
python3 - <<'EOF'
import json,re
d=json.load(open('Picky/Resources/Localizable.xcstrings'))['strings']
p=re.compile(r'Picky|Pickle|피클|피키')
def vals(o):
    if isinstance(o,dict):
        for k,v in o.items():
            if k=='stringUnit': yield v.get('value','')
            else: yield from vals(v)
    elif isinstance(o,list):
        for x in o: yield from vals(x)
hits=[[x for x in vals(v.get('localizations',{})) if p.search(x)] for v in d.values()]
print(sum(1 for h in hits if h), sum(len(h) for h in hits))
EOF

# CLI 명령
rg -o --no-filename "command\(\s*['\"][a-z0-9-]+" agentd/src/cli.ts agentd/src/cli | sed -E "s/.*['\"]//" | sort -u | grep -c pickle

# URL 스킴 경로, 환경변수, 설정 키
rg -o --no-filename 'picky://[a-z-]+' Picky agentd/src agentd/web/src pi-skills | sort | uniq -c
rg -o --no-filename '\bPICKY_[A-Z0-9_]+' | sort -u | wc -l
rg -o --no-filename "['\"]pickleAgent\.[A-Za-z]+['\"]" | sort -u

# 사용자 Mac (메인테이너 확인용)
ls ~/Library/Application\ Support/Picky
plutil -p ~/Library/LaunchAgents/dev.pi.cron.plist | grep -i picky
grep -c picky ~/.pi/agent/cron/jobs.json
ls ~/.pi/agent/skills ~/.pi/agent/extensions | grep -i picky
```
