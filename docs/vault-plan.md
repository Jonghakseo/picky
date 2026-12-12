# Vault (인증 정보) 기획서

- 버전: 0.2
- 작성일: 2026-11-13 (KST)
- 상태: 1차(API 토큰 항목의 보관, 제어, 승인, HTTP 대행, 2026-11-13)와 2차(웹 로그인, 브라우저 채우기, OTP, 2026-11-14)를 구현했다. 범위, 계약, 상태 전이, 모델 검증은 [vault-implementation.md](vault-implementation.md)에 있다. 3차(가져오기 가운데 Chrome 바로 읽기와 내보낸 파일, 2026-11-14)도 구현했다. 목록에 남은 항목의 사용 설정을 한 번에 바꾸는 일괄 변경과 가져올 때 새 항목의 사용 설정을 고르는 것도 넣었다(구현 문서 12절). 목록 조회, 사용 설정 변경, 항목 삭제와 추가는 `picky vault-list`, `picky vault-set`, `picky vault-remove`, `picky vault-add`로도 한다(구현 문서 13절). API 토큰은 보낼 곳을 정하지 않고 저장할 수 있고, 그런 토큰은 명령의 환경 변수로도 쓴다(`vault_run_command`, 구현 문서 14절. 6.5의 일회용 표 대신 도구가 직접 실행한다). 항목에는 언제 쓰는지 적는 "용도"를 둘 수 있고, 에이전트가 턴마다 읽는다(구현 문서 16절). 1Password 연결, 명령 실행, 일회성 요청 카드, 0단계는 아직이다. Google Authenticator 일괄 가져오기와 1Password의 OTP 연결도 아직이다. 화면 시안은 [16절](#16-화면-시안)에 있다.
- 기준(2026-11-14, 사용자 결정): 사용자 편의가 일부 비밀번호나 인증 정보가 평문으로 드러날 가능성보다 앞선다. 값을 에이전트에게 돌려주는 명령과 도구를 두지 않는 원칙은 그대로 두고, 그 밖의 선택은 편의 쪽으로 한다. 이 문서의 6.2(채우기와 제출을 묶고 탭을 막는다), 10절(OTP 승인이 두 번째 단계 노릇)처럼 반대로 적힌 곳은 [vault-implementation.md](vault-implementation.md) 10.1이 우선한다.
- 0.2에서 바뀐 것(2026-11-13, 사용자 요청): Chrome에서 파일 없이 바로 읽는 가져오기를 넣었다([7.3](#73-chrome)). OTP 등록을 Picky에게 맡기는 길을 넣었다([7.4](#74-otp-시드)).
- 코드 조사 기준: Picky `242d7d435`, t3code `pingdotgg/t3code` `5c6f2f1`

이 문서는 2026-11-13 대화에서 정한 방향과 그때 확인한 사실을 모은 것이다. 구현, 앱 재실행, 배포를 요청하지 않는다. 단계([11절](#11-단계))마다 사용자가 진행을 정한다. 확인하지 못한 것은 [13절](#13-출시-전에-재야-할-것)에 따로 적었고, 본문에서도 그렇게 표시한다.

## 1. 왜 필요한가

에이전트가 일을 끝내려면 로그인과 토큰이 필요하다. 지금은 세 가지 길뿐이다. 사용자가 값을 대화에 붙여 넣거나, `mcp.json`에 평문으로 적거나, 에이전트가 사용자의 셸 환경(`gh`, `aws` 로그인)을 그대로 쓴다. 붙여 넣은 값은 대화 기록에 남는다. 어느 에이전트가 무엇을 썼는지 알 길이 없다. 사용자가 자리에 없으면 로그인이 필요한 일은 멈춘다.

Vault는 세 가지를 한다.

1. 사용자의 인증 정보를 Hub의 한 화면에 보관한다.
2. 에이전트가 값을 받지 않고도 그 정보를 쓰게 한다. Picky가 값을 대신 넣는다.
3. 항목마다 누가, 어떤 승인을 거쳐 쓸 수 있는지 사용자가 정한다.

같은 원리가 이미 하나 있다. Google 커넥터는 토큰을 primary 데몬이 쥐고, 도구가 Google REST를 대신 호출한다. 모델은 값을 보지 않는다(`agentd/src/features/connectors/access.ts`). Vault는 이 방식을 사용자가 고른 임의의 서비스로 넓힌다.

## 2. 정한 방향

| 항목 | 결정 |
| --- | --- |
| 위치 | Hub에 새 페이지를 둔다. 영어 이름은 Vault, 한국어 이름은 "인증 정보"를 제안한다. "인증"만 쓰면 로그인 행위나 프로바이더 계정과 헷갈린다. 이름은 `picky-ux-writing` 검수 전이다. |
| 보관 대상 | 웹 로그인(아이디와 비밀번호), API 토큰, OTP 시드, 그 밖의 민감한 값. |
| 출처 | Picky에 직접 저장, 1Password 항목 연결(참조만 저장), Chrome에 저장한 비밀번호 가져오기(바로 읽기가 기본, 내보낸 파일은 다른 길). |
| 사용 주체 | 항목마다 피키만, 피클만, 둘 다 가운데 고른다. 피클을 하나씩 지정하지 않는다. |
| 승인 | 항목마다 물어보고 쓰기, 알리고 N초 뒤 사용, 바로 쓰기 가운데 고른다. 물어보고 쓰기는 답이 없을 때 계속 기다릴지 N초 뒤 거절할지 정한다. |
| OTP | TOTP를 내장한다. 승인 설정은 비밀번호와 따로 둔다. |
| 값 반환 | 에이전트에게 값을 돌려주는 명령과 도구는 만들지 않는다. 이름만 보여 주는 목록과 "쓰는" 동작만 있다. 명령에 쓰는 동작은 값을 그 명령의 환경에 넣는다. 모델은 값을 받지 않지만 명령은 읽을 수 있다(6.5). |
| 1Password CLI 지침 | `op` 사용법을 담은 번들 스킬은 Vault와 별개로 먼저 낼 수 있다. Vault를 대신하지는 못한다([7.2](#72-1password)). |
| 하지 않는 것 | 로컬 프록시로 요청을 가로채 값을 끼워 넣는 방식, 피클별 개별 허용. Infisical 연동은 요구가 생기면 넣는다. |

## 3. 지금 상태

### 3.1 이미 있는 것

| 있는 것 | 위치 | Vault에서 쓰는 곳 |
| --- | --- | --- |
| 값을 쥐고 대신 호출하는 구조 | `agentd/src/features/connectors/` | HTTP 대행의 원형 |
| "메인만" 스코프 | `agentd/src/runtime/picky-mcp.ts`의 `pickyScope`(`"all" \| "main"`, 실행 대상 `"main" \| "pickle"`) | 사용 주체 설정. "피클만"을 더하면 된다 |
| 쓰기 전 확인 | `askUserToAllow`(`agentd/src/runtime/picky-connectors-extension.ts`). Gmail 도구가 쓴다 | 승인 창 |
| 대화상자 시간 제한 | `agentd/src/runtime/extension-ui-bridge.ts`. `timeout`이 지나면 취소로 끝난다 | N초 뒤 거절 |
| N초 뒤 허용 또는 거절 카드 | `Picky/DeviceControl/PickyChromeAutoAllow.swift`, `Picky/HUD/Toast/PickyHUDChromeAutoAllowPanel.swift`(Chrome 연결 승인용, `2e9eda7f6`) | 알리고 N초 뒤 사용. 같은 말과 같은 모양을 쓴다 |
| 폰에서 답하기 | gateway의 `session.answer`가 `answerExtensionUi`로 간다(`agentd/src/gateway/command-router.ts`). PWA가 `confirm`, `select`, `input`, `askUserQuestion`을 그린다(`agentd/web/src/room/policy/question.ts`) | 자리에 없을 때 승인 |
| 브라우저 입력 | `picky chrome`의 `fill`, `type_text`(`agentd/src/cli/chrome-cli.ts`) | 브라우저 채우기 |
| 호출자가 실린 요청 | 수신함 도구. 데몬이 Host가 건 링크로 `sessionId`를 실어 보낸다(`agentd/src/application/inbox-access.ts`, `agentd/src/host/completion-links.ts`) | 사용 주체 판정 |
| 비밀값 가리기 | `redactSecrets`(`agentd/src/features/memory-dreaming/principles.ts`), MCP 편집 화면의 마스킹(`agentd/src/domain/mcp-server-config.ts`) | 기록에서 값 지우기 |
| Hub 페이지 목록 | `Picky/Hub/PickyHubPage.swift`(13개) | 새 페이지 |

### 3.2 먼저 막아야 할 구멍

Vault를 얹기 전에 지금 구조의 두 곳이 "에이전트에게 값을 쥐어주지 않는다"와 어긋난다.

**커넥터 토큰이 Keychain에서 확인 창 없이 읽힌다.** agentd는 `security` CLI로 Keychain에 쓴다(`agentd/src/platform/keychain.ts`). 임시 항목을 같은 방식으로 쓰고 다른 프로세스에서 `security find-generic-password -w`로 읽어 보니 창 없이 읽혔다. Google refresh token도 같은 방식으로 저장하므로 피클의 bash 한 줄로 꺼낼 수 있다. 실제 토큰은 읽지 않았다.

**`getConnectorAccess`가 토큰을 돌려준다.** `withToken`을 주면 Google access token이 답에 실린다(`agentd/src/features/connectors/handlers.ts`). 핸들러와 `agentd/src/host/` 어디에도 호출자 제한이 없다. 피클의 데몬 자신이 `agentd-connection.json`과 CLI용 `sendCommand`로 이 명령을 보낸다(`RemoteConnectorsAccess`). 그 파일은 0600이지만 피클의 bash가 같은 사용자다. 클라이언트 프로필(`core`, `desktop`)은 방송 이벤트만 가른다. 코드로만 확인했고 실행하지는 않았다.

피클의 bash에는 샌드박스가 없다. `agentd/src`에서 `sandbox`로 찾은 것은 iframe CSP와 "instruction, not a sandbox"라는 문구뿐이다.

## 4. 항목

항목 하나는 이름, 종류, 값의 출처, 사용 설정([5절](#5-항목별-제어))으로 이뤄진다.

| 종류 | 담는 것 | 주로 쓰는 경로 |
| --- | --- | --- |
| 웹 로그인 | 사이트 주소, 아이디, 비밀번호, 선택으로 OTP | 브라우저 채우기 |
| API 토큰 | 값, 허용 호스트, 값을 붙일 자리(헤더 이름과 형식), 선택으로 허용할 메서드와 경로 | HTTP 대행 |
| 그 밖의 값 | 이름과 값 | 명령 실행, MCP 서버 값 |

값의 출처는 둘이다.

- **Picky 저장.** 값을 Picky가 보관한다([8절](#8-저장과-구조)).
- **1Password 연결.** `op://vault/item/field` 참조만 저장하고 쓸 때마다 1Password에서 읽는다.

항목의 대상(사이트 주소, 허용 호스트)은 사용자가 정하거나 가져온 값에서 온다. 에이전트는 바꾸지 못한다. 채우기와 HTTP 대행은 이 대상과 맞을 때만 동작한다.

## 5. 항목별 제어

### 5.1 설정

| 설정 | 값 | 기본값 |
| --- | --- | --- |
| 에이전트 사용 | 켬, 끔 | 직접 추가한 항목은 켬. 가져온 항목은 끔 |
| 사용 주체 | 피키만, 피클만, 둘 다 | 둘 다 |
| 승인 | 물어보고 쓰기, 알리고 N초 뒤 사용, 바로 쓰기 | 알리고 5초 뒤 사용 (2026-11-14 사용자 결정으로 바뀜. 처음 기획은 물어보고 쓰기) |
| 답이 없을 때 | 계속 기다림, N초 뒤 거절 | 계속 기다림 |
| OTP 승인 | 위 승인과 같은 선택지 | 알리고 5초 뒤 사용 (2026-11-14 사용자 결정으로 바뀜. 처음 기획은 물어보고 쓰기) |

"답이 없을 때"는 물어보고 쓰기에서만 보인다. Chrome에서 수백 개가 한꺼번에 들어오므로 가져온 항목은 꺼 두고, 에이전트에게 열 항목만 사용자가 체크한다.

사용자가 말한 네 선택지(허용, 비허용, N초 후 허용, N초 후 거절)는 두 축으로 나뉜다. "묻는가"와 "답이 없으면 어떻게 되는가"다.

| 사용자가 말한 선택지 | 이 문서의 설정 | 구현 상태 |
| --- | --- | --- |
| 허용 | 승인 = 바로 쓰기 | 새로 만들 것 없음 |
| 비허용 | 에이전트 사용 = 끔 | 새로 만들 것 없음 |
| N초 후 거절 | 승인 = 물어보고 쓰기, 답이 없을 때 = N초 뒤 거절 | 대화상자 `timeout`으로 된다 |
| N초 후 허용 | 승인 = 알리고 N초 뒤 사용 | 대화상자 경로에는 없다. Chrome 연결 승인 카드에 같은 동작이 있다 |

"N초 후 허용"은 승인이 아니다. 사용자가 자리에 없으면 바로 쓰기와 결과가 같다. 지켜보는 동안 멈출 기회를 주는 기능이라 이름을 "알리고 N초 뒤 사용"으로 두고, 화면에서도 바로 쓰기 쪽 묶음에 둔다.

### 5.2 승인 창

승인 창은 Gmail 확인과 같은 대화상자 경로로 띄운다. 그러면 HUD와 폰 PWA에서 모두 답할 수 있다.

보여 주는 것은 네 가지다. 항목 이름, 요청한 쪽(피키 또는 피클 이름), 대상(사이트나 호스트, 명령 실행이면 명령), 보호 수준([6절](#6-사용-경로)).

답은 네 가지다.

| 답 | 결과 |
| --- | --- |
| 이번만 | 이 한 번만 쓴다 |
| 이 피클에서는 계속 허용 | 같은 피클의 같은 항목 요청은 다시 묻지 않는다. 피클을 지우거나 Picky를 다시 시작하면 풀린다(처음 이름은 "이 피클이 끝날 때까지"였다. 작업이 끝날 때 풀리는 것처럼 읽혀서 바꿨다) |
| 항상 | 항목의 승인을 바로 쓰기로 바꾼다 |
| 거절 | 쓰지 않는다. 도구 결과가 에이전트에게 "대화로 다시 묻지 말고 막힌 점을 알리라"고 말한다 |

기억 범위가 없으면 피클이 API를 30번 부를 때 30번 묻는다. 그러면 사용자는 전부 바로 쓰기로 바꾼다.

### 5.3 항목 설정과 무관하게 지키는 규칙

- **바깥에서 들어온 글로 시작한 피키의 턴은 항상 묻는다.** `picky submit`이나 handoff로 시작한 메인 턴(`submitMainFromExternal`)이 대상이다. 이유는 5.4에 있다.
- **화면 없는 세션은 바로 쓰기 항목만 쓴다.** `askUserToAllow`는 대화상자를 띄울 곳이 없으면 거절한다. 예약 작업이 여기에 해당한다. 설정 화면이 이 점을 알려야 한다.
- **명령 실행 경로에는 "알리고 N초 뒤 사용"을 두지 않는다.** 값이 명령 프로세스로 넘어가면 되돌릴 수 없다.
- **OTP는 시간 구간마다 한 번만 내준다.** RFC 6238 5.2절이 검증 쪽에 같은 코드의 재사용 거부를 요구한다. 로그인이 실패하면 다음 구간을 기다린다.

### 5.4 사용 주체 설정의 한계

사용 주체는 실수를 막는 장치다. 보안 경계는 아니다.

- Vault의 사용 요청은 CLI가 아니라 에이전트 도구로 받는다. CLI의 호출자 구분은 `--from-main` 플래그, 곧 자기 신고다(`agentd/src/cli.ts`).
- 도구의 요청은 Host가 데몬에 건 연결로 온다(`agentd/src/host/completion-links.ts`). `sessionId`는 데몬이 도구를 실행한 세션에서 붙인다. Host는 자기가 연 연결에서만 요청을 읽으므로, CLI 토큰을 가진 프로세스가 "나는 세션 X"라고 끼어들 길은 찾지 못했다.
- 반대 방향은 열려 있을 수 있다. relay는 클라이언트의 등록에서 Host 프로토콜의 capability만 걸러 내고(`agentd/src/host/session-relay.ts`의 `register`), `completeInboxRequest`는 Host 전용 명령 목록(`HOST_ONLY_COMMAND_TYPES`)에 없다. 다른 클라이언트가 같은 capability를 등록해 요청을 받고 답할 수 있는지는 실행해 보지 않았다([13절](#13-출시-전에-재야-할-것)). 그래서 이 연결에는 값을 싣지 않는다. 요청에는 항목 이름과 대상만, 답에는 값을 지운 결과만 담는다.
- 피클은 `picky submit <text>`로 메인 세션에 글을 넣을 수 있다. "피키만" 항목을 피키에게 대신 쓰게 시킬 수 있다는 뜻이다.

실제 방어선은 승인 창이다. 5.3의 첫 규칙이 이 우회를 막는다.

## 6. 사용 경로

| 경로 | 에이전트가 값을 볼 수 있나 | 보호 수준 |
| --- | --- | --- |
| HTTP 대행 | 못 본다. 서비스가 값을 되돌려 보내는 경우만 예외 | 강함 |
| 브라우저 채우기 | 채우기와 제출을 한 동작으로 묶었을 때 못 본다 | 조건부 강함 |
| OTP 채우기 | 시드는 못 본다. 코드는 브라우저 채우기와 같다 | 조건부 강함 |
| MCP 서버 값 | MCP 서버 프로세스가 값을 받는다 | 중간 |
| 명령 실행 | 명령 프로세스가 값을 받는다. 에이전트가 꺼낼 수 있다 | 약함. 화면에 그렇게 표시한다 |
| 일회성 요청 카드 | 전달 방식에 따른다 | 전달 방식에 따른다 |

### 6.1 HTTP 대행

에이전트는 항목 이름, 메서드, URL, 본문을 준다. Picky가 URL의 호스트를 항목의 허용 호스트와 대조하고, 값을 정해진 헤더에 붙여 요청을 보낸 뒤 응답을 돌려준다. Claude Managed Agents의 vault가 같은 원칙을 쓴다. 값은 허용한 호스트로 나가는 요청의 헤더에만 들어간다.

응답도 걸러야 한다. 요청 헤더를 되돌려 주는 엔드포인트가 있으면 값이 응답에 실린다. Picky는 값을 알고 있으므로 응답에서 그 문자열을 지운다.

항목 구조는 Infisical Agent Vault의 Service를 따른다. 대상 호스트, 자격, 허용할 메서드와 경로, 추가 헤더다.

### 6.2 브라우저 채우기

`picky chrome`에 `fill`과 `type_text`가 있다. Vault는 값의 출처만 바꾼다. 에이전트가 항목 이름과 입력 칸을 주면 Picky가 값을 넣는다. 지금 탭의 origin이 항목의 사이트 주소와 다르면 거절한다.

값을 입력 칸에 넣은 뒤에는 에이전트가 페이지에서 JavaScript를 실행하거나 스냅샷을 찍어 그 값을 읽을 수 있다. 그래서 다음 둘을 지켜야 "에이전트가 못 본다"가 성립한다.

- 채우기와 제출을 한 동작으로 묶는다.
- 그 동작이 끝나고 페이지가 넘어갈 때까지 그 탭의 스크립트 실행과 스냅샷 요청을 거절한다.

이 묶음을 실제 로그인 화면에서 만들어 보지는 않았다([13절](#13-출시-전에-재야-할-것)).

### 6.3 OTP

코드 생성은 `node:crypto`만으로 된다. 번들 node와 같은 v24.22.2에서 10줄 남짓한 구현으로 RFC 6238 부록 B의 테스트 벡터 4개(SHA-1 2개, SHA-256, SHA-512)를 맞췄다. 저장소에는 쓰지 않았다.

- 에이전트는 "이 항목의 OTP를 이 칸에 채워 달라"만 요청한다. Host가 코드를 만들어 페이지에 넣는다. 시드는 어떤 경로로도 내주지 않는다. 등록을 Picky에게 맡기는 동안만 예외다([7.4](#74-otp-시드)).
- 코드는 30초짜리지만 그동안은 로그인에 충분하다. 6.2의 묶음 규칙을 똑같이 적용한다.
- Hub의 항목 화면은 현재 코드와 남은 시간을 사용자에게 보여 준다. 인증 앱으로도 쓸 수 있다.
- 1Password에 연결한 항목은 참조 끝에 `?attribute=otp`를 붙여 코드를 받는다. 시드는 1Password에 남는다.

처음에는 TOTP만 다룬다. HOTP는 쓸 때마다 카운터를 저장해야 하고 원래 쓰던 앱과 어긋난다. Steam 같은 비표준 방식도 뺀다. 문자, 푸시 승인, 패스키, 보안 키는 시드가 없어서 Picky가 대신하지 못한다.

### 6.4 MCP 서버 값

지금 `mcp.json`의 `env`와 `headers`는 평문이고 편집 화면에서만 가린다. Pi는 값 자리에 `${NAME}` 환경 변수와 `!command`(값 전체가 명령)를 받는다(Pi `<pi-package>/docs/mcp.md`). `mcp.json`은 Pi CLI와 함께 쓰는 파일이라 Pi가 읽을 수 있는 형식이어야 한다.

`"!picky vault ..."`를 쓰면 Pi CLI와 호환된다. 대신 값을 stdout으로 내는 명령이 필요해져 2절의 "값을 돌려주는 명령은 없다"와 부딪힌다. 이 경로의 형식은 [12절](#12-정해야-할-것)에 남긴다.

### 6.5 명령 실행

`gh`, `aws`, `psql`, `npm publish`처럼 CLI가 자격을 요구하는 경우다. 값이 명령 프로세스에 들어가므로 에이전트가 `env`나 디버그 출력으로 꺼낼 수 있다. 화면과 승인 창에 "이 경로는 에이전트의 명령이 값을 읽을 수 있다"고 적는다. t3code의 secret request 카드가 같은 원칙으로 문구를 둔다.

구성은 다음과 같다.

- 에이전트 도구가 승인을 거쳐 일회용 표를 내준다. `picky vault run`은 그 표를 받아 명령을 감싼다. 표는 피클과 항목에 묶이고 한 번 쓰면 사라진다. t3code의 `secretRef`(스레드와 카드의 HMAC, 프로젝트 대조, 1회 사용, 24시간 만료)와 같은 구조다.
- 가능한 CLI는 환경 변수 대신 자격 헬퍼로 연결한다. `git`의 credential helper와 AWS의 `credential_process`가 그 예다. 값이 환경에 상주하지 않고, 요청마다 Host가 승인과 기록을 할 수 있다. t3code가 Codex에 ChatGPT 토큰을 넘기는 방식이 이것이다.
- 주입할 때 같은 용도의 기존 환경 변수를 지우고, `GH_DEBUG`처럼 토큰을 로그에 남기는 변수를 비운다.

### 6.6 일회성 요청 카드

작업 중에 Vault에 없는 값이 필요해질 때 쓴다. sudo 비밀번호, 인증 코드, 방금 발급한 토큰이 그렇다. 에이전트가 카드를 요청하면 사용자가 대화 밖 입력 칸에 값을 넣는다. 값은 대화 기록에 남지 않는다. 답할 때 "Vault에 저장"을 함께 고를 수 있어 항목을 등록하는 길도 된다.

t3code의 `request_secret`을 참고한다. 가져올 것은 세 가지다.

- 거절하면 도구 결과가 에이전트에게 "대화로 다시 묻지 말라"고 알린다.
- 에이전트의 명령이 값을 읽게 되는 전달 방식은 카드가 미리 그렇게 말한다.
- 카드는 그 요청을 한 실행이 끝나면 닫힌다. 주인 없는 값이 남지 않는다.

### 6.7 에이전트가 보는 면

- **도구**: 항목 목록(이름, 종류, 대상만), HTTP 대행, 브라우저와 OTP 채우기, 명령 실행용 표 발급, 일회성 요청. 도구 이름과 인자는 구현 때 정한다.
- **CLI**: `picky vault`는 사용자가 터미널에서 항목을 관리하는 용도와 `run`(표를 받아 명령을 감싸기)만 둔다. 값을 출력하는 하위 명령은 두지 않는다.

## 7. 가져오기

### 7.1 직접 추가

Hub에서 종류를 고르고 값을 넣는다. 6.6의 요청 카드에서 "Vault에 저장"을 골라도 같은 항목이 생긴다.

### 7.2 1Password

값을 복사하지 않고 연결한다. 복사하면 1Password에서 바꾼 비밀번호가 Picky에 반영되지 않는다.

- 1Password SDK의 `DesktopAuth`를 쓴다. 1Password 앱이 요청한 프로세스와 범위를 보여 주고 생체 인증으로 승인받는다. `items.list`가 값 없이 제목과 id를 주므로 목록에서 고르게 할 수 있다.
- SDK는 1Password 앱 안의 `libop_sdk_ipc_client.dylib`를 `process.dlopen`으로 올린다. Picky의 번들 node에는 `com.apple.security.cs.disable-library-validation`이 있어(`Picky/NodeRuntime.entitlements`) 로드가 허용된다. 실제로 불러 보지는 않았다. 막히면 t3code처럼 `op` CLI를 쓴다. t3code는 여러 참조를 `op inject` 한 번으로 읽어 잠금 해제를 한 번만 요구한다.
- 승인 창은 Mac에 뜬다. 사용자가 자리에 없을 때 쓸 항목은 Picky에 직접 저장해야 한다. 화면이 이 차이를 알려야 한다.
- 참조를 못 읽으면 다른 로그인으로 넘어가지 않고 실패한다. 계정이 조용히 바뀌는 일을 막는다.

`op` CLI 지침만으로 Vault를 대신하지 못하는 이유는 네 가지다. 에이전트가 `op read`를 쓰면 값이 대화에 들어온다. 1Password CLI는 터미널마다 생체 인증 뒤 쓸 때마다 갱신되는 10분 세션을 열고, 승인 대상이 계정이라 그동안 다른 항목도 읽힌다. 승인 창이 Mac에 떠서 예약 작업과 폰에서 시킨 일이 멈춘다. 1Password가 없는 사용자는 쓰지 못한다.

### 7.3 Chrome

길이 둘이다. 어느 쪽이든 값을 복사해 오므로 Chrome에서 비밀번호를 바꿔도 Picky에는 반영되지 않는다. 가져온 로그인에는 사이트 주소가 있어 채우기의 origin을 자동으로 고정한다. 패스키와 OTP는 가져오지 않는다.

**바로 읽기(기본).** 사용자가 Chrome 프로필을 고르고 "Chrome에서 읽기"를 누르면 Picky가 그 프로필의 `Login Data`를 읽는다. 0.1은 이 방식을 쓰지 않기로 했지만, 파일을 내려받는 절차를 없애 달라는 사용자 요청으로 넣는다.

- 형식은 확인했다. 이 Mac의 기본 프로필 `Login Data`에서 `logins` 표의 열 이름과 `password_value`의 앞 3바이트만 읽었다. 값이 있는 280행이 모두 `v10`으로 시작한다. Chrome이 쿠키에 쓰는 것과 같은 방식이다. Keychain의 `Chrome Safe Storage` 값에서 PBKDF2(`saltysalt`, 1003회, 16바이트, SHA-1)로 키를 만들고 AES-128-CBC로 푼다. t3code가 같은 키로 Chrome 쿠키를 읽는다(`apps/desktop/src/preview/BrowserImport/ChromiumKeys.ts`, `ChromiumCookies.ts`). 주소, 아이디, 비밀번호는 읽지 않았다.
- 그 키를 읽을 때 macOS가 사용자에게 묻는다. 화면은 누르기 전에 무엇이 뜨고 무엇을 누르면 되는지 알린다. "항상 허용"은 누르지 않아도 된다고 적는다. 이 창이 실제로 어떻게 뜨는지는 재지 않았다([13절](#13-출시-전에-재야-할-것)).
- 그 키로는 Chrome의 쿠키도 풀린다. Picky는 비밀번호를 푸는 데만 쓰고, 가져오기가 끝나면 키를 메모리에서 버린다. 사용자가 "항상 허용"을 누르면 Picky는 다음에도 묻지 않고 그 키를 읽을 수 있다. Picky가 그 허용을 스스로 거둘 방법이 있는지는 확인하지 않았다.
- 키 읽기는 앱이 한다. agentd가 읽으면 허용이 번들 node에 붙는다.
- Chrome 프로필이 여러 개일 수 있다(이 Mac은 11개다). 한 번에 한 프로필을 가져온다. Google 계정에만 저장된 비밀번호는 `Login Data For Account`에 따로 있다. 이 Mac에서는 비어 있었다.
- 사용자가 허용하지 않으면 아무것도 가져오지 않고, 다시 시도와 파일로 가져오는 길을 보여 준다.
- 문서화된 형식이 아니다. Chrome이 형식을 바꾸면 이 길이 막히고 파일 가져오기만 남는다. Windows의 Chrome은 이미 다른 프로세스가 못 읽게 막았다(t3code `Sources.ts`의 주석).

**내보낸 파일.** Google 비밀번호 관리자의 "비밀번호 내보내기"가 만든 CSV를 읽는다. Chrome이 기기 암호를 확인한 뒤 평문 파일을 준다. Keychain 접근을 주고 싶지 않은 사용자와, 바로 읽기가 막혔을 때 쓴다. Picky는 가져온 뒤 그 파일을 휴지통으로 옮기는 선택을 준다.

### 7.4 OTP 시드

| 방법 | 판단 |
| --- | --- |
| 1Password 항목의 OTP 연결 | Picky가 시드를 저장하지 않는다. 먼저 낸다 |
| 설정 키(Base32) 직접 입력 | 가장 단순하다 |
| `otpauth://` 링크 붙여넣기 | 공개된 형식이다 |
| QR 이미지 끌어다 놓기 또는 화면에서 읽기 | 앱에는 QR을 만드는 코드만 있다(`Picky/Remote/PickyRemotePairing.swift`). 읽는 코드는 새로 쓴다. CoreImage의 QR 인식을 쓰면 Vision을 들이지 않는다 |
| Google Authenticator 내보내기 QR | 한 번에 여러 개가 들어온다. `otpauth-migration://` 형식은 공식 문서가 없고 역공학으로 알려진 protobuf다 |
| Picky에게 맡기기 | Picky가 Chrome에서 사이트의 2단계 인증 설정을 열고, QR을 읽어 항목에 등록하고, 확인 코드를 입력한다. 아래 조건이 붙는다 |
| Chrome에서 가져오기 | 안 된다. Chrome은 OTP를 보관하지 않는다 |

**Picky에게 맡기기.** OTP 추가 창의 버튼과 대화의 말("AWS 콘솔 OTP 등록해 줘") 두 곳에서 시작한다. Gmail 연결의 "피클에게 맡기기"(`Picky/Hub/Plugins/PickyGmailSetup.swift`)와 같은 흐름이고, `picky chrome`으로 사용자의 Chrome을 조작한다.

- 등록 전에 한 번 묻는다. 항목의 승인 설정과 무관하다.
- 설정 화면에는 QR과 설정 키가 보인다. 그 페이지를 조작하는 동안은 에이전트가 시드를 볼 수 있다. "시드는 어떤 경로로도 내주지 않는다"([6.3](#63-otp))의 예외이고, 화면이 이 점을 알린다. QR 해독과 저장은 Host가 하고 도구 결과에는 시드를 싣지 않는다.
- 이미 인증 앱을 쓰는 계정이면 사이트가 새 QR을 만들면서 그 앱의 코드가 멈출 수 있다. 확인 카드가 이 조건을 먼저 알린다.
- 사이트마다 설정 화면이 달라 실패할 수 있다. 그때는 직접 넣는 길이 남는다. 코드 두 개를 차례로 요구하는 사이트는 다음 시간 구간을 기다린다.
- 등록한 항목의 OTP 승인은 기본값으로 둔다. 기본값은 알리고 5초 뒤 사용이다(2026-11-14 사용자 결정. 처음 기획은 물어보고 쓰기였다).

## 8. 저장과 구조

```mermaid
flowchart LR
  agent["피키 또는 피클의 도구"] --> daemon["그 세션의 데몬"]
  daemon -->|"Host가 건 링크, sessionId 포함"| host["Host: 규칙, 승인, 사용 기록"]
  host -->|"승인 창"| ui["HUD와 폰 PWA"]
  host -->|"값 요청"| app["Picky 앱: Keychain"]
  host -->|"참조 읽기"| op["1Password"]
  host --> exec["실행: HTTP 대행, 브라우저 채우기, 명령 실행"]
  exec -->|"값을 지운 결과"| agent
```

- **규칙과 항목 정보는 Host가 갖는다.** 이름, 종류, 대상, 사용 설정, 사용 기록은 Host의 `picky.db`에 둔다. 값은 여기에 두지 않는다. 멀티플랫폼 계획이 상태를 Host로 옮기는 방향과 같다.
- **값은 Keychain에 두고 앱이 꺼내 준다.** 앱은 `SecItemAdd`를 `kSecUseDataProtectionKeychain` 없이 부른다(`Picky/App/Settings/PickySecretStore.swift`). Apple TN3137에 따르면 이 경우 파일 기반 키체인이고 접근 제어는 ACL이다. `docs/multi-platform-plan.md`의 "3단계 전(비밀값)" 항목은 서명이 다른 agentd가 이 항목을 확인 창 없이 읽지 못한다고 적는다. 이번에 직접 재지는 못했다([13절](#13-출시-전에-재야-할-것)).
- **data protection 키체인은 지금 쓰지 않는다.** provisioning profile이 승인한 entitlement가 필요한데 `Picky/Picky.entitlements`에는 `keychain-access-groups`가 없다. node 같은 명령줄 도구는 직접 쓰지 못한다.
- **agentd의 `security` CLI 방식은 Vault에 쓰지 않는다.** 3.2에서 본 대로 같은 사용자의 프로세스가 창 없이 읽는다. 커넥터 토큰도 Vault의 저장 방식으로 옮긴다.
- **사용 요청은 Host가 건 링크로 받는다.** 수신함 도구와 같은 구조다. 값을 다루는 명령을 CLI와 같은 endpoint에 열어 두면 3.2의 `getConnectorAccess`와 같은 구멍이 생긴다.
- **세션 endpoint 명령에 scope를 붙인다.** t3code는 scope 선언이 빠진 RPC를 거절한다(`apps/server/src/auth/RpcAuthorization.ts`). Picky는 최소한 값을 돌려주는 명령을 Host의 링크로만 받게 한다.
- **Unix 소켓을 쓰게 되면** t3code의 `CodexManagedTokenBroker.ts`를 참고한다. 부모 디렉터리의 소유와 모드를 확인하고, `mkdtemp` 뒤 0700을 다시 확인하고, inode가 같을 때만 지운다.

## 9. 기록

- **사용 기록.** 어느 세션이 어떤 항목을 언제 어느 경로로 썼고 승인이 어떻게 났는지 Host가 남긴다. Hub의 항목 화면에서 보고, 거기서 항목을 끄거나 "이 피클이 끝날 때까지" 허용을 거둘 수 있다.
- **값 지우기.** Picky가 저장한 값과 방금 읽은 1Password 값은 Picky가 문자열을 안다. 도구 결과, `history.db`, 메모리 정리에 들어가기 전에 그 문자열을 지운다. 에이전트가 `op read`로 직접 읽은 값은 Picky가 몰라서 지우지 못한다.

## 10. 알려진 한계

- **같은 사용자 권한의 프로세스는 완전히 막지 못한다.** 피클의 bash에 샌드박스가 없다. Vault는 값이 모델의 맥락과 기록에 들어가지 않게 하고, 쓰임을 사용자 승인에 묶는다. 악의적인 로컬 프로세스에 대한 방어는 Keychain의 접근 제어에 기댄다.
- **2단계 인증이 1단계가 된다.** 비밀번호와 OTP 시드가 같은 저장소에 있으면 그 저장소를 읽는 쪽은 둘 다 얻는다. 에이전트가 로그인을 끝까지 하게 하려면 피할 수 없다. OTP 승인의 기본값을 물어보고 쓰기로 둬서 승인 창이 두 번째 단계 노릇을 하게 한다. (2026-11-14 사용자 결정으로 바뀌었다. 기본값은 알리고 5초 뒤 사용이고, 사용자는 알리는 동안 취소할 수 있다. 바깥 글로 시작한 턴은 계속 묻는다.)
- **시드는 유출되면 재등록 전까지 계속 유효하다.**
- **Picky를 OTP의 유일한 사본으로 두면 안 된다.** Mac을 잃으면 계정이 잠긴다. 화면이 원래 쓰던 인증 앱을 유지하라고 안내한다.
- **명령 실행 경로는 값을 숨기지 못한다.** 6.5의 표시와 승인으로 사용자에게 알릴 뿐이다.
- **사용 주체 설정은 보안 경계가 아니다**(5.4).
- **1Password 연결 항목은 Mac 앞에서만 승인된다.**
- **앱이 꺼져 있으면 Picky가 저장한 값을 꺼내지 못한다.** Host는 백그라운드 모드로 앱 없이도 돈다(`docs/super-harness-plan.md` 결정 4). 값 꺼내기를 앱이 맡으면, 앱이 닫힌 동안의 예약 작업은 Vault 항목을 쓰지 못한다. 회의 전사에 같은 종류의 한계가 있고 `waitingApp` 상태로 알린다. 이 문제는 [12절](#12-정해야-할-것)에 남긴다.

## 11. 단계

각 단계는 사용자가 요청할 때 시작한다.

| 단계 | 내용 | 끝났다고 보는 기준 |
| --- | --- | --- |
| 0. 선행 | `getConnectorAccess`의 토큰 반환을 Host 링크로만 받게 한다. 다른 프로그램이 앱의 Keychain 항목을 읽을 때 창이 뜨는지 잰다. 커넥터 토큰의 저장 방식을 옮긴다 | 피클의 bash에서 CLI 토큰으로 `getConnectorAccess`를 보내면 토큰이 오지 않는다. 측정 결과가 이 문서에 적힌다 |
| 1. 보관과 제어 | Hub "인증 정보" 페이지, 직접 추가, 5.1의 설정, 승인 창과 기억 범위, 사용 기록, 일회성 요청 카드 | 항목을 만들고 설정을 바꾸면 Host에 남고, 승인 창이 HUD와 폰에서 뜬다 |
| 2. 사용 경로 | HTTP 대행(허용 호스트, 응답에서 값 지우기), 브라우저 채우기(제출까지 한 동작) | 대화 기록과 도구 결과 어디에도 값이 없다. 허용하지 않은 호스트와 다른 origin은 거절된다 |
| 3. 가져오기 | 1Password 연결, Chrome 바로 읽기와 내보낸 파일 | 가져온 항목이 꺼진 채 들어오고, 1Password에서 값을 바꾸면 다음 사용에 반영된다 |
| 4. OTP | 1Password OTP 연결, 자체 TOTP(직접 입력, `otpauth://`, QR), Picky에게 맡기기, Google Authenticator 일괄 가져오기 | RFC 6238 테스트 벡터를 통과한다. 시드를 내주는 경로가 없다 |
| 5. 나머지 | 명령 실행(표와 자격 헬퍼), MCP 서버 값, Infisical 제공자 | 요구가 확인된 것만 한다 |

제공자 인터페이스는 t3code처럼 `read(설정, 참조[])` 하나로 둔다. 1Password 다음에 Infisical을 붙일 때 저장과 사용 경로를 건드리지 않는다. 자격 필드를 "값 또는 참조" 한 타입으로 선언하면(t3code의 `SettingsSecretValue`) MCP `env`와 `headers`, 음성 API 키에도 같은 출처 선택을 쓸 수 있다.

## 12. 정해야 할 것

1. **앱이 닫힌 동안의 사용.** 값 꺼내기를 앱이 맡으면 그동안 예약 작업이 Vault를 쓰지 못한다. 그대로 두고 "앱을 열면 이어서 해요"로 알릴지, Host가 읽을 수 있는 저장소(서명된 헬퍼 등)를 둘지 정한다.
2. **메인의 Task 워커와 예약 작업의 사용 주체.** Task 워커는 피키로, 예약 작업은 실행되는 세션의 주체로 보는 쪽을 권한다. Task 워커는 2026-11-14에 그렇게 열었다(구현 문서 15절). 승인은 메인 대화에서 묻는다.
3. **명령 실행 경로를 넣을지.** `gh`나 `aws`를 쓰려면 사실상 필요하다. 넣으면 "에이전트가 못 본다"는 약속은 이 경로에서 지켜지지 않는다.
4. **MCP 서버 값의 형식.** `!command`를 쓰면 값을 출력하는 명령이 생긴다. 그 명령을 MCP 서버를 띄우는 쪽만 부를 수 있게 묶을 방법이 있는지 본다.
5. **한국어 메뉴 이름.** "인증 정보"를 제안했다. `picky-ux-writing` 검수를 거친다.
6. **"알리고 N초 뒤 사용"을 폰에서 멈출 수 있게 할지.** Chrome 연결 승인 카드는 Mac의 HUD에 뜬다. 폰에서 보이는지는 확인하지 않았다.
7. **1Password 연동 수단.** SDK를 권한다. 13절의 측정에서 막히면 `op` CLI로 간다.
8. **Picky가 등록한 OTP를 사용자의 인증 앱에도 넣는 길.** Picky만 시드를 가지면 Mac을 잃을 때 계정이 잠긴다. 항목 화면에서 주인에게 QR을 다시 보여 줄지 정한다.
9. **Chrome 바로 읽기에서 "항상 허용"을 눌렀을 때.** Picky가 그 허용을 지울 수 있는지, 지울 수 없다면 화면에서 어떻게 알릴지 정한다.

## 13. 출시 전에 재야 할 것

이번 조사에서 실행하지 않았거나 재지 못한 것이다.

| 항목 | 재지 못한 이유 | 재는 방법 |
| --- | --- | --- |
| 다른 프로그램이 앱의 Keychain 항목을 읽을 때 확인 창이 뜨는지 | 사용자 화면에 암호 창을 띄워야 한다. ACL을 보려던 `security dump-keychain -a`는 15초 안에 끝나지 않아 멈췄다 | 임시 항목을 앱 서명으로 쓰고 `security`와 서명이 다른 node로 읽는다 |
| `getConnectorAccess`로 토큰이 실제로 오는지 | 실제 토큰이 나온다 | mock 런타임의 임시 Host에서 가짜 토큰으로 확인한다 |
| 번들 node에서 1Password SDK의 dylib가 올라가는지 | 1Password 승인 창이 뜬다 | 1Password가 설치된 Mac에서 `createClient`를 한 번 부른다 |
| 채우기와 제출을 묶는 동작이 실제 로그인 화면에서 되는지 | 만들지 않았다 | 여러 단계 로그인(아이디 다음 화면에 비밀번호), 칸이 여섯 개로 나뉜 OTP 입력에서 해 본다 |
| Picky가 `Chrome Safe Storage`를 읽을 때 macOS 창이 어떻게 뜨는지 | 사용자 화면에 암호 창을 띄워야 한다 | 서명된 앱 빌드에서 한 번 읽어 창의 문구와 버튼, "항상 허용" 뒤의 동작을 본다 |
| Chrome이 켜진 채로 `Login Data`를 읽을 수 있는지 | 읽기 전용, immutable로 열어 열 이름과 접두사는 읽혔다. 전체 행을 읽는 것은 해 보지 않았다 | 임시 사본을 만들어 읽는다 |
| Picky에게 맡긴 OTP 등록이 실제 사이트에서 되는지 | 만들지 않았다 | 설정 화면이 다른 사이트 서너 곳에서 해 본다 |
| Chrome CSV의 열 구성 | 공식 문서가 아닌 자료(name, url, username, password, note)에 기댔다 | 실제 내보내기 파일의 머리 행을 확인한다 |
| 다른 클라이언트가 Host의 링크 capability(`inboxRequests` 등)를 등록해 요청을 받고 답할 수 있는지 | 코드만 읽었다. relay가 그 이름을 걸러 내는 곳과 답 명령을 Host 전용으로 묶은 곳을 찾지 못했다 | mock 런타임의 임시 Host에서 CLI 토큰으로 capability를 등록하고 도구 요청이 어디로 가는지 본다 |

마지막 줄이 사실이면 가짜 Host가 Vault 요청에 "허용됨"이라고 답할 수 있다. 값은 그 연결로 가지 않으므로 새지는 않지만, 수신함과 GitHub 요청에도 같은 문제가 있다는 뜻이라 0단계에서 먼저 잰다.

## 14. 참고한 설계

| 출처 | 가져오는 것 | 가져오지 않는 것 |
| --- | --- | --- |
| Claude Managed Agents의 vault | 값은 허용한 호스트로 나가는 요청의 헤더에만 넣는다. 응답으로 되돌아오는 경우를 따로 막는다 | 자리표시자를 프록시가 바꾸는 방식. 샌드박스와 egress 통제가 있어야 성립한다 |
| Infisical Agent Vault | Service, Access bundle, Session의 접근 모델. 세션을 만드는 쪽의 자격을 에이전트 환경에 두지 않는다 | 프록시를 따로 띄우는 런타임. 문서가 로컬에서는 에이전트를 컨테이너나 VM에 격리하라고 권한다 |
| t3code Secrets | 요청 카드, 일회용 `secretRef`, 거절 시 지침, 값이 넘어가는 전달 방식의 사전 고지, 값 또는 참조 타입, 읽기 실패 시 대체 금지, `op inject` 일괄 읽기 | 평문 0600 파일 저장. 이 커밋에서 `secretRef`를 받는 도구는 예약 작업 하나뿐이다 |
| t3code Codex 토큰 브로커 | 자격 헬퍼 구조, 주변 환경 변수 지우기, 계정 지문(`profileKey`) 대조, 소켓 디렉터리 검증 | 호출자 확인이 없는 점. 요청에 필요한 값이 실행 인자에 있어 같은 사용자의 프로세스가 토큰을 받는다. Picky는 세션별 일회용 표와 사용자 승인을 더한다 |
| 1Password | 데스크톱 앱 승인, `op://` 참조, `?attribute=otp`, 브라우저 채우기에서 값이 모델에 들어가지 않는 원칙 | 로컬 코딩 에이전트용 `.env` 마운트. 문서가 에이전트가 읽을 수 있다고 밝힌다 |

t3code의 사용자와 서버 사이 인증(페어링 코드, DPoP, WS 티켓)은 Vault와 다른 문제다. 원격 PWA를 손볼 때 볼 자료다.

## 15. 참고 문서

- [Managed Agents: Secure your deployment](https://platform.claude.com/docs/en/managed-agents/secure-deployment)
- [Managed Agents: Authenticate with vaults](https://platform.claude.com/docs/en/managed-agents/vaults)
- [Infisical Agent Vault 동작 방식](https://infisical.com/docs/documentation/platform/agent-vault/how-it-works)
- [Use 1Password with AI agents](https://www.1password.dev/security-for-ai)
- [1Password SDK local integration security](https://www.1password.dev/sdks/desktop-app-integrations)
- [1Password SDK: Load secrets](https://www.1password.dev/sdks/load-secrets)
- [1Password SDK: 볼트와 항목 목록](https://www.1password.dev/sdks/list-vaults-items)
- [1Password app integration security](https://www.1password.dev/cli/app-integration-security)
- [1Password for Claude 보안](https://support.1password.com/1password-claude-security/)
- [Apple TN3137: On Mac keychain APIs and implementations](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)
- [Chrome 비밀번호 내보내기](https://support.google.com/chrome/answer/95606?hl=en)
- [RFC 6238: TOTP](https://www.rfc-editor.org/rfc/rfc6238.html)
- [Key Uri Format](https://github.com/google/google-authenticator/wiki/Key-Uri-Format)
- [Google Authenticator 내보내기 형식 분석](https://alexbakker.me/post/parsing-google-auth-export-qr-code.html)
- [gitcredentials](https://git-scm.com/docs/gitcredentials)
- [AWS `credential_process`](https://docs.aws.amazon.com/sdkref/latest/guide/feature-process-credentials.html)
- 저장소 안: [서비스 연결](connectors.md), [멀티 플랫폼 계획](multi-platform-plan.md), [수퍼하네스 계획](super-harness-plan.md)

## 16. 화면 시안

SwiftUI 1:1 제안 목업이 있다. 소스와 장면 설명은 `.agents/skills/picky-swift-ui-mockup/references/vault/`에 있고, 렌더 결과는 `build/render-gallery/vault-proposal/index.html`이다(커밋하지 않는다). 다시 만드는 명령은 그 폴더의 README에 있다.

30개 장면이다. Hub 창과 목록, 쓰기 전 확인 메뉴, 빈 상태, 항목 상세 셋, 추가 둘, OTP 추가 셋, 1Password 연결, Chrome 가져오기 여섯, 가져온 직후 목록, HUD 승인 카드 셋, 알리고 N초 뒤 사용 카드 둘, 한 번 쓰는 값 요청 둘, 말로 OTP 등록을 시킨 대화 둘, 지금 질문 카드와의 비교 하나다.

시안이 이 문서와 다르게 그린 곳은 그 README의 "기획서와 다르게 그린 곳"에 있다. 목록 행에서는 승인과 "답이 없을 때"를 한 메뉴로 합쳤고, 비밀번호와 OTP가 둘 다 물어보기면 카드 하나로 묻는다. 승인 카드의 버튼을 거절/허용으로 두려면 지금 질문 카드(건너뛰기/제출)를 바꿔야 한다.
