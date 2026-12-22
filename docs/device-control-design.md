# Picky 기기 제어 설계: 레이어와 DSL

_상태: 0~2단계 구현, 3단계 구현 중 · 작성일: 2026-10-24 · 갱신: 2026-10-25_

[기기 제어 계획](./device-control-plan.md)의 결정과 실측(2.2, 2.6절, 3.4절)을 바탕으로 한 구현 설계다.
계획 문서는 "왜, 무엇을"을, 이 문서는 "어떤 층으로 나누고 어떤 문법을 쓰는가"를 다룬다. 계획 문서 6절의
DSL 초안은 이 문서 4절로 대체된다.

## 1. 목표

- 엔진은 하나다. 메인 에이전트, 모든 Pickle, Picky 밖의 Pi, 저장된 자동화가 같은 실행기와 같은 Cua Driver를 쓴다.
- 안전 규칙(동의, 빼앗기, 영수증, 차단 목록)은 실행기 한곳에서 강제한다. 어느 표면으로 들어와도 우회할 수 없다.
- 표면은 쓰는 쪽에 맞춘다. 모델은 짧은 DSL 텍스트로, 스크립트와 CLI는 JSON으로, 사람은 저장된 자동화로 쓴다.
- 모든 표면은 같은 중간 표현(IR)으로 바뀐 뒤 실행된다. 문법을 고쳐도 실행기는 바뀌지 않는다.

## 2. 레이어

```mermaid
flowchart TB
  subgraph S[표면]
    T[DSL 도구 device_control<br/>메인·Pickle]
    C[picky device CLI<br/>Task 워커·외부 Pi·셸]
    K[picky-device 스킬<br/>CLI 사용법 문서]
    A[저장된 자동화<br/>.picky-device 파일]
  end
  subgraph CORE[agentd 코어, 플랫폼 중립]
    P[DSL 파서·검증 → IR]
    B[DeviceControlBroker<br/>호출자·턴·출처 부착]
  end
  subgraph APP[Picky.app, macOS]
    E[실행기<br/>계약·동의·경로 선택·연출]
    D[Cua Driver 자식 프로세스]
  end
  T --> P
  C --> P
  K -. 안내 .-> C
  A --> P
  P --> B
  B -->|deviceControlRequested via Host| E
  E -->|completeDeviceControl| B
  E --> D
  E -.-> M[피키 마스코트·HUD 카드]
```

| 층 | 위치 | 책임 | 하지 않는 일 |
|---|---|---|---|
| L0 엔진 | Cua Driver 0.38+, Picky.app의 자식 프로세스 | AX·CDP·합성 입력, 스냅샷, 창 목록 | 동의, 영수증, 연출 |
| L1 실행기 | `Picky/DeviceControl/` (Swift) | IR 실행, 계획 문서 7절 계약, 4절 동의·빼앗기, 7.1절 경로 선택, 마스코트·HUD, 실행 잠금(지금은 앱 전체에서 하나, 4.7절), 감사 기록 | DSL 텍스트 해석 |
| L2 브리지 | `deviceControl` 앱 capability, agentd `DeviceControlBroker` | 요청·응답 전달, 호출자 정보 부착, 앱 없음·연결 끊김 처리 | 정책 판단 |
| L3 코어 | `agentd/src/domain/device-control/` | DSL 파서, IR 스키마, 정적 검증(동사·인자·최대 단계), 자동화 파일 읽기 | macOS 호출 |
| L4 표면 | 도구, CLI, 스킬, 자동화 | 쓰는 쪽에 맞는 입력·출력 형식 | 안전 규칙 |

### 2.1 왜 이렇게 자르나

- **실행기를 앱에 두는 이유.** 손쉬운 사용·화면 기록 권한, 마스코트, HUD 승인 카드, 사용자 입력 감지가 모두 앱에 있다. Cua는 임베드 모드에서 앱의 권한을 이어받는다(계획 2.6절).
- **브리지는 기존 패턴을 그대로 쓴다.** `settingsControl`처럼 앱이 capability를 등록하고, 데몬이 `deviceControlRequested`를 보내고, 앱이 `completeDeviceControl`로 답한다. Host는 capability 등록을 모든 데몬에 퍼뜨리고 `complete*` 응답을 요청한 데몬으로 돌려보내므로(`agentd/src/host/session-relay.ts` `resolveRoute`), 메인과 Pickle 자식이 추가 배선 없이 같은 실행기를 쓴다. 이벤트는 `DESKTOP_ONLY_EVENT_TYPES`에 넣어 CLI 같은 core 클라이언트에는 가지 않게 한다.
- **파서를 agentd에 두는 이유.** 모델이 쓰는 문법은 도구 설명·시스템 프롬프트와 함께 바뀌는데, 둘 다 agentd에 있다. `docs/multi-platform-plan.md`의 방향대로 DSL과 IR은 플랫폼 중립 코드이고, macOS 의존은 실행기에만 있다. 대괄호·이름 붙은 인자·따옴표 이스케이프 처리는 `domain/annotation-dsl.ts`에서 공용 어휘 분석기로 떼어 오버레이 DSL과 같이 쓴다.
- **엔진을 숨기는 이유.** IR과 결과 봉투는 Cua 이름을 쓰지 않는다. Cua가 바뀌거나 다른 엔진을 써도 L1 안쪽만 바뀐다.

### 2.2 표면별 쓰임

| 표면 | 누가 | 입력 | 출력 | 동의 |
|---|---|---|---|---|
| `device_control` 도구 | 메인 에이전트, Pickle | DSL 텍스트(`script`) | 결과 봉투 요약 텍스트 + 스냅샷 | 턴 단위(4.6절) |
| `picky device …` CLI | Picky 안의 bash(Pickle), 사용자 셸. Task 워커는 쓸 수 없다(아래) | 하위 명령 또는 `run --script`/`--json` | 사람이 읽는 텍스트, `--json`이면 IR 결과 그대로 | `PICKY_CLI_CONTEXT`가 있으면 그 세션의 턴, 없으면 매번 승인 |
| `picky-device` 스킬 | Picky 밖의 Pi, Pickle | 스킬 문서가 CLI 사용법과 DSL을 안내 | CLI와 같음 | CLI와 같음 |
| 저장된 자동화 | 사용자(알람·일정·버튼으로 실행) | `.picky-device` 파일 + 매개변수 | 실행 기록, 실패 시 Pickle로 넘김 | 파일 단위 사전 승인(5.2절) |

> **2026-10-25 결정: CLI 하나로 통일한다.** 아래 표의 `device_control` 도구 줄은 만들지 않는다. 메인 에이전트와
> Pickle도 `bash`로 `picky device`를 부른다. 경로가 하나라 메인, Pickle, 외부 Pi, 스크립트가 같은 동작을 보장받는다.
> 도구가 주던 장점(턴 취소, 턴 단위 승인)은 8.8절의 계약으로 CLI에 옮긴다. 모델도 DSL 대신 8.3절의 JSON IR을
> `--stdin`으로 넘긴다. DSL(4.2~4.4절)은 모델이 JSON을 쓰기 어려워한다는 근거가 생길 때 다시 다룬다.

도구와 CLI는 둘 다 둔다. 도구는 인자 형식이 고정돼 모델이 실수하기 어렵고 결과가 바로 대화에 붙는다. CLI는 셸만
있는 실행자(외부 Pi, 스크립트)가 쓸 수 있다. Task 워커는 0~2단계에서 `picky device`를 쓸 수 없다. 워커는 `PICKY_*`
변수와 내부 `picky` 폴더를 PATH에서 뺀 환경으로 돌아 호출자 신원이 없고, 앱에는 이름 모를 외부 호출자로 보이기 때문이다. 메인의 Pickle 위임이 CLI를 쓰는 것과 같은 이유로, 메인은
기본적으로 도구를, 그 밖의 실행자는 CLI를 쓴다.

## 3. IR (중간 표현)

모든 표면이 만드는 것은 아래 JSON이다. 실행기는 이것만 받는다.

```json
{
  "version": 1,
  "caller": { "sessionId": "…", "turnId": "…", "origin": "desktop", "surface": "tool" },
  "authority": "background",
  "steps": [
    { "op": "snapshot", "scope": { "app": "com.apple.TextEdit" } },
    { "op": "click", "target": { "ref": "w123:s1:4" } },
    { "op": "set", "target": { "app": "com.google.Chrome", "role": "combobox", "name": "Plan" }, "value": "Pro" },
    { "op": "wait_for", "target": { "role": "heading", "name": "Welcome aboard" }, "timeoutMs": 8000 }
  ],
  "limits": { "maxSteps": 32, "maxDurationMs": 60000 }
}
```

- `caller`는 브로커가 채운다. 표면이 보낸 값은 무시한다. `origin`은 턴이 데스크톱 HUD·음성에서 왔는지(`desktop`), 원격 PWA에서 왔는지(`remote`), 자동화인지(`automation`)다. 지금 프로토콜에는 턴 출처 필드가 없으므로 L2 구현 때 추가한다.
- `authority`는 표면이 요청하는 상한일 뿐이고, 실제 권한은 실행기가 동의 상태로 정한다(계획 7절 5번).
- 역할 이름은 엔진 중립인 ARIA식 이름(`button`, `textbox`, `checkbox`, `combobox`, `link`, `menuitem`, `heading`, `dialog`, `sheet`, `window`)으로 쓴다. 실행기가 AX 역할(`AXButton`)과 CDP 역할(`button`)을 이 이름으로 맞춘다.

## 4. DSL

### 4.1 원칙 (실측에서 나온 것)

| 원칙 | 근거 |
|---|---|
| 대상은 요소로만 지정한다. 좌표가 없다 | 좌표는 커서를 움직이거나 픽셀 근거가 필요하다. 캔버스 화면은 안내 모드로 넘긴다(계획 7.1절) |
| `ref`는 스냅샷 영수증이다. 같은 창에 입력 동작 하나를 하면 그 창의 `ref`는 끝난다 | Cua는 조작 뒤에도 토큰을 재사용하게 둔다(2.6절 2번). Peekaboo의 1회용 규칙을 실행기가 강제한다 |
| 오래 쓰는 스크립트는 `ref` 대신 선택자(`role`+`name`/`id`)를 쓴다 | `ref`는 스냅샷이 바뀌면 의미가 없다. 자동화 파일에는 `ref`를 쓸 수 없다 |
| 체크박스·선택은 "누른다"가 아니라 "이 값으로 만든다"로 쓴다 | 클릭 결과는 대부분 `unverifiable`이라 재시도가 토글을 두 번 일으킨다(2.6절 표). `SET checked=true`는 이미 켜져 있으면 아무것도 안 한다 |
| 동작 뒤에는 실행기가 바뀐 부분을 다시 읽는다 | 엔진이 `unverifiable`이어도 diff에 변화가 있으면 `changed`, 없으면 `suspected_noop`으로 판정할 수 있다 |
| 대상이 나타날 때까지 알아서 기다린다 | WKWebView 첫 스냅샷이 비어 있었고(2.6절 1번), 페이지 전환 뒤 요소는 약 1초 뒤에 나타났다(2.2절) |
| 분기·반복·변수는 없다. 자동화의 매개변수 치환만 있다 | 판단은 모델이 한다. 실패하면 그 시점 스냅샷을 돌려준다 |

### 4.2 문법

한 줄에 문장 하나, `[동사: 인자]` 꼴이다. 인자는 모두 이름이 있고, 문자열은 큰따옴표에 `\"`, `\\`, `\n`
이스케이프를 쓴다. 오버레이 DSL과 같은 어휘 규칙이다. `#`으로 시작하는 줄은 주석이다.

```
[SNAPSHOT: app="com.apple.TextEdit" query="Save"]
[CLICK: ref=e4]
[SET: role=combobox name="Plan" value="Pro"]
[WAIT_FOR: role=heading name="Welcome aboard" timeout=8s]
```

### 4.3 대상 지정

| 인자 | 뜻 |
|---|---|
| `ref=e4` | 같은 실행 안에서 바로 앞 `SNAPSHOT`의 4번 행. 다른 실행에서 받은 `ref`는 `SNAPSHOT` 결과에 찍힌 전체 형식(`w<창>:s<스냅샷>:<행>`, 예: `w123:s1:4`)으로 쓴다. 영수증 규칙을 따른다 |
| `app=` | bundle id. 생략하면 같은 실행의 직전 범위를 이어 쓴다 |
| `window=` | 창 제목 일부 또는 `window_id`. 둘 이상 맞으면 거부한다 |
| `role=` | 3절의 중립 역할 이름 |
| `name=` | 접근성 이름 정확히 일치. `name~=`은 대소문자 무시 포함 |
| `id=` | AX identifier 또는 DOM id |
| `index=` | 같은 조건이 여럿일 때 n번째(1부터). 없으면 둘 이상 맞을 때 거부한다 |

선택자는 한 요소에만 맞아야 한다. 0개면 기다리고(`timeout`까지), 둘 이상이면 `refused`와 후보 목록을 돌려준다.

### 4.4 동사

| 동사 | 인자 | 하는 일 | 경로(계획 7.1절) | 빼앗기 |
|---|---|---|---|---|
| `SNAPSHOT` | `app`, `window`, `query`, `max` | 창(또는 탭) 하나의 트리를 `ref` 번호와 함께 압축 텍스트로 돌려준다. 같은 창 두 번째부터는 바뀐 부분만 | AX `get_window_state` / CDP `get_browser_state` | 없음 |
| `READ` | 대상 | 값·상태(`checked`, `selected`, `enabled`)를 돌려준다 | 스냅샷에서 | 없음 |
| `WAIT_FOR` | 대상, `gone`, `value`, `timeout` | 나타남·사라짐·값이 될 때까지 기다린다 | 스냅샷 diff 폴링 | 없음 |
| `EXPECT` | 대상, `value`, `checked` | 조건이 아니면 여기서 멈추고 스냅샷을 돌려준다 | 스냅샷 | 없음 |
| `CLICK` | 대상, `action`(`press` 기본, `open`, `confirm`, `show_menu`, `show_alternate_ui`) | 요소의 기본 동작. `show_alternate_ui`는 포인터 아래에서만 보이는 행의 컨트롤을 보이게 한다 | AX `click` / CDP `browser_click` | 없음. `show_menu`는 팝업 규칙 |
| `SET` | 대상, `value` 또는 `checked` | 그 값으로 만든다. 입력칸은 값 쓰기(엔진 0.73.0부터 네이티브 한 줄 입력칸은 전체 선택, 타이핑, Tab으로 편집을 끝낸다. 8.7절), 팝업·select는 항목 선택, 체크박스는 상태가 다를 때만 누름 | 네이티브 `set_value`, 웹 select `browser_select`, 웹 입력칸은 `TYPE replace=true`로 바꿔 실행 | 네이티브 팝업은 30초 규칙(계획 2.6절 4번) |
| `TYPE` | 대상, `text`, `replace` | 글자를 넣는다. 키를 누르지 않는다 | 네이티브 AX 삽입, Chromium `browser_type`, WKWebView 합성 키(포커스 확인) | 포커스가 다른 창이면 `needs_takeover` |
| `KEY` | `combo`(`enter`, `cmd+s`), 대상 창 | 키 하나·조합 | AX 가능한 것 먼저, 아니면 대상 프로세스로 합성 키 | 포커스 확인. 주소창·탭 전환 조합은 거부 |
| `MENU` | `path="파일 > 내보내기…"`, `app` | 메뉴 막대 명령 | `invoke_menu` | 없음 |
| `CHOOSE_FILE` | `app`, `files`(한 폴더의 절대 경로 1~10개), `window`, `timeoutMs`(패널을 기다리는 시간) | 앱의 Open 패널에서 파일을 고르고 Open을 누른다(8.13절) | Picky가 패널을 직접 AX로 걷는다. 엔진을 거치지 않는다 | 업로드 경로 정책 |
| `OPEN` | `url` 또는 `app` | URL은 Picky 브라우저 창(격리 프로필)에서 연다. 앱은 백그라운드로 실행 | `browser_prepare`+`browser_navigate` / `launch_app` | 없음. 실행된 앱이 앞으로 와도 멈추지 않는다(2026-10-25, 8.5절 사용자 개입) |
| `CONFIRM` | `label` | 여기서 멈추고 HUD에 승인 카드를 띄운다 | 실행기 | 없음 |

모든 동작 문장은 `timeout`(기본 5초)과 `optional=true`(없으면 건너뛰고 계속)를 받는다.
v1에서 빼는 것은 포인터를 올려 두는 동작, `DRAG`, `SCROLL`, 좌표 클릭이다. 앞의 둘은 포인터 경로가 필요하고, 스크롤은 대상이
화면 밖일 때 실행기가 AX `AXScrollToVisible`이나 CDP 스크롤로 알아서 보이게 한다.

### 4.5 결과

문장마다 계획 7절의 결과 봉투를 돌려준다. 실행기가 diff로 판정한 `changed`를 하나 더 둔다.

| `effect` | 뜻 | 실행 계속 |
|---|---|---|
| `confirmed` | 값을 다시 읽어 일치 | 예 |
| `changed` | 엔진은 확인 못 했지만 동작 뒤 diff에 대상 창 변화가 있음 | 예 |
| `unverifiable` | 보냈고, diff로도 판단할 수 없음(예: 화면 밖 변화) | 예, 결과에 표시 |
| `suspected_noop` | 보냈지만 diff에 변화가 없음 | 아니오 |
| `partial` | 일부만 됨(입력 중 끊김, 열린 메뉴를 닫고 끝냄) | 아니오, `retry_safe: false` |
| `refused` | 보내지 않음. `next`에 이유별 다음 행동 | 아니오 |

도구 출력은 모델이 읽기 좋게 줄인다. 성공한 문장은 한 줄, 멈춘 문장은 이유와 `next`, 마지막에 대상 창의 diff
스냅샷이다. CLI `--json`은 봉투를 그대로 낸다.

### 4.6 동의 단위

> **2026-10-31 결정으로 대체됨(8.10절 "승인 단계 제거").** 아래 승인 설명(카드, 작업 허용, 항상 허용, 외부 Pi의 실행마다 승인, 업로드 카드)은 더 이상 동작하지 않는다. 지금은 묻지 않고 조작한다. 남은 것은 `confirm` 단계의 질문뿐이다.

> **2026-10-25 결정으로 바뀐 것(8.8절이 우선한다).** 승인은 앱이 아니라 작업(그 세션의 턴) 단위로 묻는다. 카드는
> `이번 작업 허용`, `항상 허용`, `거절`이다. 앱별 허용은 두지 않고, 설정에서 **차단 앱 목록**을 관리한다(기본은 비어 있음).
> `항상 허용`은 기본 꺼짐이라 처음에는 묻는다. 외부 Pi(`PICKY_CLI_CONTEXT` 없음)는 그대로 실행마다 묻는다.

- **턴 승인.** 입력 동작이 처음 나오면 실행기가 멈추고 HUD에 "피키가 TextEdit을 조작하려고 해요" 카드를 띄운다. 승인 범위는 그 세션의 그 턴, 그리고 카드에 나온 앱이다. 다른 앱이 나오면 다시 묻는다. "항상 허용"은 설정에서 앱별로 켠다.
- **Pickle.** 오래 도는 Pickle은 카드가 그 Pickle 카드에 붙는다(지금의 `ask_user_question` 표시와 같은 자리). 사용자가 답할 때까지 그 Pickle의 기기 제어만 멈추고 다른 일은 계속한다.
- **원격.** 폰에서 시킨 메인 턴(`origin: remote`)도 조작한다. 승인은 메인 에이전트의 질문으로 올려 폰과 Mac 어느 쪽에서든 받는다(8.8절).
- **외부 Pi.** `PICKY_CLI_CONTEXT`가 없는 CLI 호출은 실행마다 승인을 받는다. 항상 허용을 적용하지 않는다.

### 4.7 동시 실행

여러 Pickle이 같은 엔진을 쓴다. 실행기는 Picky 세션마다 Cua 세션 이름을 하나씩 쓴다(계획 7절 8번).

**지금 구현.** 실행기는 앱 전체에서 실행 하나만 받는다(`af4a8bf11`, 2026-10-24). 실행이 도는 동안 들어온
다른 실행은 대상 창과 상관없이 `refused`(`next: window_busy`)를 받는다. 확인만 하는 실행(`authorize`,
`indicate`, `consentWatch` 단계만 있는 `picky chrome` 요청, 8.10절)은 이 잠금을 거치지 않아서 기다리지도
거절되지도 않는다. 안내 모드가 떠 있으면 입력 동작이 있는 실행도 `window_busy`다(8.5절). 코드는
`PickyDeviceControlExecutor.run`이다.

**계획(구현하지 않음).** 창 단위로 잠가서 다른 창을 조작하는 Pickle끼리는 동시에 돌고, 같은 창은 먼저 잡은 쪽이
끝날 때까지 다른 쪽이 `window_busy`를 받는다. 커서를 가져가는 단계(`takeover_allowed`)는 Mac 전체에서 한 번에
하나다. 7절 4단계의 "창 잠금"이 이것이다.

### 4.8 예시

네이티브 앱, 메뉴와 입력:

```
[SNAPSHOT: app="com.apple.TextEdit"]
[TYPE: role=textbox index=1 text="회의 메모\n- 다음 주 배포"]
[MENU: path="파일 > 저장…"]
[WAIT_FOR: role=sheet timeout=3s]
[SET: role=textbox name="별도 저장" value="meeting-notes"]
[CLICK: role=button name="저장"]
[WAIT_FOR: role=sheet gone=true]
```

웹 양식(Chrome 격리 프로필):

```
[OPEN: url="https://example.com/signup"]
[WAIT_FOR: role=textbox name="Email"]
[TYPE: role=textbox name="Email" text="me@picky.day" replace=true]
[SET: role=checkbox name="Agree" checked=true]
[SET: role=combobox name="Plan" value="Pro"]
[CONFIRM: label="가입 버튼 누르기"]
[CLICK: role=button name="Sign up"]
[WAIT_FOR: role=heading name~="Welcome" timeout=10s]
```

모델 루프에서 `ref` 쓰기(두 번 호출):

```
# 첫 호출
[SNAPSHOT: app="com.tinyspeck.slackmacgap" query="Channels"]
# 결과에서 e12가 원하는 채널임을 확인한 뒤 두 번째 호출
[CLICK: ref=w8812:s3:12]
[WAIT_FOR: role=heading name~="#release"]
```

### 4.9 안내 모드 (사용자가 직접 누르게 안내)

피키가 조작하지 않고, 대상 위치를 보여 주며 사용자가 한 단계씩 누르게 한다. 계획 결정 12의 구현이다.
아무것도 조작하지 않으므로 조작 허용이 필요 없고, `device_control` 도구가 아니라 메인 에이전트 응답의
화면 그리기 DSL(`agentd/src/domain/annotation-dsl.ts`)에 태그 둘을 더한다. 응답과 함께 소리 내어 읽히는
흐름이라 기존 `RECT`, `LINE`, `PATH`처럼 태그를 해당 문장 바로 앞에 둔다.

```
[TARGET: x=980 y=716 w=64 h=24 label="보내기"] 이제 보내기를 눌러 주세요.
[TARGET: app="com.tinyspeck.slackmacgap" role=button name="보내기"] 이제 보내기를 눌러 주세요.
[HOVER: x=120 y=40 w=200 h=24 label="보기 메뉴"] 여기에 포인터를 올리면 메뉴가 열려요.
```

- **대상.** 스크린샷 좌표(기존 오버레이 DSL과 같은 픽셀 좌표·`SCREEN`)나 4.3절 선택자 중 하나로 지정한다. 선택자는 실행기의 읽기 전용 스냅샷으로 AX 프레임을 얻어 쓰므로 좌표보다 정확하다. 찾지 못하면 좌표로 대신하지 않고 태그를 무시한 채 문장만 읽는다.
- **한 번에 하나.** 응답 하나에 `TARGET`이나 `HOVER`는 하나만 둔다. 그 문장에는 그 동작 하나만 쓴다("이걸 누르고, 끌어서, 고르세요"처럼 묶지 않는다). 나머지 그리기 태그(`RECT` 등)는 함께 쓸 수 있다.
- **표시.** 마스코트가 대상 옆으로 날아가 머물고, 대상에 링(계획 5절, 1:1 목업 `3-1-guide`)을 띄우고, 응답 말풍선에 문장을 보여 준다. 사용자 커서는 사용자 것이다.
- **완료 감지.** `TARGET`은 대상 영역 안의 왼쪽 클릭을 `leftMouseDown` 전역 모니터로 감지한다. `HOVER`는 기존 `PickyHUDPointerMovementTap`으로 포인터가 영역 안에 0.6초 머무는 것을 감지한다. 전역 `mouseMoved` 모니터는 쓰지 않는다.
- **다음 단계.** 감지하면 화면을 다시 캡처하고, 메인 에이전트에 후속 턴을 보낸다. 내용은 원래 목표, 끝낸 단계 목록, 방금 끝낸 대상, 새 스크린샷이다. 모델이 다음 `TARGET`을 내거나 끝났다고 말한다. 모델이 생각하는 사이 사용자가 또 움직였으면 "새 스크린샷만 믿을 것"을 덧붙인다(Clicky와 같은 처리).
- **끝내기.** 다음 중 하나면 링과 말풍선을 거두고 마스코트가 커서 곁으로 돌아온다. 끝났다는 문장 없이 조용히 끝낸다.
  - 60초 동안 아무 일도 없음
  - 최대 12단계에 이름
  - 메인 취소 pill이나 esc 두 번
  - 모델이 `TARGET` 없이 답함
  - 안내 pill의 `그만두기` (8.1절)
- **진입점.** 사용자가 방법을 물을 때("어떻게 해?", "어디 눌러?"), 계획 4절 흐름에서 "위치만 보여 주기"를 골랐을 때, 계획 7.1절의 캔버스·게임처럼 조작할 수 없는 화면일 때.
- **원격·설정.** 원격(PWA) 턴에서는 쓰지 않는다. 설정에서 화면 그리기를 끄면 두 태그도 쓰지 않는다(`picky-runtime-contract.ts`의 오버레이 규칙과 같이 바뀐다).
- **확인할 것.** 단계마다 다시 캡처하는 화면이 "자동 화면 전송 제한" 설정과 맞는지 구현 전에 정한다. 사용자가 시작한 안내의 일부로 볼지, 단계마다 물을지다.

## 5. 표면별 세부

### 5.1 CLI

```
picky device snapshot --app com.apple.TextEdit [--query Save] [--json]
picky device run --script '<DSL>' | --file plan.picky-device [--param name=value] [--json]
picky device read --app … --role … --name …
picky device status            # 엔진 상태, 권한, 진행 중인 실행
picky device cancel [run-id]
```

- `run`이 기본이다. 나머지는 자주 쓰는 한 문장 실행의 단축이다.
- 종료 코드: 0 전부 계속 가능, 1 멈춤(`suspected_noop`/`partial`/`EXPECT` 실패), 2 거부, 64 문법 오류.
- CLI도 브로커를 거친다. Picky 앱이 떠 있지 않으면 `refused`(`next: app_unavailable`)다.

### 5.2 저장된 자동화

`~/Library/Application Support/Picky/automations/<이름>.picky-device`:

```
---
name: 주간 보고 내보내기
apps: [com.apple.iWork.Numbers]
params: [week]
authority: background
---
[MENU: app="com.apple.iWork.Numbers" path="파일 > 내보내기 > PDF…"]
[WAIT_FOR: role=sheet]
[SET: role=textbox name="파일 이름" value="report-${week}"]
[CLICK: role=button name="내보내기"]
```

- `ref`는 쓸 수 없고, `${이름}` 치환은 `value`, `text`, `url`에만 허용한다.
- 처음 실행할 때 사용자가 파일 내용과 `apps`를 보고 승인한다. 승인은 파일 해시에 묶여서 내용이 바뀌면 다시 묻는다.
- `authority`는 `background`(기본)나 `takeover_if_idle`이다. 후자도 계획 4절의 30초 규칙을 그대로 따른다.
- 실패하면 결과 봉투와 그 시점 스냅샷을 담아 Pickle을 만들 수 있다("이 자동화가 3단계에서 멈췄어요"). 고친 스크립트를 제안받아 사용자가 다시 승인한다.
- 실행 계기는 기존 기능을 쓴다. 손으로(HUD·CLI), 알람(`picky alarm-*`), 이후 일정 기능.
- 성공한 모델 실행을 자동화로 저장할 수 있다. 실행기가 `ref`를 실제로 맞은 요소의 선택자(`role`+`name`/`id`)로 바꿔 적는다.

### 5.3 스킬

`pi-skills/picky-device/SKILL.md`를 `picky-cli`처럼 번들하고 같은 설치기로 깐다. 내용은 CLI 사용법, DSL 요약,
"먼저 파일·CLI·API로 할 수 있는지 보고, 화면 조작은 마지막에" 같은 경로 선택 규칙, 결과를 읽는 법이다.
스킬은 문서일 뿐이고 권한을 주지 않는다.

### 5.4 메인·Pickle 도구

`device_control` 도구 하나를 메인과 Pickle 런타임의 `customTools`에 넣는다(`bootstrap.ts`). 설명에는 4.2~4.4절
요약만 두고, 메인의 상시 규칙(`picky-runtime-contract.ts`)에는 "화면 조작은 이 도구로, 승인 전에는 관찰만"
한 줄을 더한다. 기기 제어를 설정에서 끄면 오버레이 DSL처럼 도구를 빼고 규칙 문구를 바꾼다.

## 6. 실패와 복구

| 상황 | 결과 | 다음 행동(`next`) |
|---|---|---|
| Picky 앱 없음, 엔진 시작 실패 | `refused` | `app_unavailable` |
| 권한 없음 | `refused` | `needs_permission`(HUD가 설정 안내) |
| 승인 거절·무응답 | `refused` | `needs_approval` |
| 대상 0개(시간 초과) | `refused` | `observe_before_retry`, 마지막 스냅샷 첨부 |
| 대상 여러 개 | `refused` | `correct_request`, 후보 목록 첨부 |
| 다른 실행이 진행 중(지금은 대상 창과 상관없이, 4.7절), 안내 모드 중 입력 동작 | `refused` | `window_busy` |
| 백그라운드로 할 수 없는 단계, 사용자가 Mac을 쓰는 중이거나 화면이 잠김 | `refused` | `needs_takeover`(4절 흐름). 사용자가 자리를 비웠으면 앞에서 끝낸다(8.5.6) |
| 앞에서 조작하는 동안 사용자가 돌아옴 | `partial` | `user_took_over` |
| 백그라운드 조작 중 사용자가 대상 창을 클릭·입력 | `partial` | `user_took_over` |
| 사용자가 취소(pill, esc 두 번) | `partial` | `cancelled` |
| 엔진이 도중에 죽음 | `partial`, `retry_safe: false` | `observe_before_retry` |

## 7. 구현 순서

0. **안내 모드(4.9절).** 기기 제어 엔진 없이 화면 그리기 DSL과 마스코트만으로 만들 수 있어 따로 먼저 출시할 수 있다.
1. **L0·L1 뼈대.** Cua 데몬 수명(앱 시작 때가 아니라 첫 요청 때 띄우고, 유휴 시 종료), 텔레메트리 차단 설정(계획 7절 8번), IR 실행과 결과 봉투, 경로 선택. `tools/ax-control-poc/cua-compare.py` 시나리오를 IR로 옮겨 계약 테스트로 쓴다.
2. **L2·CLI.** `deviceControl` capability, `DeviceControlBroker`, `deviceControlRequested`/`completeDeviceControl` 프로토콜(Swift·TS 호환 검사 포함), `picky device run --json`. 이 단계에서는 동의를 "매번 승인"으로만 둔다.
3. **메인·Pickle 부착.** 2026-10-25에 CLI 통일로 바뀌었다(8.8절). 메인에 `picky device` 허용, 작업 단위 승인, 설정(켜기·항상 허용·차단 앱), 턴 취소 연결, `picky-device` 스킬. DSL 파서는 뒤로 미룬다. 마스코트 연출은 8.9절로 구현했다.
4. **Pickle과 스킬.** Pickle 런타임 도구, Pickle 카드 승인, 창 잠금(4.7절의 계획, 구현하지 않음), `picky-device` 스킬, 턴 출처(`origin`) 필드.
5. **자동화.** 파일 형식, 해시 승인, 매개변수, 알람 연결, 실패 시 Pickle 생성, 성공 실행 저장.

각 단계는 사용자가 요청할 때 시작한다. 1단계 전에 계획 8절의 남은 측정(다른 Space, Electron)을 마친다.

## 8. 구현 계약 (0~2단계, 2026-10-25)

7절 0~2단계를 구현할 때 TypeScript·Swift·스크립트가 공유하는 계약이다. 3단계 이후(DSL 파서, `device_control`
도구, 마스코트 비행, Pickle 승인 카드, 창 잠금, 자동화)는 여기서 다루지 않는다.

### 8.1 안내 모드 (0단계)

- **DSL.** 화면 그리기 DSL에 `[TARGET: x= y= w= h= label="…" step="2/3"]`와 `[HOVER: …]`를 더한다. 좌표는 `RECT`와 같은 스크린샷 픽셀이고 `SCREEN`이 적용된다. 0단계는 좌표만 받는다. 4.9절의 선택자 대상은 실행기가 있는 3단계에서 붙인다. 응답 하나에 둘 중 하나만 받고, 두 번째부터는 버린다(`droppedTags`). `step`은 `^\d{1,2}/\d{1,2}$`일 때만 쓴다.
- **와이어.** `PickyAnnotationShapeSchema`에 `target`, `hover`를 더한다. 두 모양은 `x`, `y`, `w`, `h`가 필수이고 `label`, 새 선택 필드 `step`(문자열)을 받는다. `text`, `replaceText`, `spotlight`, `commands`는 받지 않는다. 같은 `annotationOverlayRequested`로 간다. Swift 디코더는 같은 스키마를 따르고, `contracts/`에 왕복 픽스처를 둔다.
- **상시 규칙.** `picky-runtime-contract.ts`의 오버레이 절에 두 태그와 쓰는 법(사용자가 방법을 묻거나 조작 대신 위치만 보여 줄 때, 한 응답에 하나, 태그 뒤 문장에는 그 동작 하나, 다음 단계는 사용자가 누른 뒤 새 화면을 보고 정함)을 더한다. 화면 그리기가 꺼지면 두 태그도 금지 문구에 넣는다. 문구는 영어, 도구 정의처럼 언어 중립으로 쓴다.
- **앱.** 대상 링(1:1 목업 `TargetRing`: `DS.Colors.overlayCursorBlue` 2pt 테두리, 12% 채움, 반경 7, 대상보다 8pt 바깥)을 그리고, 기존 포인터·어노테이션 흐름으로 마스코트를 대상 옆에 둔다. 문장은 기존 응답 말풍선과 낭독을 그대로 쓴다.
- **감지.** `TARGET`은 대상 영역(화면 좌표) 안의 왼쪽 클릭을 `NSEvent` 전역·로컬 `leftMouseDown` 모니터로 감지한다. `HOVER`는 `PickyHUDPointerMovementTap`으로 영역 안에 0.6초 머무는 것을 감지한다. `mouseMoved` 전역 모니터는 쓰지 않는다.
- **끝내기.** 60초 무반응, 12단계, 메인 취소(pill·esc 두 번), 화면 그리기 장면 교체(사용자가 닫거나 새 응답이 그림을 바꿈), 안내 pill의 `그만두기` 중 하나면 링을 거두고 조용히 끝낸다. 영역 밖 클릭으로는 끝나지 않는다(2026-10-25 결정). 처음에는 다른 일을 시작한 것으로 보고 끝냈지만, 링을 살짝 빗나간 클릭이나 다른 창에서의 클릭에도 안내가 사라졌다. `그만두기`가 생겨 끝낼 방법이 분명해졌으므로 빗나간 클릭은 무시하고, 그 단계는 계속 기다린다.
- **위치 없는 단계 (`STEP`, 2026-10-25 추가).** 스크롤, 입력, 끌기, 앱 전환, 기다리기처럼 누를 한 곳이 없는 단계는 `[STEP: label="…" step="2/3"]`로 낸다. 좌표·`text`·`spotlight`는 받지 않고 링도 그리지 않는다. 응답 하나에 `TARGET`, `HOVER`, `STEP` 중 하나만 받는다. `STEP`은 아무것도 그리지 않으므로 장면 감시와 그림 닫기 버튼의 대상이 아니다(스크롤해도 안내가 끝나지 않는다). `STEP`의 무반응 한도는 180초다.
- **단계 번호 (2026-10-25 결정).** 단계 번호는 앱이 센다(끝낸 단계 수 + 1, `화면 확인 중`에는 방금 끝낸 단계). 전체 단계 수는 보여 주지 않는다. 처음에는 모델이 `step="2/3"`을 적었지만, 모델은 새 화면을 보고 한 단계씩만 정하므로 전체 수는 첫 화면에서 짐작한 값이었다. 그래서 `1/3` 다음에 `2/4`가 나오거나 `2/3`에서 끝나 기준을 알 수 없었다. 상시 규칙은 단계 번호를 쓰지 말라고 한다. 예전 대화의 영향으로 `step`이 붙은 태그도 그대로 받되 값은 쓰지 않는다(파서·와이어 형식은 바꾸지 않았다).
- **안내 pill.** 안내가 진행되는 동안 응답 중지 pill 자리(커서가 있는 화면 위쪽 가운데)에 `안내 2단계 | 완료 | 그만두기` pill을 띄운다. 모든 단계에 보이므로, 키보드로 해냈거나 링이 조금 빗나가도 `완료`로 넘어갈 수 있다. `STEP` 단계에서는 `완료`를 강조하고 아래에 안내 문구를 붙인다. 누른 뒤에는 `화면 확인 중`으로 바뀌고, 다음 단계나 안내 종료까지 유지된다. `완료`는 클릭 완료와 같은 후속 턴을 보내되 지시문에 "pressed Done"이라고 적는다. `그만두기`는 조용히 끝내고, 모델이 다음 단계를 고르는 중이면 그 턴도 취소한다. 응답 중지 pill이 떠 있으면 그 아래 6pt에 놓는다. 패널은 포커스를 가져가지 않고 화면 캡처에서 빠지며, 이 패널 위 클릭은 안내 클릭 감지에 넘기지 않는다(`Picky/Overlay/PickyGuideStepPill*.swift`).
- **후속 턴.** 감지하면 앱이 화면을 새로 캡처해 메인 에이전트에 후속 요청을 보낸다. 사용자가 시작한 안내의 일부이므로 "자동 화면 전송 제한" 설정과 관계없이 캡처한다. 요청 본문은 모델용 영어 지시문이다: 원래 목표(안내를 시작한 사용자 요청), 끝낸 단계 목록, 방금 끝낸 대상의 `label`, "새 스크린샷만 믿을 것, 다음 한 동작만 `TARGET`/`HOVER` 하나로, 끝났으면 태그 없이 짧게"를 담는다. 대화에는 이 지시문 대신 짧은 표시(예: `안내 2단계 완료`)만 보인다. 기존 제출 경로와 출처 표시를 재사용하고 새 프로토콜 명령은 만들지 않는다.

### 8.2 브리지 프로토콜 (2단계)

- **capability.** `deviceControl`. 앱(desktop)만 등록하며 `DESKTOP_BRIDGE_CAPABILITIES`에 넣는다.
- **요청 이벤트.** `deviceControlRequested { requestId, request: DeviceControlRequest }`. `DESKTOP_ONLY_EVENT_TYPES`에 넣고, 데몬은 capability를 가진 첫 앱 소켓 하나에만 보낸다(설정 브로커와 같은 방식).
- **응답 명령.** `completeDeviceControl { requestId, result: DeviceControlRunResult }`. Host는 기존 규칙대로 요청한 데몬으로 돌려보낸다. 이미 끝난 요청(시간 초과, 호출한 쪽이 끊김)에 대한 늦은 응답은 오류 없이 로그만 남기고 버린다.
- **취소 이벤트.** `deviceControlCancelled { requestId }`(`DESKTOP_ONLY_EVENT_TYPES`). 브로커가 자기 시간 제한에 도달하거나 `runDeviceControl`을 보낸 소켓이 닫히면 요청을 받은 앱 소켓에 보낸다(Host를 거치는 경우 데몬이 보는 소켓은 Host 링크라서 후자는 직접 연결에서만 동작한다). 앱은 그 실행을 멈추고(진행 중인 엔진 호출을 놓고, 승인 질문을 거두고, 다음 단계를 시작하지 않고, 브라우저 세션을 끝낸다) 메인 취소 pill·esc 두 번도 같은 취소를 쓴다.
- **브로커.** `agentd/src/features/device-control/`에 `SettingsControlBroker` 형태로 둔다. 시간 제한은 `limits.maxDurationMs + 120000`(승인 대기)이고, 앱 소켓이 끊기거나 앱이 없으면 `status: "refused"`, `next: "app_unavailable"` 결과로 끝낸다. 브로커가 `caller`를 채우고 표면이 보낸 값은 버린다.

### 8.3 IR (`DeviceControlRequest`, version 1)

```ts
{
  version: 1,
  caller: { surface: "cli" | "tool", origin: "desktop" | "remote" | "external", sessionId?: string, label?: string },
  steps: Step[],            // 1..32
  limits: { maxDurationMs: number }  // 기본 60000, 최대 300000
}
Target = { ref: string }   // "w<windowId>:s<snapshotId>:<row>" 정확히 이 형식
       | { app: string, window?: string, role?: Role, name?: string, nameContains?: string, id?: string, index?: number }
Role   = "button"|"textbox"|"checkbox"|"combobox"|"link"|"menuitem"|"heading"|"dialog"|"sheet"|"window"|"statictext"|"radio"|"tab"|"cell"|"row"|"image"|"other"
Step   = { op: "snapshot", app: string, window?: string, query?: string, max?: number, frames?: boolean }
       | { op: "read", target: Target }
       | { op: "wait_for", target: Target, gone?: boolean, value?: string, timeoutMs?: number }
       | { op: "expect", target: Target, value?: string, checked?: boolean }
       | { op: "click", target: Target, action?: "press"|"open"|"confirm"|"show_menu"|"show_alternate_ui", timeoutMs?: number, optional?: boolean }
       | { op: "set", target: Target, value?: string, checked?: boolean, timeoutMs?: number, optional?: boolean }
       | { op: "type", target: Target, text: string, replace?: boolean, timeoutMs?: number, optional?: boolean }
       | { op: "key", app: string, window?: string, combo: string }
       | { op: "menu", app: string, path: string[] }
       | { op: "open", url?: string, app?: string }   // 둘 중 하나
       | { op: "confirm", label: string }
       | { op: "scroll", target?: Target, app?: string, window?: string, direction: "up"|"down"|"left"|"right", amount?: number }
       | { op: "pointer", target?: Target, app?: string, window?: string, x?: number, y?: number,
           gesture?: "click"|"double_click"|"right_click" }   // target 또는 app+x+y. hover는 없다(8.13절)
       | { op: "screenshot", app: string, window?: string }
       | { op: "choose_file", app: string, window?: string, files: string[], timeoutMs?: number }   // files 1..10, 한 폴더
```

`pointer`와 `screenshot`은 손쉬운 사용이 모자란 앱(Electron·웹 기반 앱에서 트리에 안 나오는 팝업, 접근성 누르기를 무시하는 버튼)을 위한 대체 수단이다. 좌표는 창 왼쪽 위에서 잰 포인트이고(대상이 있으면 그 요소의 왼쪽 위, x·y가 없으면 요소 가운데), `snapshot`의 `frames`가 행마다 `@x,y wxh`로 같은 좌표를 보여 준다. 실행기는 보내기 직전에 엔진(`get_window_state`, 트리 없이 그림만, 긴 변 = 창의 포인트 크기)으로 창 그림을 받아 좌표를 그 그림의 픽셀로 바꾸고, `capture_id`를 붙여 Cua `click`(`count`, `button`)이나 `move_cursor`(창 대상)로 백그라운드 전달한다. 트리를 읽은 뒤 창 크기가 바뀌었거나, 창 좌표(`app`)일 때 호출자가 마지막으로 본 `screenshot`·`frames` 스냅샷 이후 창 크기가 바뀌었으면 보내지 않는다(`observe_before_retry`). 창 이동은 좌표가 창 기준이라 상관없다. 다른 입력과 같은 차단·설정·개입 검사를 거치고, 트리에 변화가 없으면 `suspected_noop`이 아니라 `unverifiable`로 실행을 이어 간다. `screenshot`은 관찰 단계라 입력 표시를 남기지 않고 ref도 무효로 만들지 않으며, 그림을 앱 임시 폴더의 `PickyDeviceScreenshots`에 저장해 `imagePath`로 알린다(1시간 지난 그림은 다음 저장 때 지운다). 그림을 받지 못하면 화면 기록 권한 안내와 함께 `needs_permission`이다. 폰에서 시작한 요청(메인 턴과 그 서브에이전트)도 `screenshot`을 쓸 수 있다. "원격 동작은 Mac 화면을 찍지 않는다"의 예외로, 사용자 편의를 우선해 2026-12-13에 정했다. 저장한 그림은 다른 단계 결과처럼 에이전트가 읽을 수 있다.

`caller.label`은 Pickle 제목일 때만 채운다. 앱이 40자로 줄이고 "Pickle ‘…’" 표지를 직접 붙이며, 외부 호출자는 앱이 현지화한
이름("Pi 터미널")으로 보여 준다. 모델이 정한 이름이 시스템 문구처럼 보이지 않게 하기 위해서다.
`caller.origin`은 `PICKY_CLI_CONTEXT`가 있으면 `desktop`(0~2단계에서는 턴 출처 필드가 없어 원격 여부를 아직 구분하지 못한다), 없으면 `external`이다.

### 8.4 결과 (`DeviceControlRunResult`)

```ts
{
  status: "completed" | "stopped" | "refused",
  steps: Array<{
    index: number, op: string,
    dispatched: boolean,
    effect: "confirmed"|"changed"|"unverifiable"|"suspected_noop"|"partial"|"refused"|"observed",
    evidence?: "verified_change"|"diff_change"|"delivery_accepted"|"request_refused",
    retrySafe: boolean,
    next?: "none"|"observe_before_retry"|"correct_request"|"needs_takeover"|"needs_approval"|"needs_permission"|"app_unavailable"|"engine_unavailable"|"window_busy"|"user_took_over"|"cancelled"|"blocked_target",
    elapsedMs: number,
    detail?: string,          // 사람이 읽는 한 줄
    snapshot?: string,        // snapshot·read·실패 시점: ref가 붙은 압축 트리 텍스트
    value?: string,           // read 결과
    imagePath?: string        // screenshot이 저장한 그림 파일
  }>,
  snapshotRefs?: string[]
}
```

관찰 단계(`snapshot`, `read`, `wait_for`, `expect` 성공)는 `effect: "observed"`다. `stopped`는 계속할 수 없는 결과가 나온 단계에서 멈춘 경우다.

### 8.5 실행기 (1단계, `Picky/DeviceControl/`)

- **엔진 위치.** `PICKY_CUA_DRIVER_PATH` → 번들 `Contents/Helpers/cua-driver` 순으로 찾는다. 없으면 모든 요청을 `refused`, `next: "engine_unavailable"`로 끝낸다.
- **프로세스.** `Process`로 직접 띄운다(LaunchServices 금지). 인자 `serve --embedded --socket <socket> --no-overlay --no-permissions-gate --host-bundle-id <번들 ID> --grant existing-profile`(마지막 인자는 8.5.2절). 환경 변수 `CUA_DRIVER_EMBEDDED=1`, `DO_NOT_TRACK=1`, `CUA_DRIVER_RS_TELEMETRY_ENABLED=false`, `CUA_DRIVER_RS_UPDATE_CHECK=false`, `CUA_DRIVER_TELEMETRY_HOME=<앱 지원 폴더>/cua`, `CUA_DRIVER_PARENT_LIVENESS_STDIN=1`(인자 `--parent-liveness-stdio`만으로는 문서화되지 않았고 모르는 플래그는 무시되므로 환경 변수도 준다). 띄우기 전에 그 폴더의 `config.json`에 `telemetry_enabled: false`를 쓴다. 소켓은 같은 폴더 안 `cua.sock`이다(경로 길이 104바이트 제한을 넘으면 `/tmp/picky-cua-<uid>.sock`). 첫 요청 때 띄우고, 5분 동안 요청이 없거나 앱이 끝날 때 멈춘다. 엔진이 SIGKILL로 죽으면 격리 Chromium과 그 프로필 폴더(`~/Library/Application Support/CuaDriver/BrowserProfiles/isolated-*`)가 남는 것을 0.38.0에서 확인했다(실측). 그래서 앱은 `browser_prepare`가 돌려준 `prepared_pid`를 `<앱 지원 폴더>/cua/browser-pids.json`에 적어 두고, 다음 엔진 시작과 앱 종료 때 아직 살아 있으면서 명령줄에 그 프로필 경로가 있는 것만 끝내고 프로필 폴더를 지운다(재활용된 pid는 건드리지 않는다).
- **소켓.** 호출마다 연결 하나를 열고 `{"method":"call","name":<tool>,"args":<json>}\n`을 보내 응답 한 줄 `{"ok":bool,"result"?,"error"?,"exit_code"?}`을 읽는다. 모든 호출에 `args.session = "picky-<sessionId 또는 external>"`을 넣는다.
- **경로.** 대상 앱이 `com.google.Chrome`, `com.microsoft.edgemac`, `com.brave.Browser`면 브라우저 도구(`browser_prepare` 격리 프로필 → `get_browser_state` → `browser_click`/`browser_type`/`browser_select`/`browser_navigate`)를 쓰고, 나머지는 AX 도구(`get_window_state`, `click`, `set_value`, `type_text`, `press_key`/`hotkey`, `invoke_menu`, `launch_app`)를 쓴다. `open url`은 격리 Chrome에서 연다. 사용자가 Mac을 쓰는 동안에는 포그라운드 전달을 쓰지 않는다. 엔진이 뒤에서는 할 수 없다고 거절하면 `refused`, `next: "needs_takeover"`다. 사용자가 자리를 비웠으면 그 단계를 앞에서 끝낸다(8.5.6).
- **시간 제한.** 엔진 호출 하나하나(재읽기와 브라우저 세션 종료 포함)의 시간 제한은 실행의 남은 시간을 넘지 않는다(최소 1초). 승인 대기 시간은 실행 시간에서 빼 주고, 사용자 응답 대기 총량은 110초다. 사용자가 거절한 경우와 질문할 시간이 다 된 경우는 같은 `needs_approval`이지만 `detail`이 다르다.
- **엔진 재시작.** 실행 중에 엔진 프로세스가 다시 뜨면(새 데몬에는 세션·창·스냅샷이 없다) 그 단계에서 실행을 멈춘다. 입력을 보냈을 수 있으면 `partial`, 아니면 `refused`이고 `next`는 `observe_before_retry`다. 영수증과 브라우저 세션 상태도 버린다.
- **앞에 있는 앱.** 처음에는 대상 앱이 맨 앞이면 입력을 `needs_takeover`로 거절했지만, 2026-10-25부터 대상 앱이 맨 앞이어도 조작한다(아래 "사용자 개입"). 사용자가 앞에 띄워 둔 앱을 맡기는 것은 자연스럽고, 그 창을 사용자가 만지면 개입으로 멈추기 때문이다.
- **안내 모드와 동시 실행.** 안내 모드와 기기 제어 실행은 함께 돌지 않는다. 실행 중에는 안내가 시작되지 않고(타깃은 무시하고 로그만), 안내가 떠 있으면 입력 동작이 있는 실행은 `refused`, `next: "window_busy"`다.
- **영수증.** 실행기가 낸 `ref`만 받는다. 입력 동작 하나가 끝나면 그 창의 `ref`는 모두 무효가 되고, 다음 입력 동작 전에 실행기가 다시 읽는다. 선택자는 매 단계 새 스냅샷에서 푼다. 0개면 `timeoutMs`(기본 5000)까지 0.15초 간격으로 다시 읽으며 기다리고(`wait_for`도 같은 간격), 2개 이상이면 `index`가 없을 때 `refused`, `next: "correct_request"`와 후보 목록을 낸다.
- **판정.** 엔진이 `confirmed`면 그대로 둔다. 아니면 동작 뒤 `since: "latest"` 다시 읽기로 대상 창에 변화가 있으면 `changed`, 없으면 `suspected_noop`다. 앱이 동작을 조금 늦게 반영할 수 있어서, 첫 다시 읽기에 변화가 없으면 0.35초 동안 창을 지켜본다. 읽기가 그 안에 끝날 만큼 빠르면 0.1초 간격으로 다시 읽어 변화가 보이는 대로 `changed`로 끝내고, `suspected_noop`은 0.35초가 지난 뒤 시작한 읽기에서만 내린다. 읽기가 느린 앱(2026-12-16 측정: Telegram·Zed 15~150ms, Slack 130~700ms, KakaoTalk 약 1초)은 중간 읽기 없이 0.35초 뒤 한 번 더 읽는다. 0.35초 쉬고 한 번만 다시 읽던 것과 판정 시점은 같고, 늦게 반영되는 변화를 더 일찍 본다. `set checked=`는 현재 값과 같으면 보내지 않고 `confirmed`다.
- **차단.** 터미널(`com.apple.Terminal`, `com.googlecode.iterm2`, `com.mitchellh.ghostty`, `dev.warp.Warp-Stable`, `net.kovidgoyal.kitty`, `io.alacritty`, `com.github.wez.wezterm`, `org.tabby`, `co.zeit.hyper`), Picky 자신, 비밀번호 관리자와 Apple의 암호·키체인 접근 앱(아래 표), `com.apple.systempreferences`, `com.apple.SecurityAgent`, `com.apple.loginwindow`, `com.apple.LocalAuthentication.UIAgent`는 `refused`, `next: "blocked_target"`다. 목록의 항목은 그 아래 ID와 그 앱의 Setapp판까지 막는다. `com.lastpass`는 `com.lastpass.helper`를 막고 `com.lastpassword`는 막지 않는다. 헬퍼, 베타, 다음 주 버전이 정확한 ID 목록을 빠져나가던 문제(sur-cai/macos-computer-use-kit 557cba7d) 때문이다. Setapp은 판매하는 앱의 ID를 `<원래 ID>-setapp`으로, 그 앱의 헬퍼를 `<원래 ID>-setapp.<이름>`으로 짓게 한다([Set an app bundle ID](https://docs.setapp.com/docs/set-an-app-bundle-id)). 그래서 `com.hicknhacksoftware.MacPass`는 `com.hicknhacksoftware.MacPass-setapp`도 막는다. 사용자가 설정에서 막은 앱도 같은 규칙으로 읽는다.
  - **비밀번호 관리자 목록(2026-12-20 조사, `PickyDeviceControlSafetyPolicy.passwordManagerBundleIDs`).** 비밀번호 관리자만 내는 회사는 벤더 접두어로 넣고, 다른 앱도 내는 회사(Keeper의 KeeperChat, Siber Systems의 GoodSync, Outer Corner의 Stickers)는 비밀번호 관리자의 ID로 넣는다. 근거는 Mac App Store 조회 API(`itunes.apple.com/search`, `lookup`의 `bundleId`)와 개발사의 다른 앱 목록, Homebrew cask의 `quit`·`zap`에 적힌 ID, 개발사 문서, 이 Mac에 설치된 앱의 `Info.plist`다.

    | 앱 | 항목 | 확인한 ID와 근거 |
    | --- | --- | --- |
    | 1Password | `com.1password`, `com.agilebits` | `com.1password.1password`(cask), `com.1password.safari`, `com.agilebits.onepassword7`(App Store) |
    | Bitwarden | `com.bitwarden` | `com.bitwarden.desktop`(App Store, cask) |
    | LastPass | `com.lastpass` | `com.lastpass.lastpassmacdesktop`(cask), `com.lastpass.lastpassforsafari`(App Store) |
    | Dashlane | `com.dashlane` | `com.dashlane.dashlanephonefinal`(App Store) |
    | NordPass | `com.nordpass`, `com.nordsec.nordpass` | 웹 배포판 `com.nordsec.nordpass`(cask), App Store판 `com.nordpass.safari.app.password.manager`. Nord Security의 다른 앱(`com.nordvpn.NordVPN`)은 막지 않는다 |
    | Keeper | `com.keepersecurity.passwordmanager`, `com.keepersecurity.safari`, `com.callpod.keepermac` | 웹 배포판(cask), App Store판 `com.callpod.keepermac.lite`, `com.keepersecurity.safari.keeperfill` |
    | Enpass | `in.sinew` | `in.sinew.Enpass-Desktop`(App Store, cask), 옛 판 `in.sinew.Walletx`(App Store) |
    | KeePassXC, KeePassX | `org.keepassxc`, `org.keepassx` | `org.keepassxc.keepassxc`, 옛 ID `org.keepassx.keepassxc`(cask) |
    | Strongbox | `com.markmcguill.strongbox` | `com.markmcguill.strongbox`, `.pro`(개발사 FAQ), `.mac`, `.mac.pro`(App Store) |
    | Proton Pass | `me.proton.pass` | `me.proton.pass.electron`(cask), `me.proton.pass.catalyst`(App Store) |
    | RoboForm | `com.sibersystems.RoboForm`, `com.sibersystems.RoboFormMac` | App Store, cask(`com.SiberSystems.RoboForm`) |
    | MacPass | `com.hicknhacksoftware.MacPass` | cask |
    | Secrets | `com.outercorner.Secrets`, `com.outercorner.Secrets-safari` | App Store |
    | KeePassium | `com.keepassium` | `com.keepassium.ios`, `.pro`(App Store) |
    | mSecure | `com.mseven` | `com.mseven.msecuremac`(App Store) |
    | Norton, ESET, Bitdefender, Kaspersky, Avira | `com.symantec.NortonPasswordManager`, `com.eset.passwordmanager`, `com.bitdefender.securepass`, `com.kaspersky.kpm`, `com.avira.passwordmanager` | App Store(Kaspersky는 macupdater 목록) |
    | Zoho Vault, Passwarden, SafeInCloud, pCloud Pass, Codebook | `com.zoho.vault`, `com.keepsolid.passwarden`, `com.safeincloud`, `com.pcloud.pcloudPass`, `net.zetetic.Strip` | App Store |
    | Buttercup, KeeWeb, Padloc | `pw.buttercup`, `net.antelle.keeweb`, `app.padloc` | cask |
    | 암호, 키체인 접근 | `com.apple.Passwords`, `com.apple.keychainaccess` | 이 Mac(macOS 27.2)의 `Info.plist`. 암호 앱의 메뉴 막대 항목은 `com.apple.Passwords.MenuBarExtra` |

  - **앱 이름 규칙은 두지 않는다.** 조사한 앱은 모두 배포판마다 정해진 번들 ID가 있어 위 표로 막을 수 있다. 실행 단계는 앱을 번들 ID로 지정하고 차단 검사도 그 ID로 한다. 앱 이름은 화면에 보이는 글자라 언어마다 다르고("암호"/"Passwords"), Finder에서 바꿀 수 있으며, 스토어 이름과도 다르다("Secrets - Password Manager"는 "Secrets"로 설치된다). 이름에 쓰이는 단어(Password, Vault, Keeper, Secrets)는 Recipe Keeper, Photo Vault, 비밀번호 생성기 같은 다른 앱에도 흔하다. 표에 없는 앱은 사용자가 설정의 차단 목록에 넣는다. Sticky Password는 Mac판 ID를 확인하지 못해 넣지 않았다.
- **키 조합.** `key`의 주소창(cmd/ctrl+L)·탭 전환(cmd+1~9, cmd+[ ], cmd+option+←→, ctrl+tab) 조합은 거부한다.
- **승인(2026-10-31에 8.10절 "승인 단계 제거"로 대체됨).** 2단계는 입력 동작이 있는 실행마다 한 번 묻는다(관찰만 있으면 묻지 않는다). 기존 메인 질문 패널을 앱 안에서 띄우고, 제목은 호출자와 대상 앱(예: "Pi 터미널에서 Chrome 조작을 요청했어요"), 선택지는 `이번만 허용`, `거절`이다. 거절·닫기·시간 초과는 `refused`, `next: "needs_approval"`. `confirm` 단계도 같은 패널로 묻는다. 문구는 `picky-ux-writing` 기준으로 `Localizable.xcstrings`에 넣는다.
- **표시.** 실행 중에는 기존 커서 활동 칩에 `<앱> 조작 중`을 띄우고(단계 수는 8.12절에서 뺐다), 입력 동작 대상에 8.1의 링을 보여 준다. 마스코트 비행은 8.9절이다.
- **사용자 개입 (2026-10-25 수정).** 사용자가 대상 창 안을 클릭하거나, 대상 앱이 맨 앞일 때 키를 누르면 다음 단계 전에 멈춘다(`user_took_over`). 감지는 `leftMouseDown`/`keyDown` 전역 모니터이고, 하드웨어에서 온 이벤트만 센다(엔진이 보낸 합성 입력은 제외). 앱 활성화는 더 이상 개입으로 보지 않고, 대상 앱이 맨 앞이어도 조작한다. 실측(카카오톡)에서 Picky의 Return 입력으로 대화창이 열리며 앱이 앞으로 왔는데 이를 사용자 전환으로 보고 멈췄고, 다음 요청은 맨 앞이라 거절됐다. 실행기 활성화를 몇 초 동안 무시하던 방식과 "N초 입력 없음" 같은 시간 기준은 개입 감지에 쓰지 않는다. 시간 기준은 원인을 구분하지 못하고 쉽게 어긋나기 때문이다. 입력 없는 시간은 "사용자가 자리에 있는가"를 정할 때만 쓴다(8.5.6). 사용자가 자리를 비워 Picky가 대상 앱을 앞으로 가져온 동안에는 대상 창이 아니어도 클릭·키·스크롤·제스처, 그리고 포인터 움직임까지 사용자가 돌아온 것으로 보고 다음 입력 전에 멈춘다(`user_took_over`).
- **앞 앱 되돌리기 (2026-10-25).** 사용자가 대상 앱을 앞에 띄워 두고 시키는 것은 자연스럽지만, Picky의 조작이 앱을 앞으로 끌어내 사용자를 방해해서는 안 된다. 접근성 경로의 입력 단계(`click`, `set`, `type`, `key`, `menu`)를 보내기 직전에 맨 앞 앱이 대상이 아니면 기록하고, 단계가 끝난 뒤·다음 단계 직전·실행 끝에 대상 앱이 맨 앞이고 그사이 사용자의 하드웨어 입력(클릭, 키, 보조 키, 우클릭, 스크롤, 제스처)이 없었으면 기록한 앱을 다시 앞으로 올린다. 처음부터 대상이 맨 앞이었거나 `open` 단계면 되돌리지 않는다. 되돌리기는 개입으로 보지 않는다(`PickyDeviceControlFrontRestorePolicy`, `PickyDeviceControlFrontKeeper`). 사용자가 자리를 비워 Picky가 대상을 앞으로 가져온 실행은 단계마다 되돌리지 않고(앞으로 가져온 이유가 그 앱이 앞에 있어야 하는 것이므로), 실행이 끝날 때 한 번 되돌린다(8.5.6).
  - **되돌리는 방법 (2026-12-20).** 단계마다 되돌릴 때와 실행 끝에 되돌릴 때 모두 같은 함수(`PickyDeviceControlFrontKeeper.putBack`)로 엔진 `bring_to_front`를 부른다. pid와 함께 macOS 창 목록에서 그 앱의 맨 위 창(`window_id`)을 보낸다. 창이 여러 개인 앱에 pid만 보내면 엔진이 `ambiguous_window_target`으로 거절한다(VM 2026-12-20, 픽스처의 창 두 개). 그 전까지 실행 끝 되돌리기(#139)는 pid만 보내서, 사용자 앱의 창이 여러 개면 엔진이 거절하고 `activate`로 넘어갔다. Picky가 뒤에 있을 때 `NSRunningApplication.activate`로 부탁하면 macOS 14부터 무시될 수 있고, 엔진의 `bring_to_front`는 VM에서 SSH 셸이 띄운 엔진으로도 앞으로 가져왔다(8.5.6). 이 호출은 실행의 취소를 거치지 않고 엔진에 2초 제한으로 바로 보내, 단계 도중 취소된 실행도 앞 앱을 되돌린다. 엔진이 실패하면(엔진이 없음, 시간 초과, 거절) `NSRunningApplication.activate`로 한 번 더 부탁한다. macOS가 무시해도 잃는 것이 없고, 엔진이 없을 때 남은 방법은 그것이다. 엔진에 묻는 사이(최대 2초, 엔진을 다시 띄우면 더 길다) 사용자가 클릭이나 키를 쳤으면 `activate`는 부르지 않는다. 사용자가 그사이 고른 앱이 앞에 남는다. 결과에는 적지 않는다. 되돌리기는 단계 결과가 나온 뒤에 일어나고, 에이전트가 할 수 있는 일이 없다.
  - **VM 확인 (2026-12-20, 골든 VM 복제본 macOS 27.0, 엔진 0.77.0).** `putsTheHolderBackAfterTheFixtureComesForward`가 통과했다. Holder가 맨 앞일 때 픽스처를 누르고 엔진이 픽스처를 앞으로 가져오자(테스트가 픽스처의 자기 활성화 대신 넣은 것. 픽스처의 `NSApp.activate(ignoringOtherApps:)`는 뒤에서 무시된다), 실행기가 엔진 `bring_to_front`(Holder의 pid와 창)로 Holder를 되돌렸고 `activate`는 부르지 않았다. 픽스처가 처음부터 맨 앞이면 아무것도 되돌리지 않았다. 같은 실행에서 `finishesThePopupInFrontWhileTheUserIsAwayThroughARealDaemon`도 통과했다(실행 끝에 Holder로 돌아옴). 이 VM에서는 `activate`가 무시되는 조건을 재현하지 못했다. 테스트 호스트, SSH로 띄운 명령줄 도구 모두 다른 앱을 `activate`로 앞으로 가져왔고, VNC로 사용자 클릭을 넣은 뒤에도 같았다. 무시되는 모습은 호스트 Mac(macOS 27.2.1)의 라이브 테스트 기록(8.7 "대상 앱이 맨 앞일 때")에만 있다.
- **권한.** 손쉬운 사용이 없으면 `refused`, `next: "needs_permission"`.

### 8.5.1 확정한 제품 결정 (2026-10-25)

- **승인 카드 범위(2026-10-31에 대체됨, 8.10절).** 카드는 호출자와 대상 앱 이름만 보여 준다. 단계 내용(입력할 글자, 메뉴 경로)은 넣지 않는다. 한 번 허용하면 그 실행의 입력 단계 전체(최대 32개)에 적용된다.
- **브라우저 외 웹 표면.** Safari, Arc, Firefox처럼 브라우저 도구가 지원하지 않는 앱은 AX 경로로 사용자의 실제 창을 조작하는 것을 허용한다. 피키 전용 격리 창 규칙은 Chromium 계열(결정 11)에만 적용된다.
- **안내 모드 화면 전송 표시.** 별도 문구를 붙이지 않는다. 안내 후속 턴의 사용자 줄에는 실제로 보낸 화면의 썸네일이 붙는다(`PickyUserBubbleView`의 화면 첨부). 문구를 따로 두면 같은 정보가 두 번 나오고, 캡처가 실패해도 남아 사실과 어긋날 수 있다.

### 8.5.2 사용자 브라우저 연결과 브라우저 창 수명 (2026-10-30)

> 2026-10-31: 8.10이 대체했다. 기록으로 남긴다. 브라우저 경로, Picky 창, 쿠키 복사, 자체 DevTools 연결, 웹 전용 op는 코드에서 지웠다.

계기: 사용자가 보고 있던 Notion 페이지에서 상태 변경을 맡겼는데, Chromium 대상이 로그인 없는 격리 창만 가리켜서 할 수 없었다. 격리 창은 실행 하나가 끝나면 닫혀서 `open`과 그다음 `snapshot`을 따로 부르면 창이 이미 없었다. 그 결과 에이전트가 별도 CDP 스킬로 돌아갔고, 승인 카드·마스코트·차단 목록을 거치지 않는 경로가 생겼다. 결정 11의 뒷부분(로그인된 프로필은 승인 뒤 붙는다)을 구현해 브라우저도 이 실행기 한곳으로 모은다.

- **엔진 권한.** Picky가 신뢰된 실행자로 `--grant existing-profile`을 넘긴다. 사용자 동의는 엔진이 아니라 실행기의 승인 카드가 받는다.
- **대상.** Chromium 번들 ID 대상은 이 호출자가 연 Picky 창이 있으면 그 창, 없거나 `window`가 다른 창을 가리키면 사용자의 창이다. 사용자 창은 일반 앱처럼 `list_windows`와 창 선택 규칙(맨 앞 창 또는 `window` 제목)으로 고르고, Picky 창의 pid는 후보에서 뺀다. 탭은 그 창이 지금 보여 주는 탭이며, 실행마다 다시 바인딩해서 사용자가 탭을 바꾼 결과를 따른다.
- **연결.** 바인딩(`get_browser_state` pid+window_id)이 `browser_consent_required`나 `browser_requires_setup`으로 거절되면 승인 카드를 띄운 뒤 `browser_prepare {pid, window_id, strategy:{kind:"existing_profile"}, delivery_mode:"foreground"}`를 부른다. 이때 Chrome이 자기 원격 디버깅 허용 창 때문에 한 번 앞으로 나오고, 엔진이 원래 앞 앱을 되돌린다. 사용자도 이 동작을 받아들였다. 엔진은 같은 브라우저 연결을 30분 유휴, 최대 8시간까지 공유하므로 이후 실행은 보기만 할 때 다시 묻지 않는다. 입력은 평소처럼 실행마다 승인 규칙을 따른다.
- **수명.** 브라우저 세션(Picky 창 `picky-<id>-browser`, 사용자 창 `picky-<id>-chrome`)은 실행이 끝나도 남는다. 다음 실행이 시작할 때 Picky 창은 5분, 사용자 창은 30분 동안 아무도 쓰지 않았으면 끝낸다. 엔진 프로세스도 사용자 브라우저에 붙어 있는 동안에는 5분이 아니라 30분 쉬어야 내려간다. Chrome은 새 DevTools 연결마다 허용을 묻고, 새 엔진은 곧 새 연결이다. 30분은 Cua가 연결을 붙들어 두는 유휴 시간과 같다. Picky 창을 띄우다 실패하거나 취소되면 그 자리에서 끝낸다. 엔진이 다시 뜨면 모두 버린다.
- **실측(2026-10-30, Cua 0.38.0).** 별도 소켓의 임베드 데몬으로 확인했다. 연결 전 바인딩은 `browser_consent_required`와 `next_call`을 돌려주고, 백그라운드 `browser_prepare`는 `background_unavailable`(변화 없음)이며, foreground는 `attached_existing_profile`로 붙었다(원격 디버깅이 이미 켜져 있어 허용 창 없음). 다시 바인딩하면 활성 탭 하나가 나오고 `semantic_v2` 스냅샷을 읽을 수 있었다.
- **실행기 실측(2026-10-30).** `PickyDeviceControlLiveTests.operatesAPageInTheUsersOwnChromeThroughARealDaemon`을 별도 소켓의 `--grant existing-profile` 데몬에 붙여, 사용자 기본 프로필 Chrome 새 창에 띄운 `tools/ax-control-poc/fixture.html`로 돌렸다. 첫 실행은 승인 1회 뒤 `browser_prepare` 한 번으로 붙었고, 클릭·체크·선택·입력이 모두 `changed`/`confirmed`였으며 읽은 값은 `true`, `Pro`, `me@picky.day`였다. 두 번째 실행은 승인과 `browser_prepare` 없이 같은 창을 다시 읽었다(`count=1`). 앞 앱(Slack)은 전후로 그대로였다. 실행 방법: 데몬을 `--grant existing-profile`로 띄우고 `TEST_RUNNER_PICKY_LIVE_CUA_SOCKET`, `TEST_RUNNER_PICKY_LIVE_USER_CHROME_WINDOW=AXPOC`, `TEST_RUNNER_PICKY_LIVE_RESULTS`를 넘긴다.
- **실측에서 나온 두 가지.** (1) Cua 0.38은 바인딩 거절에서 `isError`를 빼고 `status:"refused"`만 보낼 때가 있다. 실행기가 이를 성공으로 읽어 "no page to read"로 멈췄으므로, `PickyCuaDriverClient.decodeReply`가 `status:"refused"`를 오류로 친다. (2) 다른 도구가 `--user-data-dir`로 띄운 Chrome(예: 앱 모드 창)도 같은 번들 ID의 별도 프로세스라 후보에 들어간다. 그 창도 사용자 창이므로 같은 규칙으로 붙지만, AppleScript로 "Google Chrome"에 창을 만들면 그쪽 프로세스에 열릴 수 있다.
- **앱 실측(2026-10-30, 재실행한 dev-signed 앱).** Chrome은 연결할 때 "원격 디버깅을 허용하시겠습니까?"를 별도 창으로 띄우는데, 엔진은 약 4초 뒤 `browser_wrong_target_refused`("browser consent did not settle")로 포기했다. 재시도할 때마다 그 창이 하나씩 더 쌓였다. 사람이 허용한 뒤 다시 부르면 허용 창 없이 붙었고, 이어서 `picky device run`으로 클릭·선택·입력이 실제 창에 반영됐다(`AXPOC count=1 email=me@picky.day plan=Pro`). 그래서 실행기는 연결 직전과 직후의 브라우저 창 목록을 비교해, 새로 생긴 창(그 질문)이 닫힐 때까지 최대 60초를 기다린 뒤 한 번만 다시 붙는다. 제목이 아니라 창 id로 비교하므로 언어와 무관하다. 기다린 시간은 승인 대기처럼 실행 시간에서 빼고, 응답이 없으면 `needs_approval`로 "Chrome에서 허용을 누른 뒤 다시 실행"하라고 알린다. 엔진이 5분 유휴로 내려가 새 연결을 만들면서 허용 창이 다시 뜬 것도 이때 확인했고, 위 수명 규칙으로 고쳤다.
- **창 선택 실측(2026-10-30 22:17, 재실행한 앱).** Slack 관리자 페이지를 보던 중 `picky device snapshot --app com.google.Chrome`이 `no CDP target correlates with native window 139993`으로 실패했다. 139993은 제목 없는 22pt 띠(자동화 배너나 상태 표시창)였다. 창 선택기가 `z_index` 최솟값을 맨 앞으로 봤기 때문이다. Cua는 "맨 앞 창은 최댓값"이라고 정의하고, 이 가정은 10월 24일 첫 구현부터 거꾸로였다. 최댓값으로 고쳐도 맨 앞은 다른 모니터의 Calendar 창(z288)이었고, 사용자가 보던 Slack 창은 z284였다. 그래서 `window`가 없을 때는 (1) 프로세스마다 손쉬운 사용 주 창(`kAXMainWindowAttribute`, 0.5초 제한)의 제목과 맞는 창을 고르되 맨 앞 앱의 프로세스를 우선하고, (2) 없으면 화면에 보이는 제목 있는 창 가운데 `z_index` 최댓값을 고른다. 런타임 규칙도 사용자가 보는 페이지라면 캡처된 브라우저 제목을 `window`로 넘기라고 안내한다. 이 수정은 브라우저뿐 아니라 모든 앱의 기본 창 선택에 적용된다.
- **탭과 주소 실측(2026-10-30 22:50, 재실행한 앱).** Slack 관리자 페이지에서 세 가지가 드러났다. (1) `target=_blank` 링크를 누르면 새 탭이 열렸는데, 다시 읽기가 입력했던 예전 탭을 읽어 `suspected_noop`으로 멈췄다. 로컬 페이지로 같은 결과를 재현했다. 이제 입력 뒤 사용자 창을 읽을 때마다 다시 바인딩해 앞 탭을 읽고, 탭이 바뀌었으면 `changed`로 판정하면서 그 사실을 `detail`에 적는다. (2) 그 뒤 모든 실행이 "cannot attach to tab target …: No target with given id found"로 실패했다. 로컬에서 탭 닫기와 다른 출처 새 탭으로는 재현되지 않았다. 사용자 창 읽기가 실패하면 그 호출자의 `-chrome` 세션을 끝내고 새 세션으로 한 번 다시 바인딩해 읽는다. 오늘 측정상 세션을 새로 열어도 브라우저 연결은 남아 있어서 Chrome이 다시 묻지 않는다. (3) 로그인된 창에서 주소로 이동할 방법이 없어 에이전트가 `open url`(Picky 창, 로그인 없음)을 썼다. `open`에 `url`과 브라우저 `app`(필요하면 `window`)을 함께 주면 사용자 창의 앞 탭을 `browser_navigate`로 그 주소에 보낸다. Cua에는 새 탭을 여는 도구가 없어서, 주소창에 입력하는 것과 같은 동작이다. 입력 단계라 승인 규칙을 따른다. 덧붙여 캡처된 전체 제목(" - Chrome - 프로필" 포함)을 `window`에 넘기면 맞는 창이 없었는데, 이제 suffix가 붙은 제목도 그 창으로 인정한다.


- **프로세스 목록 실측(2026-10-31 00:29, 재실행한 앱).** Slack 사용자 그룹 페이지를 보던 중 `open`(url+app+window)이 "No window matches", `snapshot --app com.google.Chrome`이 "Google Chrome has no open window"로 실패했다. 엔진의 `list_apps`가 Chrome을 pid 3412 하나로만 알려 줬기 때문이다. 3412는 excalidraw 스킬이 `--app`과 별도 `--user-data-dir`로 띄운 Chrome이고, 창이 0개였다. 사용자가 쓰는 Chrome(pid 160)은 목록에 없었지만, 엔진에 `list_windows`로 직접 물으면 그 창이 나왔다. `NSRunningApplication`은 두 프로세스를 모두 알려 준다. 그래서 창 후보는 엔진의 앱 목록과 macOS의 실행 목록을 합친 모든 프로세스에서 모은다(`PickyDeviceControlSystem.runningPIDs`). 이 수정은 모든 앱에 적용된다.

### 8.5.3 Picky 창에 사용자 Chrome 로그인 가져오기 (2026-10-30)

> 2026-10-31: 8.10이 대체했다. 기록으로 남긴다. 브라우저 경로, Picky 창, 쿠키 복사, 자체 DevTools 연결, 웹 전용 op는 코드에서 지웠다.

계기: 사용자가 Slack 관리 작업을 맡겼는데, 에이전트가 연 Picky 창(격리 프로필)에는 로그인이 없었다. 사용자는 기존 브라우저 프로필의 쿠키를 가져와서 열기를 원했다(sweet-cookie 참고).

- **언제.** `open`에 `url`만 줄 때, 주소를 보내기 직전에 그 주소 사이트의 쿠키를 넣는다. 같은 Picky 창에서 이미 받은 호스트는 다시 읽지 않는다. `url`과 브라우저 `app`으로 사용자 창을 이동할 때는 이미 로그인돼 있으므로 하지 않는다. 실패해도 단계는 멈추지 않고 로그인 없이 열며, `detail`에 그 이유를 적는다.
- **범위.** 주소 호스트와 그 상위 도메인(두 레이블까지)에 브라우저가 실제로 보낼 쿠키만 넣는다. `app.slack.com`이면 `app.slack.com`과 `.slack.com`이다. 만료된 쿠키와 분할(partitioned) 쿠키는 뺀다. 분할 쿠키는 다시 넣어도 파티션 키를 보존할 수 없다.
- **출처 프로필.** Chrome 창 제목 끝의 " - Chrome - <label>"과 Local State의 `info_cache`를 비교한다. label은 프로필 이름, 또는 계정 이름이 다르면 "<given name> (<프로필 이름>)"이다. 맞는 프로필이 하나면 그 프로필, 아니면 `profile.last_used`, 그것도 없으면 `Default`다. 창 제목은 사용자 Chrome 프로세스의 손쉬운 사용 주 창에서 읽고, 맨 앞 앱의 프로세스를 우선한다.
- **읽기.** sweet-cookie(MIT)와 Chromium 방식을 따른다. `Network/Cookies`(없으면 `Cookies`)를 WAL 파일과 함께 임시 폴더에 복사해 SQLite로 읽는다. 키체인 "Chrome Safe Storage" 비밀번호로 PBKDF2-SHA1(salt "saltysalt", 1003회, 16바이트) 키를 만들고, `v10` 값을 IV가 공백 16개인 AES-128-CBC로 푼다. DB 버전이 24 이상이면 앞의 32바이트 해시를 버린다. 키체인은 `security` CLI가 아니라 Security 프레임워크로 읽는다. 그래야 macOS 질문에서 "항상 허용"을 눌러도 서명된 Picky.app에만 허용되고, `/usr/bin/security`를 쓰는 아무 스크립트에나 열리지 않는다. 키는 앱이 떠 있는 동안만 메모리에 두고, 질문은 60초까지 기다린다. 그 시간은 승인 대기처럼 실행 시간에서 빼 준다. 쿠키 값은 앱 밖으로 나가지 않고 로그에도 남지 않는다(로그에는 개수와 프로필 폴더 이름만 남긴다).
- **넣기.** Cua에는 쿠키 도구가 없다. 그래서 Picky가 띄운 격리 Chrome의 명령줄에서 `--user-data-dir`(격리 프로필 경로만 인정)을 찾고, `DevToolsActivePort`의 브라우저 엔드포인트에 `Storage.setCookies`를 보낸다. 호스트 전용 쿠키는 `url`로 넣어 호스트 전용으로 남기고(`__Host-` 포함), 도메인 쿠키는 앞에 점이 붙은 `domain`으로 넣는다. 사용자 Chrome 엔드포인트는 대상이 아니다.
- **실측(2026-10-30, Cua 0.38.0 별도 데몬).** 격리 Chrome은 `--remote-debugging-port=0`으로 떠서 프로필 폴더에 `DevToolsActivePort`를 남긴다. 거기로 넣은 도메인 쿠키와 `__Host-` 쿠키가 `Storage.getCookies`에서 그대로 보였고, 그 뒤 Cua의 바인딩·이동·읽기도 정상이었다. 사용자 기본 프로필의 DB는 meta 버전 24, 값 5315개가 모두 `v10`이었다. 앱에서 실제 키체인을 읽고 실제 사이트에 로그인되는지는 아직 확인하지 않았다.
- **한계.** 서버가 세션을 기기나 프로필에 묶는 사이트(예: Google의 기기 바인딩 세션)는 쿠키를 옮겨도 로그인되지 않을 수 있다. 출처 브라우저는 Chrome만 지원한다.

### 8.5.4 에이전트가 쓰기 쉬운 결과 (2026-10-30)

계기: 사용자가 `picky device`가 에이전트에게 실제로 쓸 만한 프로토콜인지 검토를 요청했다. 10월 24일 이후 실제 세션의 호출 60건을 모아 실패 유형을 봤다. 오늘 고친 브라우저 연결 문제를 빼면 세 가지가 남았다.

- **창 이름.** Chrome 창 제목은 앞 탭을 따라 바뀐다. 에이전트가 제목으로 같은 창을 다시 부르다가 `No window matches`로 멈췄다. 이제 스냅샷 첫 줄은 질의와 상관없이 늘 `window <id> "<제목>"`이고, 웹 페이지면 주소가 뒤에 붙는다. `window` 필드는 원래 창 id도 받았으므로, 규칙에 id를 받은 뒤에는 id로 부르라고 적었다.
- **`open` 뒤 확인.** `open`은 항상 "unverifiable, wait_for로 확인"으로 끝났다. 그런데 처음 여는 페이지라 기다릴 요소를 알 수 없어서, 에이전트는 매번 스냅샷을 한 번 더 불렀다. 이제 `url`을 준 `open`은 최대 10초(`pageLoadTimeout`) 동안 페이지를 읽으며 도착을 기다리고, 그 페이지의 스냅샷으로 끝난다. 도착 판정(`PickyDeviceControlGrading.pageArrived`)은 요청 주소와 같거나, 이동 전과 다른 주소이면서 요청 호스트나 그 하위 도메인에 있고 행이 있을 때다. 로그인 페이지처럼 다른 사이트로 가면 도착이 아니다. 그때는 `unverifiable`과 함께 "The tab is at <주소>"를 알려서, 로그인이 필요하다는 것을 에이전트가 알 수 있게 한다.
- **CLI `--max`.** IR에는 있지만 `picky device snapshot`에 없던 옵션이다. 에이전트가 실제로 시도했다.
- **브라우저 사용 구분.** 규칙은 이제 사이트 작업을 `open url`(Picky 창, 그 사이트의 Chrome 쿠키를 받음)로 하게 한다. 사용자 창 연결은 작업 대상이 사용자가 지금 보는 페이지일 때만 쓴다. Picky 창에는 허용 창, 창 고르기, 탭 꼬임이 없고 사용자 탭도 건드리지 않는다.
- **아직 없는 것(근거가 생기면 다룬다).** 스크롤 동작(대상 요소는 실행기가 알아서 보이게 한다), 페이지가 띄우는 JavaScript `alert`/`confirm` 처리(Cua `browser_dialog`), 마우스 올리기와 끌기(Cua `browser_pointer`), 파일 올리기(`browser_set_input_files`)가 없다. 이번 기록에서는 이 기능이 없어서 막힌 호출이 없었다.

### 8.5.5 페이지 대화상자, 파일 올리기, 스크롤, 마우스 올리기 (2026-10-30)

> 2026-10-31: 8.10이 대체했다. 기록으로 남긴다. 브라우저 경로, Picky 창, 쿠키 복사, 자체 DevTools 연결, 웹 전용 op는 코드에서 지웠다.

계기: 8.5.4 검토 뒤 사용자가 곧 필요해질 기능을 미리 만들어 두라고 했다. 웹 작업에서 흔한 네 가지를 넣었다. 끌기(칸반 보드)는 뺐다. 모두 Cua 0.38.0 별도 데몬과 격리 Chrome, `tools/ax-control-poc/ops.html`(confirm 버튼, 보이는/숨은 파일 입력, 마우스를 올려야 나타나는 버튼, 스크롤하면 더 불러오는 목록)로 실측했다.

- **`dialog`(app, window?, action accept|dismiss, text?).** 웹 페이지의 alert, confirm, prompt, 떠나기 확인에 답한다(Cua `browser_dialog`). 실측해 보니 confirm을 여는 클릭은 Cua가 브라우저를 20~40초 붙잡은 뒤 `effect:"refused"`, `error.code: browser_input_trust_unavailable`로 답한다. 클릭은 실제로 들어가 대화상자가 떠 있다. 그 동안에는 다른 세션의 호출도 줄을 서고, `dom_event` 경로도 20초가 걸린다. 대화상자가 떠 있으면 페이지 읽기는 60초 넘게 멈춘다. 그래서 브라우저 입력이 거절로 끝나면 대화상자를 조회하고, 떠 있으면 "클릭은 들어갔고 대화상자가 답을 기다린다"(`changed`, `retrySafe` false)로 보고한다. 페이지를 읽기 전에도 늘 대화상자를 먼저 조회하고(0.1초), 떠 있으면 `correct_request`로 `dialog` 단계를 안내한다. 조회는 대화상자 종류만 주고 메시지는 주지 않는다. 브라우저 호출의 시간 제한은 이 대기를 넘기도록 45초다(`browserInputTimeout`). 답하기는 입력이라 실행 승인을 따른다.
- **`upload`(target, files 1~10개 절대 경로).** `[upload]`가 붙은 행(파일 입력)은 Cua `browser_set_input_files`로 넣는다. `display:none`인 숨은 입력은 스냅샷에 나오지 않고, 그 입력을 여는 버튼에는 `upload`가 없다. Slack, Notion의 첨부가 이 방식이다. Picky 창에서는 Picky가 DevTools 엔드포인트를 갖고 있으므로, `Page.setInterceptFileChooserDialog`를 켠 채 버튼을 누르고, `Page.fileChooserOpened`가 가리키는 입력에 `DOM.setFileInputFiles`로 넣는다. macOS 파일 패널은 뜨지 않고 클릭은 0.13초에 끝났다. 사용자 창에서는 그 엔드포인트가 없어서 `[upload]` 행만 받는다. 파일은 Mac 밖으로 나가므로 "항상 허용"이나 작업 허용과 상관없이 매번 파일 이름을 보여 주며 묻는다(승인 종류 `.upload`). 숨긴 경로(마디가 `.`으로 시작), 키체인, 쿠키, 브라우저 프로필, Picky와 엔진 데이터, 폴더, 링크, 없는 파일은 묻기 전에 거절한다(`PickyDeviceControlSafetyPolicy.uploadRefusal`).
- **`scroll`(target 또는 app·window?, direction, amount? 1~20).** 웹 페이지에서는 `[scroll]`이 붙은 행에 Cua `browser_pointer` scroll(한 단계 200px)을 보낸다. 대상이 없으면 페이지 자체, 아니면 하나뿐인 스크롤 영역에 보낸다. 앱 창에서는 Cua `scroll`을 쓴다(대상이 있으면 그 요소 위의 휠, 없으면 페이지 단위 키). 보기를 옮길 뿐이라 승인 없이 돈다(`needsApproval` false). 아무 것도 새로 보이지 않으면 `unverifiable`과 "the area may be at its end"를 주고 실행은 계속된다. 이름 없는 스크롤 영역도 `[scroll]`로 스냅샷에 나온다.
- **`hover`(target).** 웹 페이지의 버튼과 링크(`pointer` 동작이 있는 행) 위에 Cua `browser_pointer` hover를 보낸다. 다른 앱에서는 사용자 포인터를 움직이게 되므로 거절한다. Cua는 일반 텍스트나 div 행에는 hover를 허용하지 않고 좌표도 주지 않는다. 그래서 메시지 행에 마우스를 올려야 나타나는 버튼은 아직 다룰 수 없다. 승인 없이 돈다.
- **포커스는 원인이 아니었다.** 같은 클릭을 격리 Chrome이 맨 앞일 때, Finder가 맨 앞일 때 각각 0.1초 만에 성공했다. 40초 대기는 대화상자 때문이다.
- **DevTools 연결(`PickyDevToolsConnection`).** 쿠키 넣기(8.5.3)와 파일 선택 가로채기가 같이 쓴다. 앱 안에서 실측하며 세 가지를 고쳤다. (1) 명령은 텍스트 프레임으로 보낸다. 바이너리 프레임을 받으면 Chrome이 연결을 닫는다. 8.5.3의 쿠키 넣기는 이 문제로 앱에서 실패했을 것이다. (2) 받기는 첫 보내기 뒤에 시작한다. 핸드셰이크 전 `receive()`는 "socket is not connected"로 바로 끝난다. (3) 받기는 하나의 읽기 작업이 계속하며 편지함에 쌓는다. `receive()`는 Swift 작업을 취소해도 끝나지 않아서, 시간 제한과 경쟁시키면 대기가 걸린다. 앱 안에서 테스트 쿠키를 넣고 다시 읽는 확인을 라이브 테스트에 넣었다.
- **구조.** 브라우저 세션 관리(Picky 창, 사용자 창 연결, 허용 창 대기, 쿠키, 유휴 정리, 대화상자, 파일 선택)는 `PickyDeviceControlBrowserSessions`로 옮겼다. 실행기는 단계, 승인, 판정, 엔진 연결을 갖고, 필요한 것만 의존성으로 넘긴다. 이름만 바꾼 확장 파일로 파일 크기 규칙을 피하지 않았다.
- **라이브 테스트.** `PickyDeviceControlLiveTests.answersDialogsUploadsAndScrollsInThePickyBrowserThroughARealDaemon`. 데몬 소켓과 `PICKY_LIVE_OPS_URL`(`ops.html`을 로컬 HTTP로 띄운 주소), `PICKY_LIVE_UPLOAD_FILE`을 넘긴다.

### 8.5.6 자리를 비웠을 때 앞에서 끝내기 (2026-12-19)

계기: 사용자 방침은 "사용자가 Mac을 쓰는 중이면 방해하지 않고, 쓰지 않을 때는 적극적으로 제어한다"이다. 그런데 실행기는 사용자가 있든 없든 백그라운드로만 조작하고, 백그라운드로 안 되는 단계는 `needs_takeover`로 사용자에게 넘겼다. 0.77.0은 사용자 창 뒤에 있는 앱의 팝업을 메뉴 없이 고르다 안 되면 거절하므로(8.7), 폰이나 텔레그램으로 시킨 작업이 아무도 없는 Mac 앞에서 멈췄다.

- **사용 중인지 판단 (`PickyDeviceControlPresencePolicy`).** 백그라운드로 안 되는 단계를 만났을 때 한 번 정한다. 차례대로 본다.
  1. 화면이 가려져 있으면(잠김, 디스플레이 잠자기, 화면 보호기 실행 중, 로그인 창이 맨 앞, 콘솔이 아닌 세션) 앞에서 하지 않는다. 잠금 화면이나 깨어나는 화면의 암호 칸에 키가 들어갈 수 있기 때문이다. 잠금을 풀려고 하지 않는다. 디스플레이가 잠든 것만으로도 가려진 것으로 본다. 깨우면 잠금 화면이 뜰 수 있어서다.
  2. 이 실행 중에 사용자의 하드웨어 클릭·키·스크롤·제스처가 있었으면 쓰는 중이다(개입 감지의 `hardwareInputCount`).
  3. 마지막 하드웨어 입력(키보드, 마우스, 트랙패드, 포인터 움직임 포함) 뒤 사용자가 고른 시간(`PickyDeviceControlAwayDelay`, 기본 5분)이 지나지 않았으면 쓰는 중이다. 폰 푸시의 "사용 중" 기준(`MAC_IN_USE_IDLE_SECONDS`, 2분)보다 길게 잡았다. 푸시를 잘못 거르면 알림 하나를 잃지만, 앞에서 잘못 조작하면 사용자 창이 움직이기 때문이다. 5분이면 읽기, 생각하기, 영상 없는 음성 통화처럼 입력 없이 앞에 있는 경우를 대부분 덮고, 전원에 연결된 Mac의 기본 디스플레이 잠자기(10분)보다 짧아 그 사이에 앞에서 끝낼 수 있다. 배터리의 기본값(2분)에서는 디스플레이가 먼저 잠들어 앞에서 하지 않는다. 2026-12-20부터 Hub 설정 > 고급 및 진단 > 앱 조작 카드("자리 비움으로 볼 시간")에서 2·5·10·15분 중에 고른다. 2분은 폰 푸시의 "사용 중" 기준과 같은 가장 짧은 값이다. 더 짧으면 자리에서 읽거나 생각하는 사람까지 자리 비움으로 본다. 10분과 15분은 디스플레이 잠자기를 길게 둔 Mac이나, 아래 화면을 켜 두는 도구를 무시하기로 한 Mac을 위한 값이다. 디스플레이 잠자기와 같거나 긴 값을 고르면 화면이 먼저 꺼져(1번) 모든 단계를 넘긴다. 설정 파일에 없거나 모르는 값이면 5분이다.
  4. 다른 프로세스가 디스플레이 잠자기를 막고 있으면(`PreventUserIdleDisplaySleep`, `NoDisplaySleepAssertion` 전원 assertion) 쓰는 중이다. 영상 재생, 화상 회의, 발표처럼 입력 없이 화면을 보는 앱이 이 assertion을 잡는다. Picky 자신과 그 자식 프로세스, 그리고 `cua-driver`라는 이름의 프로세스는 뺀다. 엔진은 첫 호출부터 "Cua Driver: an agent is working on this Mac"라는 `PreventUserIdleDisplaySleep`을 잡는다(0.77.0, VM 실측). 빼지 않으면 Picky가 조작하는 동안 사용자는 늘 자리에 있는 것으로 보인다. 일하는 에이전트는 사용자가 아니다. `UserIsActive`는 보지 않는다. 이 Mac에서 `bluetoothd`(17시간), `powerd`(lid open, 71시간), 다른 프로세스의 합성 이벤트가 오래 잡고 있어 사용자와 상관이 없었다. `caffeinate -i`처럼 시스템 잠자기만 막는 assertion도 보지 않는다. `caffeinate -d`나 Amphetamine처럼 디스플레이를 켜 두는 도구를 쓰면 기본값에서는 자리를 비워도 쓰는 중으로 보여 사용자에게 넘긴다(안전한 쪽). 넘길 때 `detail`에 Hub 설정 > 고급 및 진단 > 앱 조작의 "Ignore keep-awake tools"를 켜면 앞에서 끝낼 수 있다고 적어, 에이전트가 사용자에게 전한다.
  
  **화면을 켜 두는 도구 무시 (2026-12-20).** 앱 조작 카드의 "화면을 켜 두는 도구 무시"를 켜면 이런 도구의 assertion을 셈에서 뺀다. 기본값은 꺼짐이다(전과 같은 동작). 목록은 `PickyDeviceControlKeepAwakeTools` 한 곳에 둔다. 앱은 번들 ID(Amphetamine `com.if.Amphetamine`, KeepingYouAwake `info.marcel-dierkes.KeepingYouAwake`, Lungo `com.sindresorhus.Lungo`, Caffeine `com.lightheadsw.caffeine`·`com.intelliscapesolutions.caffeine`, Theine `de.martinlexow.Theine`)로, 번들이 없는 `caffeinate`는 assertion의 프로세스 이름으로 알아본다. 번들 ID는 assertion을 잡은 pid의 `NSRunningApplication`에서 읽는다. assertion 이름은 쓰지 않는다. `caffeinate`의 이름은 "caffeinate command-line tool"로 고정이지만 앱이 정하는 이름은 버전마다 바뀔 수 있어서다. KeepingYouAwake는 직접 assertion을 잡지 않고 `caffeinate`를 띄우므로 프로세스 이름으로 잡힌다. 번들 ID가 있는 프로세스는 이름이 `caffeinate`여도 목록의 번들 ID로만 본다. 영상을 트는 브라우저("Video Wake Lock"), 화상 회의 앱, Keynote 같은 발표 앱은 목록에 넣지 않아, 켜 둬도 계속 쓰는 중으로 본다. 도구를 무시하면 화면이 꺼지지 않으므로 고른 시간이 지나면 앞에서 끝낸다. 이 Mac에서 `caffeinate -d -t 4`는 `pid N(caffeinate) PreventUserIdleDisplaySleep named: "caffeinate command-line tool"`로 보였다(2026-12-20).
  
  모두 권한 질문 없이 읽힌다(`CGEventSource`의 `.hidSystemState` 입력 없는 시간, `CGSessionCopyCurrentDictionary`, `IOPMCopyAssertionsByProcess`). 읽는 곳은 `PickyMacPresenceSource`(`Picky/Presence/PickyMacPresence.swift`) 한 곳이고, 폰 알림의 "사용 중" 판단도 같은 것을 읽는다(아래 "폰 알림과 같은 신호").
- **Picky 자신의 입력 빼기 (`PickyMacUserActivity`).** HID 입력 없는 시간은 다른 프로세스가 보낸 합성 이벤트에도 다시 0이 된다. 엔진의 포그라운드 전달이 그렇고, 뒤에서 보낸 입력도 그렇다. 실제 앱에서 엔진이 뒤에서 네이티브 입력칸에 값을 넣는 `set`(0.77.0의 타이핑)과 `tab` 키가 HID 입력 없는 시간을 0으로 되돌렸고(아래 "실제 Picky 앱 확인"), 따로 잰 VM 측정에서도 배경 `press_key`, `type_text`, `scroll`이 되돌렸다(아래 "폰 알림과 같은 신호"). 그래서 실행기는 엔진에 입력을 보내는 호출(`click`, `double_click`, `right_click`, `press_key`, `hotkey`, `type_text`, `set_value`, `scroll`, `drag`, `invoke_menu`, `PickyDeviceControlFrontKeeper.postsInput`)마다 그 구간을 기억하고, 마지막 이벤트가 그 구간(앞뒤 0.5초) 안이면 그 읽기는 버리고 사용자의 것으로 확인된 마지막 이벤트를 쓴다. 처음(2026-12-19)에는 앞에서 조작하는 동안만 남겼는데, 그러면 이름을 채운 뒤 팝업을 고르는 실행이 Picky 자신의 타이핑을 사용자 입력으로 보고 넘겼고, 다음 실행도 같았다. 보내는 동안 개입 감지가 사용자의 클릭이나 키를 셌으면 그 구간은 남기지 않는다. 긴 값은 몇 초씩 타이핑하므로(1,000자에 21초), 그 사이 사용자가 친 키가 다음 실행에서 Picky의 입력으로 보이면 안 되기 때문이다(PR #156 리뷰). 그 대가로 Picky의 입력 구간에 마지막으로 포인터만 움직인 사용자는 그 읽기에서 보이지 않는다. 클릭·키·스크롤은 개입 감지가 따로 세고(위 2번), 앞에서 조작하는 동안의 포인터 움직임은 다음 읽기에서 잡힌다. 읽기 호출과 `bring_to_front`(측정에서 되돌리지 않음), 브라우저 도구는 남기지 않는다. 엔진 밖에서 Picky가 보내는 입력인 Chrome 원격 디버깅 허용 창의 Space 키(8.10, `PickyChromeConsentDialogAX.press`)도 프로세스로 보낸 키라 HID 쪽을 되돌리므로 같은 기록에 남긴다. 한 번 Picky의 것으로 본 이벤트 시각도 기억한다. HID 시스템은 새 이벤트가 올 때까지 같은 시각을 알려 주므로, 구간 목록(최근 16개)에서 밀려난 뒤에도 사용자 입력으로 바뀌지 않는다. 입력을 보내기 직전마다 한 번 읽어 둔다. 실행이 여러 번이어도 이어진다. 2026-12-20부터 이 기록은 앱에 하나(`PickyMacUserActivity.shared`)이고 폰 알림의 `mac.presence` 답도 같은 기록으로 읽는다. 구간은 엔진이 답할 때 닫는다. 실행이 취소돼 실행기가 기다림을 버려도 엔진은 남은 입력(긴 `type_text`)을 계속 보낼 수 있어서, 버린 호출의 구간도 엔진이 답할 때 닫는다. 그래서 나가 있는 호출이 둘 이상일 수 있고, 호출마다 따로 기록한다. 엔진 호출이 나가 있는 동안(구간 끝을 아직 모를 때) 다른 곳에서 읽어도 그 호출이 시작된 뒤의 이벤트는 Picky의 것으로 본다. 두 곳이 같은 기록을 쓰면 메인 액터에서 엔진 응답을 기다리는 사이 `mac.presence` 요청이 끼어들 수 있어서다. 이 표시가 없으면 그 읽기가 Picky의 키를 사용자 입력으로 기록하고, 실행기는 그것을 보고 사용자가 돌아왔다며 멈춘다.
- **폰 알림과 같은 신호 (2026-12-20).** 폰 알림(푸시)은 사용자가 Mac을 쓰는 중이면 보내지 않는다(`docs/remote-pwa-implementation.md` 2.8). 그 판단의 재료(`mac.presence`의 `idleSeconds`, `locked`)를 기기 제어와 같은 곳(`PickyMacPresenceSource`, `PickyMacUserActivity.shared`)에서 읽는다. 그 전에는 `CGEventSource`의 `.combinedSessionState` 입력 없는 시간과, 잠김·디스플레이 잠자기·콘솔 밖 세션만 봤다.
  - **입력 없는 시간.** HID 입력 없는 시간에서 Picky의 입력 구간을 뺀 값이다. 측정(아래)에서 엔진의 배경 입력은 `.combinedSessionState`를 건드리지 않고 HID 쪽을 되돌렸으므로, HID로만 바꾸면 기기 제어가 뒤에서 일하는 동안 빈 Mac에서도 폰 알림이 "사용 중"으로 걸러진다. Picky의 입력 구간을 빼면 어느 쪽에서도 걸러지지 않는다. 두 값 가운데 HID를 고른 것은 기기 제어가 이미 그것으로 판단하고, 한 기록으로 두 곳이 같은 답을 내게 하기 위해서다. 다른 프로세스가 보낸 이벤트는 출처 상태와 보내는 곳에 따라 HID 쪽이나 합친 쪽, 또는 둘 다에 들어가므로, 두 쪽 모두 다른 프로세스의 입력이 섞일 수 있다(아래 측정의 "직접 보낸 이벤트"). 이 Mac(호스트)에서 15분 동안 0.5초마다 읽은 1,778번은 두 값이 0.3초 넘게 다른 적이 없었다(사용자가 4시간 넘게 입력하지 않은 동안, 읽기만 함).
  - **화면.** 기기 제어의 "화면이 가려짐"(잠김, 디스플레이 잠자기, 화면 보호기 실행 중, 로그인 창이 맨 앞, 콘솔 밖 세션)을 그대로 `locked`로 보낸다. 화면 보호기와 로그인 창이 새로 들어갔다. 아무도 Mac의 독을 보지 않는 상태라 폰으로 알리는 것이 맞다. 화면 보호기는 보통 입력 없는 시간이 화면 보호기 시작 시간을 넘긴 뒤에 뜨므로, 2분 기준과 겹치지 않는 경우는 그 시간을 2분보다 짧게 둔 Mac이나 단축키로 띄운 경우다.
  - **디스플레이를 켜 둔 앱은 셈에서 뺀다.** 기기 제어는 다른 앱이 디스플레이를 켜 두면 사용 중으로 본다. 폰 알림은 입력 없는 시간과 화면만으로 정한다. 틀어 둔 영상이나 화면을 켜 두는 도구는 자리를 뜬 뒤에도 몇 시간씩 디스플레이를 잡고, 잘못 거른 알림은 나중에 보내지 않아 사라진다. 기기 제어는 잘못 판단하면 사용자 창이 움직이므로 안전한 쪽(사용 중)을 고르고, 폰 알림은 알림을 보내는 쪽을 고른다.
  - **기준 시간.** 폰 알림은 2분(`MAC_IN_USE_IDLE_SECONDS`, gateway)을 그대로 쓴다. 기기 제어 설정("자리 비움으로 볼 시간")은 기기 제어에만 쓰인다. 이유는 위 3번(잘못 거르면 알림 하나를 잃고, 잘못 판단하면 사용자 창이 움직인다)과 같다.
  - **프로토콜.** `mac.presence`의 모양(`HubMacPresenceSchema`)은 그대로이고 값의 뜻만 넓어졌다(`agentd/src/remote/hub-protocol.ts` 주석). gateway의 판단(`isMacInUse`)도 그대로다.
  - **측정 (VM, 2026-12-20).** `scripts/vm-ui-gate` 골든 VM(macOS 27.0) 복제본, 엔진 0.77.0. SSH 셸(`sshd-keygen-wrapper`)에 손쉬운 사용을 허용하고(엔진의 `permissions vnc`로 VNC 화면을 눌렀다), System Settings를 맨 앞에 둔 채 뒤의 TextEdit에 보냈다. 입력 직전과 직후에 HID와 합친 쪽의 입력 없는 시간을 읽었다.
    - 엔진 배경 전달: 첫 실행에서 `press_key`, `type_text`, `scroll` 모두 HID 쪽이 0.6초 안팎으로 되돌아갔고 합친 쪽은 그대로였다. 두 번째 실행에서는 엔진을 띄운 뒤 첫 `press_key`가 HID 쪽을 되돌렸고, 4초 뒤의 같은 `press_key`는 되돌리지 않았다(되돌리는 조건은 확인하지 못했다). 맨 앞 앱은 바뀌지 않았다. 거절된 `click`(`screenshot_context_missing`)과 `bring_to_front`는 되돌리지 않았다.
    - 엔진 `delivery_mode: "foreground"`의 `press_key`: 두 값 모두 되돌아갔다.
    - 직접 보낸 이벤트: `.cgSessionEventTap`(합친 쪽 출처)과 `.cghidEventTap`의 포인터 이동은 두 값을 모두 되돌렸다. `.cgAnnotatedSessionEventTap` 키와 `CGEventPostToPid` 키(출처 없음)는 HID 쪽만 되돌렸다. 손쉬운 사용이 없을 때는 아무것도 전달되지 않았다(`CGPreflightPostEventAccess` false).
- **앞에서 끝내기.** 대상: 엔진이 뒤에서는 할 수 없다고 거절한 단계(`background_unavailable`, `would_raise_window`, `needs_foreground`, `foreground_required`, `target_focus_unconfirmed`, `focus_unconfirmed`, `self_activation`, `background_occluded`, `would_require_activation`, `same_pid_keyboard_ambiguity`). 0.77.0의 팝업 type-select 거절(`background_unavailable`, `popup_menu_would_raise_window`)이 여기 든다. 단계는 `click`, `set`, `type`, `key`, `menu`, `scroll`, `pointer`다.
  1. 위 판단이 "자리 비움"이면 대상 창을 엔진 `bring_to_front`(pid, window_id)로 앞으로 가져온다. 뒤에 있는 프로세스가 `NSRunningApplication.activate`로 부탁하면 macOS 14부터 무시될 수 있는데(앞 앱 되돌리기 라이브 테스트가 어느 버전에서나 실패한 것과 같은 모양), VM에서 SSH 셸이 띄운 엔진의 `bring_to_front`는 픽스처 창을 앞으로 가져왔고(`bring_to_front_exact_window_verified`) Holder로 되돌리기도 됐다. macOS가 대상을 맨 앞 앱으로 알려 주지 않으면 앞으로 오지 않은 것으로 보고 넘긴다.
  2. 보내기 직전마다 사용자가 그사이 돌아오지 않았는지(아래), 화면이 가려지지 않았는지, 대상이 아직 맨 앞인지 다시 본 뒤 같은 요청을 그대로 다시 보낸다. 앞에 있는 앱이면 엔진은 팝업 메뉴를 열어 고르고, 창을 가리는 다른 창도 없다.
  3. 키 단계(`type`의 타이핑, shift 밖의 보조 키가 없는 `key`)가 그래도 같은 종류로 거절되면 `delivery_mode: "foreground"`로 한 번 더 보낸다. 엔진이 창을 앞에 두고 실제 HID 키를 보낸다. cmd, ctrl, option이 붙은 조합은 실제 키로 보내지 않는다. Spotlight, 앱 전환기, 강제 종료 같은 시스템 단축키로 가서 차단된 앱에 닿을 수 있기 때문이다. 엔진 답의 `effect`가 `indeterminate`면 코드와 상관없이 전달된 입력이라 다시 보내지 않는다. 클릭, 스크롤, 위치 클릭에는 `foreground`를 쓰지 않는다. 엔진의 포그라운드 클릭과 휠은 실제 포인터 이벤트로 갈 수 있어 사용자 포인터를 움직일 수 있다고 보고 피했다(확인하지 않았다). 이 단계들은 앞으로 가져온 뒤의 백그라운드 전달만 쓴다.
  4. 결과는 평소처럼 창을 다시 읽어 판정하고, `detail`에 "사용자가 자리에 없어 앱을 앞에 두고 했다"고 적는다. 그래도 거절되면 그 거절을 그대로 돌려준다.
- **이어지는 단계와 되돌리기.** 한 번 앞으로 가져온 실행은 끝날 때까지 대상을 앞에 둔다(단계마다 되돌리면 방금 연 메뉴가 닫힌다). 실행이 끝나면(멈춘 경우도) 앞으로 가져온 앱이 아직 맨 앞이고 그사이 사용자의 클릭·키·스크롤·제스처가 없었으면 원래 앞 앱을 단계별 되돌리기와 같은 방법(8.5 "되돌리는 방법")으로 되돌린다. 포인터만 움직였으면 되돌린다(돌아온 사용자가 자기 창을 다시 본다). 실행이 취소돼도 되돌린다. 취소나 시간 초과로 버린 `bring_to_front`가 있었으면 그 호출이 뒤늦게 대상을 앞으로 가져올 수 있어, 1초까지 기다려 본 뒤 되돌릴지 정한다. 앞에서 조작하는 동안 다른 대상 앱이 스스로 앞으로 와도 같이 되돌린다.
- **사용자가 돌아오면.** 앞에서 조작하는 동안에는 단계마다, 그리고 앞으로 가져온 뒤와 다시 보내기 전에 본다. 개입 감지가 센 하드웨어 입력이 늘었거나, 앞으로 가져온 뒤 Picky의 입력 구간 밖에서 HID 이벤트가 있었으면(포인터 움직임 포함) 그 자리에서 멈추고 `user_took_over`로 끝낸다. 사용자와 입력을 다투지 않는다. 엔진 호출 하나(보통 1초 안쪽)는 도중에 거둘 수 없어서, 그 호출이 끝난 다음 입력부터 멈춘다.
- **사용 중이거나 화면이 가려졌을 때.** 지금 동작 그대로 백그라운드로만 조작하고 `needs_takeover`로 넘긴다. `detail`에 이유를 붙인다(사용 중, 디스플레이를 켜 둔 앱 이름, 화면 잠김). 켜 둔 것이 모두 화면을 켜 두는 도구면 그 설정을 켜는 방법도 붙인다.
- **바꾸지 않은 것.** 안전 때문에 넘기거나 거절하는 경우는 자리를 비웠어도 그대로다. 고정 차단 목록과 사용자 차단 목록(`blocked_target`), `confirm` 단계, `LAUNCH_HELPER_FAILED`, `save_indeterminate`, Open 패널의 같은 이름 항목, 다른 창이 키보드를 잡은 경우(`window_not_key`: 그 창에 먼저 답한다), 최소화하거나 숨긴 창과 다른 Space의 창(`minimized_or_hidden_window`, `off_space_or_ax_unresolved`: 사용자가 정리해 둔 창을 끌어내지 않는다. Open 패널은 `choose_file`). 에이전트가 전달 방식을 고르는 필드는 없다.
- **원격 규칙.** AGENTS.md의 "원격 동작은 데스크톱 음성, 커서, 권한 창을 띄우지 않는다"와 부딪히지 않는다. 앞으로 가져오기는 앱 활성화일 뿐이고, 사용자 포인터를 움직이는 포그라운드 클릭·휠은 쓰지 않으며, 새 권한(손쉬운 사용 밖)을 묻지 않는다. Picky의 대화 선택도 바꾸지 않는다. 마스코트 연출은 원래대로(8.9) 원격 실행에도 보인다.
- **에이전트 안내.** 메인 상시 규칙(`picky-runtime-contract.ts`)과 `pi-skills/picky-device`: 자리를 비웠을 때의 동작, `needs_takeover`는 사용자가 Mac 앞에 있거나 화면이 잠겼다는 뜻이니 억지로 다시 하지 말고 잠금 해제를 부탁하지 말 것. 자리 비움 기준은 설정의 시간(기본 5분)이고, 화면을 켜 두는 도구는 사용자가 무시하기로 하지 않았으면 쓰는 중으로 본다. `detail`이 설정을 말하면 사용자에게 전한다.
- **확인 (2026-12-19).** 단위 테스트 `PickyDeviceControlAwayTests`(판단 재료를 주입: 사용 중, 자리 비움, 디스플레이 assertion, 실행 중 입력, 화면 잠김, 도중 잠김, 포인터와 클릭으로 돌아옴, Picky 자신의 입력, 키만 `foreground`, `window_not_key`. 2026-12-20에 고른 시간, 화면을 켜 두는 도구의 기본값과 무시, 무시해도 화상 회의는 쓰는 중인 것을 더했다). `scripts/vm-ui-gate` 골든 VM(macOS 27.0)의 복제본에서 엔진 0.77.0으로 잰 것:
  - 엔진의 배경 `press_key`는 HID 입력 없는 시간을 되돌리지 않았고 전역 이벤트 모니터에도 보이지 않았다. `bring_to_front`도 되돌리지 않았다. `delivery_mode: "foreground"`의 `press_key`는 HID 입력 없는 시간을 0으로 되돌렸고, 모니터에는 엔진 pid가 찍힌 합성 이벤트로 보였다(하드웨어 입력으로 세지 않는다). 그래서 위의 "Picky 자신의 입력 빼기"가 필요하다.
  - 엔진은 첫 호출 뒤 `PreventUserIdleDisplaySleep`(위)을 잡았다. 제외한 뒤의 읽기는 디스플레이를 켜 둔 다른 앱이 없었다.
  - `PickyDeviceControlLiveTests.finishesThePopupInFrontWhileTheUserIsAwayThroughARealDaemon`(자리 비움을 주입, Holder가 맨 앞): 픽스처의 팝업 누르기가 뒤에서는 거절됐고, 앞으로 가져와 다시 보내 메뉴가 열렸으며(1.6초), escape와 팝업 고르기(`Free`)까지 끝난 뒤 맨 앞 앱은 Holder로 돌아왔다. 같은 실행에서 같은 단계를 사용 중으로 주입한 배경 테스트는 팝업 고르기가 type-select로 `confirmed`였다(이번 두 번 모두). 팝업 고르기의 거절은 매번 나지 않아, 매번 거절되는 팝업 누르기로 자리 비움 경로를 확인했다.
  - 확인하지 않은 것: 실제 앱과 Picky 앱 자체(서명 빌드, 실제 개입 감시자), 화면이 잠긴 실제 Mac, 디스플레이를 켜 두는 실제 영상·회의 앱의 assertion, 사용자 포인터 움직임으로 실제로 멈추는 것(단위 테스트만), `foreground` 키로 끝나는 단계. 앞의 다섯 가지는 2026-12-20에 실제 앱으로 확인했다(다음 항목).
- **실제 Picky 앱 확인 (2026-12-20).** `scripts/package-signed-app.sh`로 만든 Release 패키지(`250a64c8`, 엔진 0.77.0 번들)를 골든 VM(macOS 27.0) 복제본의 `/Applications`에 올리고, 앱이 띄운 Host·데몬·엔진 자식 프로세스 그대로 SSH 셸의 `picky device run`(번들의 `agentd/dist/cli.js`)으로 돌렸다. 사용자 앞 앱은 Holder, 자리 비움 기준은 설정 파일로 2분, 사용자 입력은 `tart run --vnc-experimental`의 VNC로 넣었다. 판단 재료는 주입하지 않았다. 앱 안의 판단과 같은 값을 읽는 작은 도구로 실행 앞뒤의 HID 입력 없는 시간, 잠김, 맨 앞 앱, 디스플레이 assertion과 그 부모 pid를 남겼다. VM은 두 번(17분, 9분) 잡았다.
  - **자리 비움, 앞에서 끝내기.** 입력 없이 2분이 지난 뒤 픽스처의 팝업 누르기(`click`)가 뒤에서 거절됐고, 앞으로 가져와 끝낸 뒤 escape까지 하고 맨 앞 앱이 Holder로 돌아왔다(4.1초). 실제 앱의 팝업도 같았다. TextEdit 서식 막대의 `style` 팝업 누르기가 앞에서 끝나고 TextEdit에서 Holder로 돌아왔다. 다만 이어서 보낸 `set` `style=Bold`는 `changed`로 판정됐는데, 바로 뒤 읽기는 `Regular`였다(선택한 글자 없이 고른 것이 원인인지 보지 않았다).
  - **찾은 버그 1: Picky 자신의 타이핑.** 체크박스를 끄고 이름 칸을 채운 뒤 팝업을 누르는 실행(라이브 테스트와 같은 단계)은 2분 넘게 입력이 없었는데도 팝업 단계에서 "The user is using this Mac"로 넘겼다. 단계별로 재 보니 뒤에서 보낸 체크박스 클릭과 `type`(type_text)은 HID 입력 없는 시간을 그대로 두고, 네이티브 입력칸의 `set`(0.77.0이 한 글자씩 타이핑한다)과 `key` `tab`은 0으로 되돌렸다(14.7초 → 0.3초, 7.8초 → 1.0초). 실행기는 앞에서 조작하는 동안의 입력만 자기 것으로 기억해서, 같은 실행의 다음 단계와 기준 시간 안의 다음 실행이 그 타이핑을 사용자 입력으로 봤다. 뒤에서 보낸 입력도 기억하게 고쳤다(위 "Picky 자신의 입력 빼기"). 고친 빌드에서는 같은 실행이 끝까지 앞에서 끝났고(5.3초, 맨 앞은 Holder), 바로 이어 보낸 18단계 실행(팝업 누르기와 `type` 16번)도 앞 실행의 타이핑을 사용자로 보지 않고 앞에서 끝냈다.
  - **도중에 돌아옴.** 픽스처가 앞으로 나온 직후 VNC로 포인터를 움직이자 그 단계가 `partial`, `user_took_over`("The user came back to this Mac...")로 멈췄고, 포인터만 움직였으니 Holder가 돌아왔다. 고치기 전과 뒤의 빌드에서 같았다.
  - **화면 잠김.** Apple 메뉴의 화면 잠금으로 잠그면(`CGSSessionScreenIsLocked`, 맨 앞 `loginwindow`) 엔진은 창 읽기에 스냅샷 없이 `degraded_reason: "screen_locked: window_id 109 has no accessibility tree because the screen is locked..."`로 답했다. 실행기는 이 답을 읽지 못해 "The engine returned a window state this build cannot read"로 멈췄다(찾은 버그 2). 앞에서 아무것도 하지 않은 것은 맞지만 이유가 엉뚱했다. 원래 `screen_locked`와 똑같은 문자열만 잠김으로 봐서, 이 경로는 한 번도 쓰이지 않았다. 이제 읽기 답의 `degraded_reason`이 `screen_locked`로 시작하거나 Picky의 판단이 화면이 가려졌다고 하면 `observe_before_retry`와 "The screen is locked or asleep, so no window can be read or operated until the user unlocks the Mac. Picky does not unlock it."로 멈춘다. 고친 빌드(앞쪽 판단으로 잡던 때)에서 잠김과 화면 보호기 모두 이 문구로 0.3초 만에 멈췄고 맨 앞은 `loginwindow` 그대로였다. 엔진의 문구로 잡는 마지막 수정은 그 답을 옮긴 단위 테스트로만 확인했다. SSH 셸에서 `SACLockScreenImmediate`를 부르는 방법은 콘솔 세션을 잠그지 못했다.
  - **디스플레이 assertion.** QuickTime Player가 영상을 틀면 `QuickTime Player`(`com.apple.QuickTimePlayerX`)가 `PreventUserIdleDisplaySleep`을 잡았고, 자리를 비워도 "QuickTime Player keeps the display awake (a video, a call, or a presentation)"로 넘겼다. "화면을 켜 두는 도구 무시"를 켜도 같았다. `caffeinate -d`는 기본값에서 넘기며 그 설정을 켜라고 적었고, 켜자 앞에서 끝내고 Holder로 돌아왔다. Safari에서 소리 없이 자동 재생한 영상은 assertion을 잡지 않았다.
  - **엔진 자식 프로세스.** 앱이 띄운 `Contents/Helpers/cua-driver`(부모 pid가 Picky)가 첫 호출부터 "Cua Driver: an agent is working on this Mac" assertion을 잡았고, 위의 모든 자리 비움 실행에서 셈에 들지 않았다.
  - **Picky 자신의 창.** Picky의 떠 있는 독이 화면 오른쪽에 떠 있는 채로 픽스처와 TextEdit의 팝업 누르기가 앞에서 `confirmed`로 끝났다. 독이 팝업 쪽에 겹치지 않은 배치라, 독이 팝업을 가릴 때 엔진이 어떻게 보는지는 보지 못했다.
  - **VM에서 다시 할 때.** ad-hoc 패키지는 게스트에서 바로 뜨지 않는다(`Library not loaded: @rpath/Sparkle.framework`, "different Team IDs"). 게스트에서 `codesign --force --deep --sign - /Applications/Picky.app`로 다시 서명하면 뜬다(hardened runtime이 빠진다). 다시 서명할 때마다 손쉬운 사용·화면 기록 허용이 풀리니 `tccutil reset Accessibility com.jonghakseo.picky`(ScreenCapture도) 뒤에 시스템 설정의 "기기 제어 및 데이터 접근"과 화면 기록에서 Picky를 켠다. 화면 기록을 켠 뒤 Picky를 다시 띄우면 "시스템 개인 창 선택기를 우회" 질문이 한 번 더 나온다. 설정 파일(`~/Library/Application Support/Picky/Settings/settings.json`)은 실행마다 다시 읽으므로, 기준 시간과 도구 무시는 앱을 끄지 않고 파일로 바꿀 수 있다. 호스트에서 `swiftc`로 만든 픽스처는 `-target arm64-apple-macos14.0`을 줘야 게스트에서 열린다.



### 8.6 CLI (2단계)

```
picky device run (--file <path> | --stdin) [--json]   # 본문은 steps만 담은 IR JSON: { "steps": [...], "limits"?: {...} }
picky device snapshot --app <bundle-id> [--window <title>] [--query <text>] [--max <rows>] [--frames] [--json]
picky device screenshot --app <bundle-id> [--window <title>] [--json]   # 창 그림을 저장하고 image=<경로>를 출력
picky device status [--json]                           # 앱 연결 여부(엔진 상태는 실행 결과의 next로 알린다)
```

종료 코드: 0 `completed`, 1 `stopped`, 2 `refused`, 64 입력 오류. `status`는 앱이 연결돼 있으면 0, 아니면 2다.
엔진이 없거나 시작하지 못하면 `run`의 단계 결과가 `next: "engine_unavailable"`로 알린다. 사람용 출력은 단계마다 한 줄과 마지막 스냅샷이다.
`--from-main`과 함께 쓰지 않는다(메인은 3단계의 도구를 쓴다). Task 워커는 기존 거부 문구를 받는다(`task-worker-cli-policy.ts`, 2.2절).

### 8.7 패키징 (1단계)

- `scripts/fetch-cua-driver.sh`: 버전 0.84.0 고정, darwin-arm64 tarball, SHA-256 `63e4b5fd9f00babfaa714376d53a404e171589be361c780f8efcd975e6d3cb2d`을 확인하고 `build/cache/cua-driver/0.84.0/`에 `cua-driver`와 `LICENSE`만 풀어 둔다. `CuaDriver.app`, 노드 애드온, dylib은 버린다.
- `scripts/package-signed-app.sh`: 이 바이너리를 `Contents/Helpers/cua-driver`로 복사하고 앱 봉인 전에 Picky 서명 ID와 hardened runtime으로 따로 서명한다. 받지 못하면 경고하고 넘어간다(기기 제어만 비활성).
- `THIRD_PARTY_NOTICES.md`와 `licenses/cua-driver-LICENSE.txt`에 MIT 고지를 더한다. 릴리스 tarball의 `THIRD_PARTY_NOTICES.md`는 `licenses/cua-driver-THIRD_PARTY_NOTICES.md`로 그대로 옮긴다(0.77.0부터 Inter 글꼴 OFL 1.1과 정적으로 링크한 MPL-2.0 `uniffi` crate 고지가 들어 있다. 0.84.0의 고지 파일과 `LICENSE`는 0.77.0과 한 글자도 다르지 않다).
- 개발 빌드는 `PICKY_CUA_DRIVER_PATH`로 지정한다. Xcode 프로젝트 설정과 기본 서명 설정은 바꾸지 않는다.

**0.77.0에서 0.84.0으로 (2026-12-22).** 0.84.0에 Picky가 제보한 배경 팝업 거절(trycua/cua#9823)의 수정(trycua/cua#9824)이 들어 있어 올렸다. 비교는 모두 VM에서 했다.

- **방법.** 0.73.0에서 0.77.0으로 올릴 때와 같다(아래). 골든 VM(macOS 27.0) 복제본을 `CI=1 tart run --vnc-experimental`로 띄우면(`CI`가 있으면 tart가 호스트의 화면 공유 앱을 열지 않고 주소만 찍는다) 호스트 화면을 건드리지 않고 엔진의 `cua-driver permissions vnc shot|click|type-env`로 게스트 화면을 보고 눌러, `/usr/libexec/sshd-keygen-wrapper`에 손쉬운 사용과 화면 기록을 줬다. 이 VNC 화면은 한두 동작 늦게 갱신되므로 동작 뒤에 두 번 찍어 본다. 손쉬운 사용은 SSH 셸에서 `AXIsProcessTrustedWithOptions`(prompt)로 뜬 창에서, 화면 기록은 설정의 +와 열기 패널에 경로를 쳐서 넣었다. 비교한 것은 (1) 이슈의 `repro.py`(0.77.0 3번, 0.84.0 6번), (2) `engine-check.py`의 모든 시나리오를 0.77.0과 0.84.0, 각각 `--post-action-wait none`을 주고 안 주고 네 벌, 그리고 `fixture` 시나리오를 0.84.0으로 여섯 번 더(둘씩 `none`), 0.77.0 `none`으로 두 번 더, (3) 호스트에서 `build-for-testing`한 산출물을 게스트에서 `test-without-building -xctestrun`으로 돌린 `PickyDeviceControlLiveTests`(배경 조작, 위치 클릭, 엔진 프로세스, 자리 비움, 앞 앱 조작)다. 사용자 앞 앱 역할로 Holder를 맨 앞에 두었다.
- **배경 팝업 고르기 (trycua/cua#9823 수정).** `repro.py`의 둘째 경우(같은 앱에서 버튼을 뒤에서 누른 뒤 팝업 고르기)가 0.77.0은 3번 모두 `background_unavailable`(`type_select: item_not_chosen`)였고, 0.84.0은 6번 모두 type-select로 `confirmed`였다. 맨 앞 앱은 내내 Finder였다. `engine-check`의 `fixture` 시나리오(체크박스 누르기, 이름 채우기, 팝업 고르기)도 0.84.0은 8번 모두 type-select로 `confirmed`(1.2~1.3초)였고, 0.77.0은 `none`으로 3번 모두 거절됐다(`none` 없이 돈 한 번은 시작할 때 웹 창이 키 창이라 메뉴를 열어 골랐다). 그래서 실행기의 거절 안내와 `pi-skills/picky-device`에서 "같은 앱에서 누르기 전에 팝업부터 고르라"는 순서를 뺐다. 거절 자체(`popup_menu_would_raise_window`)는 type-select로 닿지 않는 항목이면 여전히 오므로 `needs_takeover`와 자리 비움 경로(8.5.6)는 그대로다. 라이브 배경 조작 테스트의 순서(체크박스, 이름, 메뉴, 버튼, 팝업)는 0.77.0에서도 팝업을 골랐으므로 이 수정을 가리지 못한다. 다음에 올릴 때도 `repro.py`와 `fixture` 시나리오로 본다.
- **같은 것.** 위 두 가지 밖에서 `engine-check`의 답, 경로, `effect`, `committed`, 거절 코드(`stale_element_token`, `invalid_element_token`, `window_id_not_found`, `same_pid_keyboard_ambiguity`, `element_disabled`, `write_not_applied`), 창 트리의 `elements` 키와 `tree_markdown`, 목록 항목 키, 전역 이벤트 모니터(엔진의 키를 보지 못함), 엔진 종료(stdin을 닫으면 4ms, 소켓을 남기지 않음)가 같았다. `set_value`의 타이핑과 Tab, 글자당 속도(1,000자 22~23초)도 같아 `valueWriteTimeout`과 "`type`으로 채운 뒤 Enter" 안내는 그대로 둔다. 0.77.0의 `fields` 시나리오 한 벌이 키 창을 오간 것은 시작할 때 키 창이 대화상자였기 때문이고, 같은 상태로 시작한 0.77.0 `none` 벌은 0.84.0과 같았다.
- **없어진 인자와 답 (0.82.0, trycua/cua#9903).** 0.82.0은 예고한 대로 `get_window_state`의 `capture_mode`와 `max_dimension`, `type_text_chars`, `run_actions`, 세션의 `capture_scope`를 지웠다. 실행기는 이미 `include_screenshot`, `include_accessibility_tree`, `max_image_dimension`을 보내므로 바꿀 것이 없다. `start_session`의 답에서 `capture_scope`, `effective_scope`, `desktop_unlocked`, `desktop_capture_authorized`가 빠졌고(`engine-check`가 차이로 보여 준 유일한 항목), 실행기는 그 답을 읽지 않는다. `serve`의 인자(`--embedded --socket --no-overlay --no-permissions-gate --host-bundle-id --parent-liveness-stdio`)는 모두 그대로 받는다.
- **데몬 전송 (0.79.0, trycua/cua#9829).** 데몬이 세션형 전송으로 바뀌었지만, 이전 클라이언트용 한 줄 요청(`{"method":"call","name",...}`, 호출마다 새 연결)을 그대로 받는다. `PickyCuaDriverClient`와 같은 요청을 보내는 `engine-check`와 라이브 테스트가 모두 이 방식으로 돌았다.
- **빨라진 답.** 0.77.1~0.83.0의 관찰 통합(trycua/cua#9785, #9838, #9952)으로 입력 답이 대체로 빨라졌다. `engine-check`에서 체크박스 클릭 653·273ms → 324·214ms, 텍스트 뷰 `type_text` 200자 394·72ms → 112·22ms, 숨긴 앱의 클릭 459·157ms → 194·94ms(각각 대기 있음·`none`)였다. 라이브 배경 조작 테스트는 5.3초에서 4.4초 안팎이 됐다.
- **앞에 있는 앱에서 메뉴 바로 뒤의 팝업.** 픽스처가 맨 앞일 때(라이브 테스트를 Holder 없이 돌린 실수로 생긴 조건) 0.84.0은 배경 조작 테스트의 마지막 팝업을 5번 모두 "exposed no options even after its menu was opened"로 거절했고 0.77.0은 3번 모두 골랐다. 실행기가 보낸 호출을 그대로 재생해 좁혀 보니 엔진 버전 문제가 아니었다. 맨 앞 앱에 `invoke_menu`를 보낸 직후 그 앱의 팝업을 고르면 0.77.0과 0.84.0 모두 같은 말로 거절하고, 2초 뒤면 둘 다 골랐다. `invoke_menu` 뒤에 메뉴 막대의 메뉴 창(layer 101)이 두 버전 모두 650ms가량 남는데, 0.84.0이 버튼 클릭에 더 빨리 답해서(327 → 119ms) 실행기가 메뉴 뒤 427ms에 팝업에 닿았다(0.77.0은 642ms). 이 거절은 아무것도 보내지 않은 `observe_before_retry`라 다시 보내면 된다. 사용자가 자리를 비워 앞으로 가져온 앱에서 메뉴 바로 뒤에 팝업을 고르는 경우에 날 수 있다. 실행기는 고치지 않았다.
- **라이브 테스트 (Holder가 맨 앞).** 엔진 프로세스, 배경 조작(팝업까지 `confirmed`, 맨 앞 앱은 Holder 그대로), 위치 클릭 테스트는 0.84.0에서 세 번, 자리 비움(팝업 누르기를 앞에서 끝내고 Holder로 돌아옴) 테스트는 두 번 통과했고, 0.77.0에서도 한 번씩 통과했다. 앞 앱 조작 테스트(`--front-operate`)도 0.84.0에서 통과했다.
- **확인하지 않은 것.** 앞 앱 되돌리기 테스트(어느 버전에서나 실패하는 알려진 문제), PanelProbe의 첨부 테스트와 -25204 답(0.77.0에서 마지막으로 봤다), 실제 앱과 실제 Picky 서명 번들, `launch_app`, 0.83.0의 macOS 팝업 감지 변경(클릭을 통과시키는 오버레이 건너뛰기 #9964, 수동 보조 팝업 무시 #9963)이 실제 앱의 `target_occluded`와 팝업 목록에 미치는 영향.

**0.73.0에서 0.77.0으로 (2026-12-19).** 데스크톱을 쓰는 사람을 방해하지 않도록 비교는 모두 VM에서 했다.

- **방법.** `scripts/vm-ui-gate`의 골든 VM(macOS 27.0)을 복제하고, 복제본의 시스템 설정에서 `/usr/libexec/sshd-keygen-wrapper`에 손쉬운 사용과 화면 기록을 허용했다(호스트에서 `tart run --vnc-experimental`로 띄운 VNC로 게스트 화면을 눌렀다). 그러면 SSH로 띄운 셸과 그 자식인 엔진이 권한을 갖는다. Cirrus 이미지는 이 실행 파일에 전체 디스크 접근을 주지만 SIP가 켜져 있어 `TCC.db`에 직접 쓰는 방법은 "readonly database"로 막혔다. 창 제목은 화면 기록이 있어야 보이고, 제목이 없으면 `engine-check.py`가 창을 찾지 못한다. 사용자 앞 앱 역할로 `Holder.app`을 맨 앞에 두었다(앞에 아무 앱도 없으면 `open -g`로 띄운 픽스처가 활성화됐다). `engine-check.py`로 0.73.0, 0.77.0, 0.77.0 + `post_action_wait: "none"`(`--post-action-wait none`)의 모든 시나리오를 돌렸고, `fixture`와 `fields`는 두 번씩 더 돌렸다. 라이브 테스트는 호스트에서 `build-for-testing`한 산출물을 게스트에서 `test-without-building -xctestrun`으로 돌렸다(실행기 코드에 `post_action_wait`가 없는 빌드 A와 있는 빌드 B). 그 밖에 `PanelProbe.app`에서 시트·알림·NSMenu·팝업 창을 여는 클릭의 엔진 답을 그대로 보고, `--options runtime`으로 따로 서명한 `Contents/Helpers/cua-driver` 사본에서 `launch_app`을 불렀다. 결과는 VM 안에서만 나왔다.
- **같은 것.** `edges`, `keys`, `minimized`, `hidden`, `dialog`, `long` 시나리오의 답, 경로, `committed`, 거절 코드(`stale_element_token`, `invalid_element_token`, `window_id_not_found`, `same_pid_keyboard_ambiguity`, `element_disabled`, `write_not_applied`). 전역 이벤트 모니터는 엔진의 키를 하나도 보지 못했다. stdin을 닫으면 10ms 안에 끝나고, 인터넷 소켓을 열지 않는다. `set_value`의 타이핑과 Tab(trycua/cua#8085)과 글자당 속도도 그대로라 `valueWriteTimeout`과 "`type`으로 채운 뒤 Enter" 안내는 유지한다.
- **빈 입력칸의 안내 문구 (trycua/cua#8996).** 0.73.0은 빈 칸의 `AXPlaceholderValue`를 `value`로 보냈다(트리에 `AXTextField = "Name"`, 웹 칸은 `AXTextField "Email" = "you@example.com"`). 0.77.0은 `value`를 비우고 행 메타에 `placeholder="Name"`을 쓰며, 다른 이름이 없으면 `label`이 안내 문구가 된다. 실행기가 읽는 이름(`label ?? title`)은 그대로 "Name"이라 이름으로 칸을 찾는 동작은 바뀌지 않았고, 빈 칸을 안내 문구가 든 칸으로 읽던 일만 없어졌다.
- **`automation_id` (trycua/cua#9021).** 0.73.0의 `elements`에는 `identifier`가 없었다(키 목록: `actions`, `depth`, `description`, `element_index`, `element_token`, `enabled`, `frame`, `label`, `parent_index`, `placeholder`, `role`, `selected`, `subrole`, `title`, `value`). 그래서 선택자의 `id`는 엔진이 읽은 어떤 요소에도 맞지 않았다. 0.77.0은 AXIdentifier를 `automation_id`로 보내고, 실행기는 이것을 요소의 `identifier`로 읽는다. `url`(링크)은 0.73.0에도 있었고 `ax_host_window_id`는 읽지 않는다.
- **배경 앱의 팝업 고르기 (trycua/cua#9263).** 0.73.0은 사용자 창 뒤에 있는 앱의 팝업에 `set_value`하면 메뉴를 열어 골랐다. 그동안 그 앱의 창이 사용자 창 위로 올라온다. 0.77.0은 메뉴를 열지 않고 닫힌 팝업에 항목 제목을 타이핑해 고르고(type-select), 그게 안 되면 `background_unavailable`(`reason: popup_menu_would_raise_window`, `type_select: item_not_chosen`)로 거절하고 아무것도 보내지 않는다. 픽스처에서 팝업만 고르면 type-select로 `confirmed`(1.6초)였다. 같은 앱에서 버튼이나 체크박스를 뒤에서 한 번 누르면 그 뒤의 팝업 고르기는 매번 거절됐고(40번 중 40번), 다시 보내도 같았다. 누르기 전에는 9번 중 9번 골라졌다. 이름 칸 채우기(`set_value`, `type_text`)와 `press_key tab`은 이 거절과 상관이 없었고, 0.78.0도 결과가 같았다. 엔진의 알려진 문제로 [trycua/cua#9823](https://github.com/trycua/cua/issues/9823)에 제보했고, 수정은 [trycua/cua#9824](https://github.com/trycua/cua/pull/9824)에서 진행 중이다. 사용자가 Mac을 쓰는 중이면 실행기는 이 거절을 `needs_takeover`로 두고, "사용자에게 앱을 앞으로 가져오거나 직접 고르게 하라"고 쓰고, 엔진이 고칠 때까지 쓰는 순서(같은 앱에서 누르기 전에 팝업부터 고르기)를 덧붙인다. 스킬(`pi-skills/picky-device`)에도 같은 순서를 적었다. 사용자가 자리를 비웠으면 앱을 앞으로 가져와 같은 `set_value`를 다시 보낸다(8.5.6). 앞에 있는 앱의 팝업은 메뉴를 열어 고르므로 이 거절이 나지 않는다. 웹 select는 0.73.0에서 "exposed no options"로 실패했고 0.77.0에서는 type-select로 골라졌다.
- **그 밖에 달라진 것.** (1) EditProbe에서 0.73.0은 `set_value`·`type_text`마다 앱을 비활성·활성으로 오가며 키 창을 바꿨다가 돌려놓았고(호출당 1초가량), 0.77.0은 키 창을 건드리지 않아 같은 입력이 0.5초대로 줄었다. (2) 시트(Open 패널)를 연 뒤 보낸 escape가 0.77.0에서는 시트를 닫았다. 0.73.0에서는 닫히지 않아 이후 클릭이 "An attached sheet blocks this element"로 거절됐다. (3) 메뉴 막대 줄의 안내 문구가 바뀌었다("closed menus are not read"). 실행기는 메뉴 막대 줄을 읽지 않는다.
- **-25204 우회는 유지 (trycua/cua#9582).** 시트를 여는 클릭은 두 버전 모두 오류 없이 답했다. 앱 모달 알림과 NSMenu를 여는 클릭은 0.77.0에서도 `AXUIElementPerformAction(AXPress) returned -25204`로 답했다(0.73.0의 같은 단계는 앞 단계의 시트가 닫히지 않아 비교하지 못했다). 그래서 `isAppBusyAnswer`는 지우지 않는다.
- **확인되지 않은 배경 저장 (trycua/cua#8666).** 0.76.0부터 스크립트로 보낸 배경 저장이 확인되지 않으면 오류로 `code: "save_indeterminate"`, `effect: "indeterminate"`, `retryable: false`를 보낸다(전에는 `background_unavailable`, "Nothing was saved"). 저장됐을 수 있으므로 실행기는 이것을 거절이 아니라 보낸 입력으로 판정하고(`unverifiable`, 다시 보내도 안전하지 않음, `observe_before_retry`), "저장됐을 수 있으니 창의 편집 표시나 파일을 확인한 뒤 다시 저장하라"고 쓴다. VM에서는 재현하지 않았고 업스트림 테스트의 응답 모양을 실행기 테스트에 옮겼다.
- **앱 실행 (trycua/cua#9300).** 0.74.1부터 `launch_app`은 엔진 실행 파일의 짧은 사본(`--cua-internal-launch-app`)을 깨끗한 환경으로 띄워 실행하므로 앱이 엔진의 환경 변수를 물려받지 않는다. hardened runtime으로 서명한 `Contents/Helpers/cua-driver` 사본에서도 0.77.0의 `launch_app`이 앱을 띄웠다(VM에서는 ad-hoc 서명이라 Picky 서명 ID 자체는 확인하지 못했다). 사본이 뜨지 않으면 `error: "LAUNCH_HELPER_FAILED"`가 오고 아무 실행도 요청되지 않은 것이라, 실행기는 `needs_takeover`로 사용자에게 앱을 열어 달라고 한다.
- **`post_action_wait: "none"` 도입 (set_value, type_text, scroll).** 입력 뒤 엔진은 새 창이 뜨는지 보느라 답을 최대 300ms 붙잡는다(EMBEDDING.md). 실행기는 입력마다 창을 다시 읽으므로, 내용을 채우거나 옮기는 set_value, type_text, scroll에는 `"none"`을 보내 입력이 전달되자마자 답을 받는다. 엔진의 창 감시와 앞 앱 보호는 답한 뒤에도 끝까지 돈다. click, press_key, hotkey는 엔진의 대기를 그대로 둔다. 메뉴·알림·패널을 여는 것이 이 입력들이고, 실행기는 새 팝업 창을 입력 직후 한 번만 찾으므로, 앱이 조금 늦게 띄운 팝업은 엔진의 대기가 있어야 결과에 잡힌다(창이 바로 바뀌면 실행기는 더 기다리지 않는다. PR #129 리뷰). 0.77.0에서 측정한 엔진 응답 중앙값은 set_value 573→384, type_text 412→95, scroll 579→256ms였고(click 499→183, press_key 449→132, hotkey 389→72ms도 쟀지만 위 이유로 넣지 않았다), 109단계의 판정은 `"none"`을 모든 입력에 보냈을 때도 한 단계도 바뀌지 않았다(`confirmed` 57, `unverifiable` 52). 라이브 테스트에서 실행기가 매긴 판정도 같았고, 값 두 단계가 611·547ms에서 298·388ms로 줄었다(세 번 반복, 비슷한 폭). 앞 앱 보호까지 줄이는 `CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS`는 쓰지 않는다.
- **확인하지 않은 것.** 앞 앱을 조작하는 라이브 테스트(`--front`)와 앞 앱 되돌리기 테스트(어느 버전에서나 실패하는 알려진 문제). 팝업을 마지막으로 옮긴 라이브 테스트 자체는 돌리지 못했다. 게스트를 다시 켠 뒤에는 픽스처 창이 제목 없이 떠서 두 버전 모두 창을 찾지 못했고(원인은 확인하지 못했다), 다른 작업에 자리를 넘기려고 거기서 멈췄다. 같은 날 뒤에 VM 복제본에서 다시 돌렸다(8.5.6 "확인"). 팝업을 마지막으로 옮긴 배경 조작 테스트는 두 번 모두 팝업 고르기가 type-select로 `confirmed`였다. 호스트에서 빌드한 테스트 앱은 게스트가 열지 못했고(`-10825`), 게스트에서 다시 빌드하면 열렸다. 옮기기 전 순서의 배경 조작 테스트는 0.73.0에서 세 번 통과했고 0.77.0에서는 세 번 모두 팝업에서 `needs_takeover`로 멈췄다(위치 클릭 테스트는 0.73.0의 첫 실행에서 앞 앱 비교로 한 번 실패했다. 그때 VM에 권한 요청 창이 떠 있었다). 실제 앱(픽스처가 아닌 앱), 다른 Space의 창, 실제 Picky 서명 ID로 서명한 번들, `save_indeterminate`와 `LAUNCH_HELPER_FAILED`의 실제 발생.
- **VM에서 다시 할 때.** 위의 권한 허용은 복제본마다 다시 해야 한다(골든에는 넣지 않았다). 게스트 디스크는 여유가 수 GB뿐이라, 풀어 놓은 테스트 산출물(한 벌에 1.5GB가량)은 실행마다 지운다. 여섯 벌이 쌓이자 디스크가 찼다.

**0.43.2에서 0.73.0으로 (2026-12-04).** 업스트림은 하루에도 여러 번 릴리스하고(두 버전 사이 103개) 실행기는 엔진 응답을 세밀하게 읽으므로, 버전과 해시만 바꾸지 않고 아래를 대조했다. 같은 날 먼저 0.72.0으로 올렸다가(fbb6b8cf), 0.73.0의 `set_value` 변경을 받기로 정하고 다시 올렸다.

- **방법.** `tools/ax-control-poc/engine-check.py`가 데몬을 `PickyCuaDriverLaunchPlan`과 같은 인자·환경 변수로 띄우고, 실행기와 같은 요청(호출마다 새 연결, 같은 세션 이름, `<snapshot_id>:<row>` 토큰)으로 픽스처의 네이티브 창과 WKWebView 창, 그리고 받은 편집 콜백을 한 줄씩 출력하는 `EditProbe.app`을 조작한다. 0.43.2, 0.72.0, 0.73.0을 같은 시나리오로 돌려 엔진의 답과 앱이 본 것을 나란히 비교했다. `live-engine-tests.sh`는 `PickyDeviceControlLiveTests`를 그 바이너리로 돌린다. 대상 앱은 모두 백그라운드에 두었고, 마지막 실행은 두벌식 입력 소스에서 했다.
- **같은 것.** `list_apps`·`list_windows` 항목 키, `get_window_state`의 `tree_markdown`(두 창 모두 글자 하나 다르지 않다)과 `elements`, 두 번 읽은 `contentSignature`, 엔진이 주는 토큰과 실행기가 조립한 토큰, 거절 코드(`stale_element_token`, `invalid_element_token`, `window_id_not_found`, `same_pid_keyboard_ambiguity`, `element_disabled`, `write_not_applied`), 클릭·키·스크롤의 경로와 `effect`, stdin이 닫히면 끝나는 동작(10ms 안), 자식 프로세스와 인터넷 소켓 없음, 자기 폴더에 `config.json`만 남기는 것. 전역 이벤트 모니터는 엔진이 백그라운드 앱에 보낸 키를 하나도 보지 못했다(개입 감지가 오인할 일이 없다). 최소화한 창과 숨긴 앱의 입력칸에도 값이 들어갔다.
- **`set_value`가 타이핑으로 바뀌었다 (0.73.0, trycua/cua#8085).** 네이티브 한 줄 입력칸이면 값을 쓰지 않고, 기존 글을 전체 선택한 뒤 한 글자씩 확인하며 타이핑하고 Tab으로 편집을 끝낸다. 앱은 글자마다 `controlTextDidChange`를 받고 편집 종료와 입력칸의 액션까지 받는다(0.72.0까지는 포커스가 없던 칸에 쓴 값이 아무 알림 없이 들어가, 칸에는 보여도 앱이 모를 수 있었다). 대신 포커스가 다음 칸으로 넘어간다. 창의 기본 버튼은 눌리지 않았다. 키 창이 아닌 창의 칸이면 엔진이 그 창을 앱 안에서 잠시 키 창으로 만들었다가 되돌린다(1.2초, 사용자의 앞 앱은 그대로). 숨긴 앱과 최소화한 창에서는 값을 쓴 뒤 `AXConfirm`으로 확정하고, 검색·보안 입력칸, 텍스트 뷰, 줄바꿈이나 탭이 든 값, WKWebView 입력칸은 타이핑하지 않고 전처럼 값을 쓴다. 두벌식 입력 소스에서도 영문과 한글 값이 그대로 들어갔다. 응답에 `committed`(`committed`, `unproven`, `not_committed`)가 생겼고 실행기는 읽지 않는다. 전과 같이 값을 다시 읽어 판정한다.
- **그에 따라 고친 것.** (1) 타이핑은 글자당 21ms쯤 걸린다(50자 1.5초, 200자 4.6초, 1,000자 21초. 0.43.2는 길이와 상관없이 0.4초). 호출 하나의 제한 30초로는 1,400자쯤에서 엔진이 아직 치는 중에 실행기가 포기하므로, `set_value` 호출의 제한 시간을 값 길이만큼(글자당 40ms) 늘렸다. 실행 예산이 여전히 상한이다(`valueWriteTimeout`). (2) `SET` 뒤에 보낸 Enter는 채운 칸이 아니라 포커스가 넘어간 다음 칸으로 간다. 0.43.2에서도 `SET`은 칸에 포커스를 주지 않아 Enter가 그 칸으로 간다는 보장이 없었고, `TYPE` 뒤의 Enter는 두 버전 모두 그 칸으로 갔다. 그래서 스킬(`pi-skills/picky-device`), 메인 상시 규칙, `picky device run --help`에 "칸을 채우고 Enter를 누르려면 `type`으로 채운다"를 적었다.
- **그 밖에 달라진 것(실행기 코드는 그대로).** (1) `invoke_menu`가 키 창이 아닌 창을 받으면 `window_not_key`로 거절하지 않고, 그 창을 앱 안에서 키 창으로 만든 뒤 메뉴를 실행한다. 실행기는 주 창을 골라 보내므로 결과는 같고, 거절을 받았을 때의 재시도는 남겨 둔다. (2) WKWebView 입력칸의 `set_value`가 포커스를 준 뒤 적용된다. 0.43.2는 오류 없이 `unverifiable`로 답하고 값이 바뀌지 않았다. (3) `get_window_state`에 `ui_tree_revision`과 `observations`, 웹 링크 요소에 `url`이 더해졌다. 실행기는 revision을 보내지 않고, 보내지 않아도 입력은 거절되지 않는다. (4) 바이너리가 82MB에서 55MB로 줄었다.
- **버전과 상관없이 확인된 것.** `type_text`는 포커스가 없던 한 줄 입력칸이면 기존 글을 모두 선택한 상태에서 넣으므로 덧붙이지 않고 바꾼다. 포커스가 있던 칸과 텍스트 뷰에는 덧붙인다. `type_text`는 글 끝에 짝 없이 남은 도구 호출 닫는 태그를 지우고(`literal`로 끌 수 있다), `set_value`는 지우지 않는다. 창이 여러 개인 백그라운드 앱에서 텍스트 칸이 아닌 뷰에 포커스가 있는 창으로 키를 보내면, 키는 도착하지만 그 뒤 앱의 키 창이 원래 창이 아니라 맨 위에 있던 다른 창으로 남는다.
- **대상 앱이 맨 앞일 때.** 포커스를 가져가는 라이브 테스트 두 건은 사용자에게 물어본 뒤 돌렸다. `operatesTheFixtureWhileItIsTheFrontApp`은 0.43.2, 0.72.0, 0.73.0에서 같은 판정(값 두 번 `confirmed`, 키 `unverifiable`, 클릭 `changed`)으로 통과했다. `putsTheHolderBackAfterTheFixtureComesForward`는 0.43.2와 0.72.0에서 똑같이 실패했고, 0.73.0에서는 돌리지 않았다. 픽스처의 "Come forward"를 눌러도 픽스처가 맨 앞으로 나오지 않아(클릭은 `suspected_noop`) 되돌릴 일이 생기지 않았고, 테스트 호스트가 픽스처를 앞으로 올리는 둘째 단계도 되지 않았다. 픽스처를 `open -g`로 띄우든 실행 파일을 직접 실행하든 같았다(macOS 27.2.1). 이 테스트는 0.43.2로 올리기(2026-11-08) 전인 2026-10-25에 만든 것이고, 지금 쓰던 버전에서도 같은 결과이니 이번 올리기 때문은 아니다. 다만 앞 앱 되돌리기는 이번에 어느 버전으로도 확인하지 못했다. 2026-12-20에 엔진으로 되돌리게 바꾼 뒤 VM에서 통과했다(8.5 "VM 확인").
- **확인하지 않은 것.** 다른 Space의 창과 실제 앱(픽스처가 아닌 앱). `SET`이 타이핑이 되면서 실제 앱에서 달라질 수 있는 것(Tab이 자동 완성을 받아들이는 칸, 편집이 끝날 때 무언가를 실행하는 칸)은 픽스처로는 볼 수 없다.
- **다음에 올릴 때.** `tools/ax-control-poc/README.md`의 "엔진 버전을 올리기 전 비교"를 따른다. 테스트 앱은 `open -g`로 띄운다. 셸에서 실행 파일을 직접 실행하면 뜨면서 활성화될 수 있다. 화면이 잠기지 않은 상태에서 직접 실행한 세 번 모두 활성화됐고, 한 번은 45초가량 맨 앞에 머물러 사용자의 키 입력을 가져갈 수 있는 상태였다. 같은 번들 ID의 픽스처가 둘 떠 있으면 실행기가 "More than one window matches"로 거절한다. 라이브 테스트에 넘기는 엔진 바이너리는 문서 폴더 밖에 둔다. 테스트 호스트가 저장소(`~/Documents`) 안의 파일을 실행하려 하자 macOS가 사용자에게 "Picky가 문서 폴더의 파일에 접근하려고 합니다"를 물었다(`live-engine-tests.sh`는 사본을 `/tmp`에 두고 쓴다).

### 8.8 메인·Pickle 부착 (3단계, 2026-10-25 결정)

**결정.** 조작은 메인 에이전트가 직접 하고(절차 수와 상관없이, 라우팅 규칙의 Task로 넘기지 않음), 긴 조작은 Pickle에 맡긴다. Task 워커는 여전히 쓸 수 없다. 모든 에이전트가 `picky device` CLI 하나를 쓴다. 기능은 기본 켜짐이고, 마스코트 연출은 기능이 마무리된 뒤에 한다. 모델 기준: "어떻게 해?", "어디야?"는 안내 모드, "해 줘"는 조작, 조작이 막히면(커서를 가져가야 하는데 사용자가 쓰는 중, 캔버스처럼 조작할 수 없는 화면) 안내 모드로 위치를 보여 준다. 파일·CLI·API로 되는 일은 화면 조작보다 먼저 쓴다.

**CLI 통일이 성립하는 근거(2026-10-25 코드 확인).**
- 메인 에이전트도 `bash`가 있고, 런타임이 세션마다 `PICKY_CLI_CONTEXT`(메인은 `sessionId: "picky"`)를 `bash`(포그라운드, 백그라운드 모두)와 사용자가 설치한 `bash_async start` 명령에 넣는다(`runtime/picky-cli-context.ts`). Host는 `runDeviceControl`을 그 세션을 가진 데몬으로 보낸다(`host/command-routing.ts`).
- 턴을 취소하면 Pi `bash`는 프로세스 그룹에 SIGKILL을 보낸다. CLI 프로세스가 죽으면 Host 릴레이가 그 클라이언트의 업스트림 연결을 닫고(`SessionRelay.stop`), 데몬 핸들러는 연결 종료를 보고 실행을 취소한다. 백그라운드 작업으로 띄운 실행(`bash`의 `runInBackground`, 제한 시간이 지나 백그라운드로 넘어간 `bash`, `bash_async`)과 짧은 `bash` 제한 시간은 이 사슬을 벗어나므로 아래 계약으로 막는다.

**계약.**
- **호출자.** `picky device`는 `--from-main` 없이 메인에서도 쓴다. 데몬은 호출자 컨텍스트로 세션을 확인하고, 그 세션의 **현재 작업 번호**(`turn`)를 붙인다. 작업 번호는 런타임 바인딩이 Pi `agent_start`마다 하나씩 올리는 수이고 클라이언트가 보낸 값은 쓰지 않는다. `DeviceControlCaller`에 `turn`(양의 정수, 선택)을 더한다.
- **원격(2026-10-25 수정).** 폰에서 시킨 메인 턴도 조작할 수 있다. 데몬은 메인의 현재 턴이 원격(맥락 경고 `remote=true`)이면 호출자에 `origin: "remote"`를 붙인다. 앱 실행기는 이런 실행의 승인(과 `CONFIRM`)을 앱 안 패널 대신 메인 에이전트의 질문으로 띄운다: 앱이 `askMainQuestion`으로 질문을 보내면 데몬이 그것을 메인의 대기 질문으로 올리고, 폰은 `ask_user_question`과 같은 질문 화면으로 그린다(질문이 생기면 푸시 알림도 같은 규칙으로 간다). 폰이나 Mac 어느 쪽 답이든 받는다. 이미 다른 메인 질문이 열려 있으면 묻지 않고 거절로 본다. 폰에서 Pickle에 보낸 후속 입력은 지금 프로토콜로 구별할 수 없어 데스크톱 호출로 다룬다.
- **취소.** 데몬은 세션별로 진행 중인 실행을 기억하고, 그 세션의 턴이 취소되면(메인 취소, Pickle 중단) 실행을 취소한다. 백그라운드 작업으로 띄운 실행도 이것으로 멈춘다.
- **켜기.** 내장 도구 목록에 `picky_device_control`을 더한다(Hub 고급 도구, 기본 켜짐). 꺼지면 앱 실행기가 모든 실행을 `refused`, `next: "turned_off"`로 거부하고, 메인 상시 규칙은 `picky device`를 쓰지 말라는 한 줄로 바뀐다.
- **승인(2026-10-31에 8.10절 "승인 단계 제거"로 대체됨, 아래는 당시 계약).** 입력 동작이 처음 나올 때 묻는다. 호출자 세션이 있으면 카드는 `이번 작업 허용` / `항상 허용` / `거절`이고, `이번 작업 허용`은 같은 세션의 같은 `turn` 동안 다시 묻지 않는다(앱 메모리, 재시작하면 사라짐). `항상 허용`은 설정에 저장되고 그 뒤로는 세션 호출자에게 묻지 않는다. 외부 호출자는 지금처럼 `이번만 허용` / `거절`이고 `항상 허용`을 적용하지 않는다. `CONFIRM` 단계는 언제나 묻는다.
- **차단 앱.** 설정의 사용자 차단 목록(번들 ID, 기본 비어 있음)에 있는 앱은 관찰을 포함해 `refused`, `next: "blocked_target"`이다. 고정 차단 목록(터미널, 비밀번호 관리자, 시스템 설정, Picky)은 사용자가 풀 수 없다.
- **모델 규칙.** 메인 상시 규칙(`picky-runtime-contract.ts`)에 언제 조작하는지, 순서(`picky device snapshot` 뒤 `picky device run --stdin`에 따옴표 heredoc으로 JSON), 포그라운드 `bash`로 부르고 `runInBackground`, `bash_async`, 200초 미만 제한 시간을 쓰지 않을 것, `needs_approval`이면 다시 시도하지 않을 것을 둔다. Pickle과 외부 Pi는 번들 스킬 `pi-skills/picky-device`로 같은 내용을 받는다.

### 8.9 마스코트 연출 (3단계, 2026-10-25)

계획 5절을 구현한 계약이다. 코드는 `Picky/DeviceControl/PickyDeviceControlPresenter.swift`(순서), `PickyDeviceControlMascotPlacement.swift`(위치, 순수 함수), `PickyDeviceControlMascotBridge.swift`(리듀서·뷰 연결), `PickyDeviceControlMascotEffects.swift`(누르기·고개 젓기)다.

- **순서 (2026-12-16 수정).** AX 경로의 입력 단계(`click`, `set`, `type`, `key`, `menu`)는 개입 검사 뒤에 `approach`를 기다린다. `approach`는 링을 띄우고 마스코트를 링 오른쪽 아래(안내 모드와 같은 `buddyAnchor`)로 날려 보낸 뒤, 사용자가 고른 동작 속도(Hub > 설정 > 앱 조작 > 동작 속도, `PickyDeviceControlActionSpeed`)만큼만 기다리고 돌아온다. 그러면 실행기가 동작을 보낸다. 예전에는 모든 단계가 마스코트가 내려앉아 0.15초 누를 때까지 기다려서, 비행과 누르기가 단계마다 0.35~1.55초를 더했다.

  | 동작 속도 | 입력이 기다리는 것 | 비행 시간 |
  |---|---|---|
  | 신중하게 | 내려앉아 0.15초 누를 때까지(최대 2초). 예전 동작 | 거리/800초, 0.2~1.4초 |
  | 보통(기본) | 내려앉기까지 최대 0.5초. 누르기는 기다리지 않는다 | 거리/800초, 0.2~0.8초 |
  | 빠르게 | 기다리지 않는다 | 거리/1600초, 0.12~0.4초 |

  보통은 같은 창 안에서 옆 칸으로 옮기는 비행(대개 0.2~0.5초)은 지금처럼 내려앉은 뒤 보내고, 다른 창으로 가는 긴 비행만 기다리지 않는다. 비행은 단계가 아니라 프레젠터가 들고 있어서, 입력이 먼저 가도 마스코트는 계속 날아가 내려앉으면 누른다. 그 단계가 이미 끝났으면(리플이나 고개 젓기가 나왔으면) 누르지 않는다. 다음 단계의 `approach`나 실행 끝이 남은 비행을 끝낸다. 어느 속도든 링과 창 테두리(8.11)는 입력 전에 뜨므로 어디를 누르는지는 보인다. `approach`는 호출부터 2초를 넘기지 않고, 취소되면 바로 끝나며, 끝난 뒤 실행기가 취소·개입을 다시 확인한다. 개입 감지는 전역 이벤트 모니터라 속도와 상관없이 같은 때 잡힌다. 다만 빠르게에서는 비행 중에 사용자가 끼어들어 그 단계의 입력을 막을 틈이 없고, 다음 단계 전에 멈춘다. 단계가 끝나면 이어갈 수 있는 결과(`confirmed`, `changed`, `unverifiable`)는 링에서 리플이 번지고, 멈춘 결과는 마스코트가 고개를 젓는다. 링은 0.45초에 걸쳐 사라진다. 여러 단계는 커서로 돌아오지 않고 다음 대상으로 바로 간다. 실행이 끝나면 마지막 효과가 끝난 뒤 마스코트를 놓아 커서를 따라가게 한다.
- **대상.** `key`와 `menu`는 요소가 없으므로 창의 보이는 윗변 가운데로 간다. 브라우저 경로와 `open`은 좌표가 페이지 좌표라 날지 않는다. 연출 시간은 실행의 시간 예산에 포함된다.
- **가림.** 창을 올리지 않는다. `CGWindowListCopyWindowInfo`로 대상 창 위의 일반 창(레이어 0, 투명하지 않음, Picky 창 제외)을 읽고, 요소 가운데가 보이면 요소에, 가려졌으면 창 안에서 보이는 가장 가까운 점에 링 없이 간다. 창이 화면에 없으면(최소화, 다른 Space) 아무것도 띄우지 않는다. 엔진의 `window_id`는 `CGWindowID`다(엔진 도구 설명).
- **마스코트 소유.** 리듀서가 정한다. 포인터 출처에 `deviceControl`을 더했고, 기기 제어 포인터가 잡고 있는 동안에는 에이전트 가리키기, 주석 방문, 내레이션 지점, 눌러서 말하기의 포인터 취소가 마스코트를 가져가지 못한다(도형은 그대로 그린다). 기기 제어 포인터는 다른 포인터를 언제나 대신한다.
- **표시 조건.** 커서 표시 설정이 꺼져 있어도 실행 중에는 마스코트를 띄운다(계획 결정 6). 폰에서 시작한 실행도 같다. Reduce Motion에서는 비행·누르기·리플·고개 젓기 없이 링만 보여 준다.

## 8.10 재설계: Chrome은 picky chrome, 나머지는 picky device (2026-10-31)

계기: 10월 30~31일 실사용에서 간단한 시나리오가 매번 바로 실패했다(Chrome 창 못 찾음, 사라진 대상, 허용 창 반복, 새 탭 오판, 쿠키 전송 실패 등). 사용자는 땜질을 그만하고, 설계나 전제를 바꿔서 복잡성과 버그 발생률을 크게 낮추라고 했다. 같은 일을 chrome-cdp 스킬(Google chrome-devtools-mcp)로 할 때는 잘 됐다는 점도 짚었다.

**근본 원인.** 버그 대부분은 "Cua로 Chrome을 움직인다"는 전제에서 나왔다. Cua 브라우저 도구는 macOS 창 id와 CDP 대상을 정확히 짝지어야만 움직인다. 그런데 Chrome에는 보조 창, 여러 프로세스(다른 도구의 `--app` Chrome), 앞 탭을 따라 바뀌는 제목, 다른 사이트로 가며 바뀌는 대상 id가 있다. 연결마다 Chrome이 허용을 묻고, 엔진이 내려가면 연결이 끊기며, 대화상자가 뜨면 같은 브라우저의 호출이 40초씩 줄을 선다. 응답 모양도 상황마다 달랐다. 그 위에 Picky가 격리 창, 쿠키 복사, 키체인, 자체 DevTools 연결, 세션 수명, 창·탭 재바인딩을 쌓았고, 쌓은 층마다 새 버그가 나왔다.

**바꾼 전제.**
1. **Chrome 페이지는 `picky chrome`.** Google chrome-devtools-mcp(BSD-3-Clause, 1.16.0까지는 Apache-2.0, `agentd/package.json`에 1.17.0 고정, 아래 "엔진 1.17.0")를 Picky가 묶어 넣고 얇게 감싼다(엔진은 `agentd/src/features/chrome/engine.ts`, 명령은 `agentd/src/cli/chrome-cli.ts`). Picky 전용 데몬(`--sessionId c0de-<앱 지원 폴더 해시>`, 사용자의 chrome-devtools와 다른 소켓이고 테스트의 임시 폴더와도 다름)이 사용자의 Chrome에 `--autoConnect`로 붙어 연결 하나를 모든 세션이 같이 쓴다. 대상은 창이 아니라 탭(page id)이고, 요소는 a11y 스냅샷의 uid다. 대화상자(`handle_dialog`), 업로드(파일 선택 창을 여는 버튼 포함), 마우스 올리기, 스크린샷은 엔진이 한다. 엔진 CLI에 없는 `fill_form`은 내놓지 않는다(여러 칸은 `fill`을 반복한다). 엔진 CLI에 없는 `wait_for`는 Picky가 직접 한다(2026-11, `agentd/src/cli/chrome-wait.ts`): 1초마다 `list_pages`와 `take_snapshot`(둘 다 페이지 스크립트를 돌리지 않고, 대화상자를 대신 답하지 않는다)으로 글자·주소·탭 닫힘·대화상자를 확인하고 `--timeout`은 필수, 최대 15분이다. 휴대폰 본인인증은 엔진 CLI의 기본 RPC 제한(180초)보다 오래 걸릴 수 있다. `start`는 재연결 전후 탭을 주소·제목으로 짝지어 바뀐 page id만 알려 준다. 허용 목록이 엔진의 실제 CLI 명령 이름과 맞는지는 테스트가 확인한다. Google Chrome만 공식 지원이라 이름도 `picky chrome`이다. Safari는 CDP가 없어서 `picky device`가 맡는다.
2. **Picky 전용 브라우저 창은 없다.** 항상 사용자의 Chrome에서 일하고, 다른 일은 새 탭(`new_page --background`)에서 한다. 그래서 쿠키 복사, 키체인 질문, 프로필 추측, 격리 세션이 통째로 사라졌다.
3. **`picky device`는 손쉬운 사용 전용.** Chrome, Edge, Brave 대상은 미리 거절하고 `picky chrome`을 안내한다. 엔진 실행 인자에서 `--grant existing-profile`을 뺐다.
4. **Picky가 덧붙이는 것은 세 가지뿐이다.** (a) 내놓을 명령의 허용 목록. **이 목록은 같은 날 "엔진 명령 전부 허용"(아래)으로 넓어졌다.** 당시에는 성능(CrUX로 URL을 보낼 수 있음), 메모리, 에뮬레이션, 확장 도구를 뺐다. (b) 개인정보 스위치. Google 사용 통계와 npm 업데이트 확인을 끈다(`CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS`, `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS`, `--usageStatistics=false`). 또 탭 목록이 대화에 들어가는 길을 줄인다. `list_pages --query`는 맞는 탭만 내보낸다. 탭을 바꾸는 명령(`new_page`, `navigate_page`, `close_page`, `handle_dialog`, `select_page`)의 응답에는 엔진이 모든 탭을 붙이는데, Picky는 그 명령이 가리킨 탭과 선택된 탭만 남기고 나머지는 개수만 알린다. 탭 줄을 하나도 읽지 못하면 아무것도 내보내지 않는다(막는 쪽으로 실패). `--output-format`(JSON)은 이 거름을 지나쳐 가므로 받지 않았다(아래에서 JSON도 같은 규칙으로 걸러 열었다). (c) 승인. **이 항목은 같은 날 "승인 단계 제거"로 대체됐다. `authorize`는 설정과 차단 목록, 업로드 경로 검사만 하고 사용자에게 묻지 않으며 `look` 필드도 없다.** 당시 내용: 브라우저에 닿는 명령은 모두 먼저 IR `authorize` 단계(`app`, 업로드면 `files`, 보기만 하면 `look: true`)를 실행기에 보낸다. 보기(`look`)는 "Operate apps" 꺼짐과 차단 목록만 적용하고 사용자에게 묻지 않는다. 바꾸는 명령은 기존 승인 카드, 작업 허용, 항상 허용을 그대로 쓴다. `hover`(페이지에 마우스 이벤트를 보냄)와 `select_page`(탭을 앞으로 가져올 수 있음)도 바꾸는 명령으로 친다. `authorize`만 있는 실행은 손쉬운 사용 권한도 Cua 엔진도 필요로 하지 않고 엔진을 부르지 않는다. 파일이 있으면 매번 파일 이름으로 묻고, 숨긴 경로, 키체인, 브라우저 프로필, Picky 데이터는 거절한다. 사용자가 Chrome을 차단 목록에 넣으면 `authorize`도 거절된다.

**지운 것.** `PickyDeviceControlBrowserSessions`, `PickyBrowserCookieImport`, `PickyDevToolsConnection`, 실행기의 브라우저 분기(창-탭 바인딩, 허용 창 대기, 대화상자 감지, 새 탭 판정, 페이지 도착 대기), IR의 `open url`·`dialog`·`upload`·`hover`, 경로 enum, 브라우저 응답 해석, 엔진의 사용자 브라우저 유휴 연장. 실행기는 1,482줄에서 1,158줄이 됐다. `scroll`은 손쉬운 사용 앱에 남겼다. 여러 프로세스(엔진 앱 목록과 macOS 목록 합치기)와 창 선택 규칙(주 창, z 최댓값, 제목 없는 창 제외)도 남겼다. 둘 다 Chrome과 상관없는 버그였다.

**확인(2026-10-31).** 사용자 Chrome에서 번들 엔진으로 `list_pages`, `list_pages --query`(맞는 탭 2개, 다른 탭 19개 숨김), `take_snapshot`(uid와 URL 포함), 허용 목록 밖 명령 거절(64)을 확인했다. 데몬 자동 시작부터 첫 결과까지 3초가 걸렸다. `picky chrome`의 승인 흐름(보기는 묻지 않음, 바꾸기는 `authorize` 뒤 실행, 거절이면 엔진 미실행, 업로드 파일 절대 경로)은 진짜 데몬과 대역 앱, 대역 엔진으로 e2e 테스트했다. 앱을 재실행하기 전에는 실제 승인 카드를 거치는 바꾸기 명령을 확인할 수 없다.

**수명.** 엔진 데몬은 따로 떨어진 프로세스라 그대로 두면 Picky가 끝나도 사용자 Chrome에 붙은 채 남는다. 그래서 Host가 종료할 때 함께 멈춘다(`stopChromeEngine`, 1.5초 상한). 시작할 때는 멈추지 않는다. 남은 데몬은 아래 명령이 스위치를 확인해 쓰거나 바꾸므로, 시작 때의 정지는 진행 중인 명령과 부딪히기만 했다. 명령은 돌고 있는 데몬을 Picky의 스위치(`status`의 `args`)로 확인하고, 다르면(다른 에이전트가 `chrome-devtools start`로 띄운 것) 멈추고 다시 시작한다. 시작이 실패해도 `status`를 한 번 더 본다(다른 에이전트가 방금 시작했을 수 있다). Chrome을 다시 켜거나 Picky를 다시 시작하면 첫 명령에서 허용을 한 번 더 묻는다. 연결이 안 되면 종료 코드 1(2는 승인 거절이나 차단)이다. 연결이 안 될 때 Chrome의 `Local State`에서 원격 디버깅 토글(`devtools.remote_debugging.user-enabled`)이 꺼져 있으면, Picky가 `open -b com.google.Chrome`으로 `chrome://inspect/#remote-debugging`을 직접 연다(2026-11, `agentd/src/features/chrome/remote-debugging-setup.ts`). 에이전트가 곧바로 다시 시도해도 탭이 쌓이지 않게 2분 안에는 다시 열지 않는다. 토글이 켜져 있거나 파일을 읽지 못하면 아무것도 열지 않고 기존 안내를 낸다.

**허용 창 자동 허용 (2026-11).** Chrome은 새 DevTools 연결마다 "원격 디버깅을 허용하시겠습니까?"를 묻고 답을 기억하는 방법이 없다(chrome-devtools-mcp#825, not planned). 그래서 Picky가 사용자 대신 허용을 누를 수 있게 했다. 사용자는 위험(그 창은 요청한 프로그램을 밝히지 않으므로 같은 순간 다른 프로그램의 연결도 허용될 수 있음)을 알고 받아들였다.
- 무장 범위: `picky chrome`이 앱 확인(`authorize`)을 통과한 뒤 Chrome에 닿는 동안만 `consent_watch {active: true}`를 보내고, 끝나면(실패 포함) `false`를 보낸다. `wait_for`는 연결을 다시 만들지 않으므로 기다리기 전에 끈다. 앱이 이 단계를 모르면 1.5초 뒤 무시한다. 끝 신호가 없으면 앱이 210초 뒤 스스로 푼다. 앱 조작이 꺼져 있거나 Chrome이 차단 목록에 있으면 무장하지 않는다.
- 찾기: 감시 중에만 0.3초마다 Chrome 창의 `AXSheet`를 본다. Chrome 156(한국어) 실측 구조는 sheet(AXDefaultButton 있음) → `AXApplicationAlertDialog` → 버튼 `설정에서 사용 중지 / 취소 / 허용`이다. 문구가 아니라 모양(알림 그룹, 버튼 정확히 3개 중 마지막, 기본 버튼 값이 있으면 그것과 같음. 창이 뒤에 있으면 기본 버튼 값이 비어 있음)으로 맞춰 언어와 무관하다. 페이지 안은 보지 않는다.
- 누르기: yes-dev(MIT) 실측을 따른다. 창이 뜬 뒤 0.65초 이내 입력은 Chrome이 버리므로 기다리고, AXPress 후 sheet가 남으면(Chrome 153+에서 AXPress가 성공을 돌려주고 허용하지 않는 경우) 버튼에 포커스를 주고 Space를 Chrome 프로세스에만 보낸다. 두 번째 AXPress는 허용 없이 창만 닫으므로 보내지 않는다. 그래도 남으면 실패 카드로 직접 누르라고 알린다.
- 설정(Hub > 설정 > 앱 조작 > Chrome 연결 자동 허용/거절): 끄기, 3·5·10초 뒤 허용(기본 5초), 바로 허용, 3·5·10초 뒤 거절. 거절은 Chrome 창의 가운데 버튼 `취소`를 누른다(버튼 순서 `설정에서 사용 중지 | 취소 | 허용`, 허용 바로 앞 버튼으로 찾는다). 거절 카운트다운 카드는 자동 거절 취소와 지금 거절만 보이고, `바로 허용` 체크는 없다. 누른 뒤 `Chrome 연결을 거절했어요`를 3초간 보인다. 거절된 명령은 Chrome에 연결하지 못하고 끝난다. 카운트다운 동안 화면 오른쪽 위에 Chrome 창과 별개인 카드(알람 카드 자리, 상태 알림 아래)를 띄운다. 카드에서 자동 허용 취소, 지금 허용, `다음부터 기다리지 않고 바로 허용`(설정을 바로 허용으로 바꿈)을 고를 수 있고, 사용자가 Chrome 창에서 직접 답하거나 명령이 끝나면 카드가 사라진다. 바로 허용이어도 누른 뒤 어떤 Pickle이 연결했는지 6초간 알린다. 취소하면 그 명령이 감시하는 동안 같은 창을 다시 누르지 않는다.
- 코드: `Picky/DeviceControl/PickyChromeAutoAllow.swift`(설정 값, AX 찾기·누르기, 상태 기계), `Picky/HUD/Toast/PickyHUDChromeAutoAllowPanel.swift`(카드), `agentd/src/cli/chrome-cli.ts`(`watchConsent`). 실측 한계: 구현 시점의 Chrome 156은 한 번 허용한 뒤 새 연결에도 창을 다시 띄우지 않아서 실제 창을 누르는 경로는 재현하지 못했다. 시안: `build/render-gallery/chrome-auto-allow/`(커밋하지 않음).

**2차 점검에서 막은 것 (2026-10-31).** 플래그는 이름을 정규화해서(대시, `=` 뒤, 대소문자, `-`/`_` 무시) `--outputFormat`, `--sessionId`, `--filePaths`를 모든 명령에서 거절한다. 앞의 둘은 탭 필터와 Picky의 데몬을 우회하고, 마지막은 경로 정책이 보지 못한 파일을 올린다. 엔진 CLI는 데몬이 없으면 스위치 없이 스스로 띄워서 다른 Chrome에서 "성공"할 수 있으므로, 명령 뒤에 `status`를 다시 읽어 Picky 것이 아닌 데몬이면 멈추고 답을 출력하지 않은 채 종료 코드 1로 끝낸다. 엔진이 연결 실패를 말하면 Picky의 안내(Chrome 144+, 원격 디버깅, 허용, Chrome이 꺼져 있으면 `picky device`로 열기)로 바꾼다. 데몬이 이번 호출에서 새로 시작됐다면 page id는 이전 데몬의 것이므로 id를 지정한 명령은 실행 전에 거절하고 `list_pages`를 안내한다. 탭 목록 필터는 엔진이 직접 내는 제목에서만 구간을 끝내서, 탭 제목에 `## ` 줄을 넣어 뒤쪽 탭을 통과시키는 길을 막았다(제목이 엔진의 다른 제목을 흉내 내는 경우는 알려진 한계). `authorize`만 있는 요청은 실행기에서 실행 상태 없이 바로 처리한다. 그래서 네이티브 실행이 돌고 있어도 `window_busy`가 되지 않고, 이전 실행의 `user_took_over`가 남지 않으며, 업로드 경로 거절은 차단 목록처럼 종료 코드 2다. `picky device`의 `open`은 Chromium 앱에도 허용한다(앱만 켠다). 다른 단계는 그대로 거절한다.

**`evaluate_script`.** 처음에는 로그인된 탭에서 임의의 JavaScript를 돌린다는 위험(보이지 않는 저장소와 토큰 읽기, 사용자 이름으로 요청 보내기, 프롬프트 인젝션의 피해 범위) 때문에 허용 목록에서 뺐다. 2026-10-31 사용자가 빼지 말라고 정해서 다시 넣었다. 페이지는 `--pageId` 플래그로 받는다(1.12.0에서 첫 위치 인자는 함수다). Picky는 실행 전에 묻지 않으며, 다른 명령과 같이 설정과 차단 목록만 확인한다. 응답에 탭 목록이 붙으면 그 페이지와 선택된 탭만 남긴다.

**남은 것.** 엔진은 Google이 관리한다. 새 버전에서 명령 이름이 바뀌면 허용 목록과 규칙을 함께 고친다(버전은 고정). 마스코트 비행은 Chrome 페이지에서는 하지 않는다. 대신 조작한 탭이 보이는 창에 8.11절의 표시가 붙는다.

**승인 단계 제거 (2026-10-31).** 사용자가 "승인 없이 에이전트가 다 알아서 하게 해라, 승인 단계는 불필요하다"고 정했다. 메인 에이전트, Pickle, Pi 터미널, 폰 요청 모두 Picky가 조작 전에 묻지 않고, 업로드도 묻지 않는다. 지운 것은 실행기의 `requireApproval`, 작업 허용(`PickyDeviceControlTaskGrants`), "묻지 않고 조작하기" 설정(`deviceControlAlwaysAllow`, 예전 설정 파일에 키가 남아 있어도 읽힌다), 승인 카드와 업로드 카드(`.operate`, `.upload` 종류), `allowTask`/`allowAlways` 답, 호출자 이름 문구, `authorize`의 `look` 필드다. 남긴 것은 모두 사용자의 설정이거나 에이전트 자신의 선택이다. (1) "앱 조작" 설정을 끄면 모든 실행이 `turned_off`로 거절된다. (2) 고정 차단 목록과 사용자 차단 목록은 `blocked_target`으로 거절한다. (3) 업로드 경로 정책(숨긴 경로, 키체인, 쿠키, 브라우저 프로필, Picky와 엔진 데이터, 폴더, 링크, 없는 파일)은 그대로 거절한다. (4) `confirm` 단계는 에이전트가 스스로 고르면 질문하고 답을 기다린다(폰 요청은 메인 에이전트의 질문으로). `authorize`는 이제 (1)~(3)만 확인하고 항상 `confirmed`로 답하며, 손쉬운 사용 권한이나 엔진이 필요 없다. 호출자의 `label`과 `turn`은 선로에 남아 있지만 앱은 더 이상 읽지 않는다.

**엔진 명령 전부 허용과 chrome-cdp 대체 (2026-10-31).** 승인이 없어지고 `evaluate_script`까지 열린 뒤에는 좁은 허용 목록이 지키는 것이 거의 없었다. 페이지 안에서는 `evaluate_script` 하나로 에뮬레이션이나 CSS 조회보다 많은 일을 할 수 있기 때문이다. 사용자는 raw CDP만 빼고 나머지를 모두 열라고 정했다.
- `CHROME_COMMANDS`는 고정한 엔진(1.12.0) CLI의 명령 57개 가운데 48개다. 빠진 9개(`LEFT_OUT_COMMANDS`)는 확장 5개와 PWA 4개인데, Chrome이 파이프로 띄운 브라우저에만 Extensions 도메인과 앱 설치를 허용해서 `--autoConnect`로 붙은 사용자 Chrome에서는 동작하지 않는다(엔진도 붙은 브라우저에서는 확장 범주를 끈다). 목록은 엔진에서 읽지 않고 적어 둔다. 엔진을 올리면 새 명령이 생기는데, 그 명령을 열지 뺄지 정하기 전까지 엔진 테스트가 실패한다.
- 데몬 스위치: `--performanceCrux=false`(성능 트레이스의 주소를 Google CrUX API로 보내지 않음), `--memoryDebugging=true`(힙 스냅샷), `--experimentalVision=true`(`click_at`), `--categoryExperimentalWebmcp=true`, `--categoryExperimentalThirdParty=false`, `--categoryExtensions=false`. 페이지가 내놓는 개발자 도구(3p)는 끈다(2026-11): 켜 두면 `list_pages`·`new_page` 등이 선택된 탭에서 스크립트로 이 도구를 찾는데, 그 탭에 alert가 떠 있으면 평가가 끝나지 않고 `list_pages`가 엔진의 전역 큐를 쥔 채 멈춰 `handle_dialog`까지 모든 명령이 60초 뒤 시간 초과가 됐다(본인인증 팝업에서 실제 발생, 헤드리스 Chrome으로 재현). 사용 통계 끄기와 `--redactNetworkHeaders`는 chrome-cdp와 같게 둔다. 엔진 기본값이 바뀌어도 도구가 사라지지 않게 모두 명시한다. 엔진의 `start` 파싱과 직렬화를 그대로 거친 결과가 Picky 데몬으로 인정되는지는 엔진 테스트가 확인한다(인정되지 않으면 명령마다 데몬을 다시 띄우고 page id를 거절하게 된다). 이전 스위치로 떠 있던 데몬은 첫 명령에서 한 번 바뀐다.
- `--output-format json`을 받는다. 엔진의 JSON 답(`pages`, `extensionPages`)도 글 답과 같은 규칙으로 거르고, 숨긴 수는 `pagesNotShown`에 남긴다. 목록을 읽지 못하면 탭을 하나도 내보내지 않는다. 계속 거절하는 플래그는 `--sessionId`(Picky 데몬 밖으로 보냄)와 `--filePaths`(업로드 경로 정책을 지나침) 둘이다.
- raw CDP는 넣지 않는다. 엔진에 그런 명령이 없어서 Picky가 Chrome에 두 번째 연결을 열어야 하는데, 이번 재설계에서 지운 `PickyDevToolsConnection`의 길(탭마다 허용 창, 끊기는 연결)이 돌아온다. 또 `Storage.getCookies`(모든 사이트의 httpOnly 세션 쿠키), `Network.clearBrowserCookies`(모든 사이트 로그아웃), `Browser.close`처럼 피해가 브라우저 전체로 번진다. 빠져서 못 하는 일은 httpOnly 쿠키와 origin 저장소 지우기, 엔진에 없는 CDP 메서드 부르기 정도다.
- Hub 카탈로그: chrome-cdp(Chrome DevTools)는 대시보드 추천 풀과 카탈로그 카드에서 빠졌다. `PickyPluginRecommendation.chromeCDP`가 번들 `picky-chrome`을 대체로 지정해서, 설치하지 않은 사용자에게는 보이지 않고 설치한 사용자에게는 지우라는 교체 추천이 뜬다. 에이전트 규칙과 `picky-chrome` 스킬은 Chrome 페이지에 다른 Chrome 스킬 대신 `picky chrome`을 쓰라고 한다. 다른 스킬은 raw CDP가 필요할 때만 쓴다.

**엔진 1.17.0 (2026-12-19).** 서드파티 업스트림 점검에 따라 1.16.0에서 올렸다. 엔진 CLI 명령 66개 중 `CHROME_COMMANDS`는 52개, `LEFT_OUT_COMMANDS`는 14개다.
- 라이선스가 Apache-2.0에서 BSD-3-Clause로 바뀌었다(`THIRD_PARTY_NOTICES.md`, `licenses/npm-packages.txt`).
- 새 명령 `performance_analyze_custom_track`(마지막 트레이스에서 `console.timeStamp`·`performance.measure`로 만든 사용자 트랙 분석)은 읽기만 하므로 `performance_analyze_insight`처럼 내놓는다.
- `screencast_start`에 생긴 `--browserWindow`(Chrome 159 이상에서 탭만이 아니라 브라우저 창 전체와 붙은 DevTools를 녹화)는 모든 명령에서 거절한다. 녹화에 탭 줄이 찍혀 사용자의 다른 탭 제목이 드러나므로, 응답의 탭 목록을 거르는 규칙과 맞지 않는다. 계속 거절하는 플래그는 `--sessionId`, `--filePaths`, `--browserWindow` 셋이다.
- `take_snapshot`의 `selector` 인자가 빠졌다. Picky는 쓰지 않았다.
- 탭 줄 끝 표기를 넉넉하게 읽는다. 1.17.0은 `[selected]` 뒤에 `isolatedContext=`와 `webauthn=`을 붙이고, 엔진 main(미릴리스, 2446cc7)은 Chrome이 내려 둔 탭에 `[selected] [unloaded]` 순서로 표기를 더한다. 예전 규칙으로는 선택된 탭이 내려 둔 탭일 때 목록에서 빠지고, Vault의 주소 읽기도 실패했다. 이제 주소 뒤의 대괄호 단어와 `이름=값`을 모두 표기로 본다(`engine.ts`의 `TAB_LINE_MARKS`, `SELECTED_TAB_LINE`). 표기에는 괄호가 들어가지 않으므로, 제목이 있는 줄에서는 엔진이 주소 뒤에 붙인 `)` 다음만 표기로 읽힌다. `data:` 주소처럼 공백이 든 주소 안의 `a=b`를 표기로 떼어 내지 않는다. 제목 없는 탭은 주소만 찍히므로 페이지가 표기 모양을 만들 수 있는데, 이 한계는 예전 규칙에도 있었다.
- 데몬 소켓 프로토콜, `daemon/utils.js`, `McpResponse.js`의 제목 자르기, `status`의 인자 표기는 그대로다. `console.table`과 포커스 흉내 끄기 패치는 같은 내용으로 `patches/chrome-devtools-mcp@1.17.0.patch`에 다시 만들었다.
- 확인: 엔진의 실제 CLI 표를 읽는 엔진 테스트, 임시 프로필 헤드리스 Chrome에서 도는 패치 통합 테스트, 탭 줄과 거절 플래그를 다루는 chrome-cli 테스트. 사용자 Chrome에서 `picky chrome`을 직접 돌려 보지는 않았다. 같은 날 VM의 실제 Chrome에서 돌린 결과는 바로 아래에 있다.

**VM의 실제 Chrome에서 확인 (1.17.0, 2026-12-19).** 사용자 Chrome을 건드리지 않도록 `scripts/vm-ui-gate`의 골든 VM 복제본(macOS 27.0)에 Google Chrome 159.0.8154.113을 설치했다. Chrome을 처음 띄우기 전에 `Local State`에 `devtools.remote_debugging.user-enabled: true`를 써 두면 원격 디버깅 토글이 켜진 채로 뜨고 `DevToolsActivePort`(9222)가 생긴다. Picky 앱 대신 실제 agentd 데몬(MockRuntime)과, `authorize`·`consent_watch`·`indicate`를 모두 `completed`로 답하는 대역 앱을 띄웠다. 그 위에서 이 체크아웃의 `picky chrome`(`src/cli.ts chrome`)이 번들 엔진을 Picky의 스위치와 세션 id로 띄워 `--autoConnect`로 Chrome에 붙었다. Vault 경로는 `createEngineVaultBrowser`를 같은 데몬 소켓에 직접 불렀다. 허용 창은 VNC로 눌렀다.
- 허용 창: Chrome 159는 새 연결마다(첫 연결, `picky chrome start`, `stop` 뒤 다음 명령) "Allow remote debugging?"을 다시 물었다. 창 가운데에 뜨는 대화상자이고 버튼은 `Turn off in settings | Cancel | Allow` 순서다. 뜰 때 키보드 포커스 링은 `Cancel`에 있다. 연결된 동안에는 "Chrome is being controlled by automated test software" 막대가 붙는다. 이 Chrome 159 창의 AX 구조와 자동 허용(`PickyChromeAutoAllow`)이 이 창을 찾는지는 손쉬운 사용 권한이 없는 SSH 셸이라 확인하지 못했다.
- 데몬: `status`의 버전과 `args`가 Picky 스위치와 맞아 다음 명령부터 같은 데몬을 다시 썼다. `start`는 탭을 주소·제목으로 짝지어 `Page ids changed: 1 -> 3, 2 -> 1, 4 -> 2.`를 알렸고 실제 탭과 맞았다.
- 탭 목록: 1.17.0의 실제 줄은 `2: F11 Smoke Page (file:///Users/admin/f11/page.html) [selected]`, 제목 없는 탭은 `1: about:blank`이고, JSON은 `{"pages":[{"id","url","title","selected"}],"webmcpTools":[]}`다. `list_pages`는 모든 탭을, `--query`는 맞는 탭을, `new_page`·`navigate_page`·`select_page`·`close_page`·`handle_dialog`는 그 탭과 선택된 탭만 남기고 나머지를 세어 알렸다. `new_page --background`로 연 탭도 엔진에서는 선택된 탭(`[selected]`)이 된다.
- 페이지 조작: `take_snapshot`(uid), `fill`(한글 값 포함), `click`, `press_key`, `type_text --submitKey Tab`, `evaluate_script --pageId`, `take_screenshot --filePath`, `navigate_page`(주소, 뒤로), `wait_for --text`가 모두 종료 코드 0이었고 다음 스냅샷에 결과가 보였다. 손대는 명령 뒤에는 대역 앱이 그 탭 제목으로 `indicate`를 받았다. CLI 호출 하나는 VM에서 1~5초(대부분 tsx 시작 시간)였다.
- 대화상자: alert·confirm·prompt를 여는 `click`은 `# Open dialog on page 2`와 종류·문구를 내고 0으로 끝났다. 대화상자가 떠 있는 동안 `list_pages`는 답하고 대화상자를 보여 줬으며, `take_snapshot`은 `Error: A dialog is open`으로 1, `wait_for --dialog`는 0이었다. `handle_dialog accept`, `dismiss`, `accept --promptText`의 결과가 페이지에 `confirm=false`, `prompt=picky`로 남았다.
- Vault 경로(`vault-browser.ts`): `pageUrl`은 구조화된 답(`pages[].url`)으로도, 구조화된 답을 지운 글 답(`## Pages` 줄)으로도 같은 주소를 읽었고, 없는 탭은 `That tab is not open.`이었다. 소켓으로 보낸 `fill`(아이디, 비밀번호), `click`, `pressEnter`, `take_screenshot`이 로그인 폼을 제출했고, 없는 uid의 `fill`은 엔진 문구 한 줄로 실패했다.
- 거절: `--browserWindow`와 `--sessionId`는 64, 없는 page id는 엔진의 `No page found`로 1이었다. 엔진은 `chrome://` 주소로 가는 `new_page`를 `Navigating to chrome: URLs is not allowed.`로 거절한다.
- 내려 둔(discarded) 탭: Chrome은 데몬이 붙어 있는 탭을 `chrome://discards`의 Urgent Discard로도 내려 두지 않았다(사유 `Tab is currently using DevTools`). `file:` 탭은 데몬을 멈춘 뒤에도 내려 두지 않았다(사유 `URL scheme is not http, https, chrome or data`). 데몬을 멈추고 http 탭을 내려 둔 뒤(Discard Count 1) 다시 연결하자, 그 탭은 이미 다시 불러온 상태(`loaded`)로 평범한 탭 줄로 보였다. `take_snapshot`과 `evaluate_script`는 새로 불러온 페이지를 바로 읽었고 Vault의 `pageUrl`도 주소를 읽었다. 다시 불러온 때가 재연결 순간인지 첫 명령 때인지는 가르지 못했다. 내려 둔 채로 엔진에 보이는 탭을 만들지 못해, 엔진 main의 `[unloaded]` 줄이 나올 상황은 재현하지 못했다.
- 고친 것: 탭 구역이 답의 끝에 오는 답(`new_page`, `close_page`, `handle_dialog`)에서 Picky가 거른 출력이 끝 줄바꿈을 잃어, 다음 출력이 같은 줄에 붙었다. `limitTabSections`가 구역 끝의 줄바꿈을 Picky가 더한 줄 뒤에 다시 붙인다.

**엔진 1.16.0.** 새 DevTools 명령 4개를 모두 제공한다. 엔진 CLI 명령 65개 중 `CHROME_COMMANDS`는 51개, `LEFT_OUT_COMMANDS`는 14개다.
- Chrome DevTools 창 열기(`open_devtools`), 댓글 조회(`get_devtools_comments`), 답변을 선택적으로 덧붙여 댓글 해결(`resolve_devtools_comment`), 요소나 네트워크 요청 강조(`reveal_in_devtools`)를 지원한다. 댓글과 강조는 Chrome 159 이상에서 해당 탭의 DevTools가 열려 있어야 한다. 페이지 자체의 개발자 도구(3p)와는 별개다.
- 엔진이 기본값인 댓글 켜기를 데몬 인자에 남기지 않으므로, 같은 인자를 쓰던 1.15.0을 재사용하지 않도록 `status`의 버전도 확인한다.
- 엔진 CLI가 데몬의 답을 기다리는 시간은 `--rpc-timeout`(기본 180초)이 정한다. 도구의 `--timeout`을 늘려도 RPC 대기 시간은 늘어나지 않는다.
- `console.table` 패치는 `patches/chrome-devtools-mcp@1.16.0.patch`로 옮겼다. 새 명령은 가짜 데몬과 탭으로 검증했고 실제 Chrome 159에서는 확인하지 않았다.

**엔진 1.15.0 (2026-12-04).** 주간 서드파티 검토(#12, #13)에 따라 1.12.0에서 올렸다.
- 엔진의 컴파일된 소스가 1.13.0에서 `build/src`에서 `out/Default/gen/src`로 옮겨졌다. 이 폴더 이름은 `engine.ts`의 `chromeEngineSourcePath` 한 곳에만 둔다. CLI 스크립트, `daemon/utils.js`, 테스트가 같이 쓴다.
- 새 명령은 4개다. `set_logpoints`(스크립트의 줄이 실행될 때마다 식을 콘솔에 찍음)는 내놓고, 탭을 바꾸는 명령으로 쳐서 창 표시도 붙인다. `mock_network`·`remove_network_mock`(탭에 남아 사이트 대신 응답하고 그동안 캐시를 끔)과 `configure_webauthn`(탭의 패스키 요청을 가상 인증기가 대신 답함)은 뺀다. 둘 다 테스트가 소유한 브라우저용이고, Picky는 사용자가 로그인한 브라우저에서 일하기 때문이다. `CHROME_COMMANDS`는 61개 가운데 47개, `LEFT_OUT_COMMANDS`는 14개다.
- 1.14.0부터 엔진 CLI가 꺼져 있던 범주를 PWA만 빼고 스스로 켠다. 그래서 데몬 스위치에 `--categoryNetworkMocks=false`, `--categoryWebauthn=false`를 더했다. 허용 목록이 막는 것에 더해 데몬에도 도구가 등록되지 않는다. 스위치가 바뀌었으므로 이전 스위치로 떠 있던 데몬은 첫 명령에서 한 번 바뀐다.
- 1.15.0부터 도구가 실패하면(`isError`) 엔진 CLI가 종료 코드 1로 끝난다(전에는 0). `picky chrome`은 엔진의 코드를 그대로 넘기므로, 사라진 uid나 예외를 던진 스크립트가 1로 끝나고 실패한 명령 뒤에는 창 표시를 하지 않는다. 연결 실패 문구(`Could not connect to Chrome`)가 도구 오류로 올 때도 이제 Picky의 안내로 바뀐다.
- 1.14.0부터 명령이 도는 동안 페이지가 낸 오류를 `## Console errors during this call` 아래에 붙인다. 탭 목록 뒤에 오므로 탭 구간을 끝내는 제목 목록(`ENGINE_HEADING`)에 더했다. 빠져 있으면 탭 줄로 읽혀 버려진다.
- 엔진 CLI가 데몬의 답을 기다리는 시간은 60초, 또는 명령의 `--timeout`에 60초를 더한 값이다(1.14.0). 시간 초과 안내의 "60초"를 빼고 "제때 답하지 않았다"로 바꿨다.
- 1.15.0에서 엔진의 클라이언트가 연결 전에 소켓과 그 폴더를 확인한다(현재 사용자 소유, 링크 아님, 폴더는 다른 사용자가 들어올 수 없음). 데몬 폴더가 공용 `/tmp` 아래에 있어서다. Vault가 값을 보내는 직접 연결(`engine-client.ts`)도 엔진의 같은 함수(`assertSecureSocketPath`)를 거치고, 통과하지 못하면 아무것도 보내지 않는다.
- `--backgroundNewPages`(새 탭을 기본으로 뒤에서 엶)와 `--idleTimeout`은 쓰지 않았다. 새 탭을 뒤에서 열지는 지금처럼 명령마다 `--background`로 고른다.
- `console.table` 패치는 같은 내용으로 `patches/chrome-devtools-mcp@1.15.0.patch`에 다시 만들었다.
- 확인: 엔진의 실제 CLI 표와 `start` 파싱을 거치는 엔진 테스트, 그리고 임시 프로필 헤드리스 Chrome 158에 별도 세션으로 띄운 실제 데몬에서 26개 항목(스위치 echo, 탭 목록과 제목 자르기, 스냅샷과 입력, `console.table` 패치, 실패 종료 코드, alert가 떠 있는 동안의 `list_pages`, logpoint, 꺼진 범주의 거절, 직접 소켓 연결의 `list_pages`·`press_key`·`take_screenshot`). 사용자 Chrome에 `--autoConnect`로 붙는 경로와 허용 창은 앱을 다시 띄워야 해서 확인하지 못했다.

## 8.11 조작 중인 창 표시 (2026-10-31)

계기: 승인 단계를 없앤 뒤에는 Chrome 조작이 화면에 전혀 드러나지 않았다(마스코트도 칩도 없었다). 계획 결정 6("보이지 않는 조작은 허용하지 않는다")과 맞지 않았다. 사용자는 마스코트 비행은 이번 단계에서 빼고, 조작 중인 창에 그 사실을 표시하라고 정했다. 승인한 시안(테두리와 이름표)은 아래 "모양"대로다. 실제 창에서 한 PoC의 도구와 측정 결과는 [`tools/window-indicator-poc/`](../tools/window-indicator-poc/README.md)에 있고, 아래 `PoC L1`~`L8`은 그 README의 단계 이름이다.

- **모양.** 창 둘레에 마스코트 파랑(`overlayCursorBlue`) 3pt 테두리를 두르고, 윗변 가운데에 이름표를 세운다. 이름표에는 조작 주체가 들어간다. 메인 에이전트면 저장된 표시 이름과 마스코트, Pickle이면 제목과 피클 글리프, 그 밖의 호출자(Pi·다른 에이전트·스크립트)는 "에이전트"와 터미널 아이콘이다(2026-11: 문구에서 Pi를 뺐다). 피클이 띄운 하위 에이전트처럼 Picky 세션 아래에서 돌지만 그 세션의 셸은 아닌 호출자는, CLI가 환경에서 읽은 부모 세션(물려받은 `PICKY_CLI_CONTEXT`의 `sessionId`, 없으면 피클 자식 데몬의 `PICKY_AGENTD_SESSION_ID`)을 `parentSessionId`로 실어 보낸다. 검증하지 않은 단서이므로 앱이 아는 세션일 때만 "<피클 제목> 하위 에이전트"(메인이면 "<메인 이름> 하위 에이전트")로 쓰고, 모르는 id면 중립 이름 "에이전트"를 그대로 둔다. 물려받은 바인딩이 다른 Pi 세션 것이어도 명령을 실패시키지 않는다(표시 전용이라서). 메인 에이전트가 subagent 도구로 띄운 하위 에이전트는 환경에 단서가 없어 "에이전트"로 보인다. 이름 뒤에 "조작 중"을 따로 붙여 조사 판별이 필요 없다. 화면 읽기 프로그램에는 감춘다. 무엇을 조작하는지는 커서 활동 칩이 이미 알린다.
- **창 순서.** 표시는 클릭이 통과하는 일반 레벨 패널이다. `order(.above, relativeTo:)`로 대상 창 바로 위에 끼운다. 대상을 덮은 창은 표시도 덮으므로, 가림은 window server가 처리한다. 대상 앱이 활성화되면 대상 창이 패널 위로 올라오므로(PoC L4), 앱 활성화 알림을 받을 때와 확인 주기 세 번에 한 번씩 다시 끼운다. 다시 끼우기가 2초 안에 다섯 번 넘게 실패하면(다른 Space) 2초 쉰다. 확인은 세 번째 틱마다(초당 3.3번쯤) 돌므로, 다섯 번째 실패는 약 1.5초 만에 온다.
- **배치.** 테두리는 창 바깥 2pt에 그린다. 화면 끝이나 메뉴 막대에 닿는 변만 창 안쪽 2.5pt로 옮긴다. 최대화하거나 타일로 붙인 창은 바깥이 화면 밖이라 보이지 않았기 때문이다(PoC L1). 이름표는 윗변 위에 세우고, 위에 자리가 없으면 창 안쪽으로 내려 건다. 위를 덮은 창이 지나가는 구간은 피해서, 보이는 가장 긴 구간의 가운데에 둔다. 그 구간이 80pt보다 짧으면 이름표 없이 테두리만 그린다. 위를 덮은 창 때문에 보이는 면적이 15% 미만이면 아무것도 그리지 않는다. 다 덮인 최대화 창에서 메뉴 막대 아래에 파란 선만 남았기 때문이다. 모서리 반경은 macOS 26 이후 표준 창의 16pt로 가정한다. 창 테두리를 직접 그리는 앱은 몇 pt 어긋날 수 있다.
- **메뉴 막대 아래의 패널 (2026-11-27 수정).** 패널은 창보다 사방으로 12pt 크다. 창이 메뉴 막대 바로 아래에 있으면 패널 위쪽이 메뉴 막대 밑으로 들어간다. macOS 27에서는 그런 패널이 화면에 올라오면 AppKit이 메뉴 막대 아래로 밀어냈고(`constrainFrameRect`), 패널 안에 그린 테두리와 이름표가 통째로 내려갔다. 0.23.6에서 위쪽 변이 31pt인 Chrome 창의 위 테두리가 43~45.5pt, 아래 테두리가 1004~1006.5pt에 그려졌다(11pt 아래). 기능 영상의 촬영 샷에서 사용자가 발견했다. 패널이 `constrainFrameRect`에서 받은 프레임을 그대로 돌려주게 고쳤고, 같은 창에서 위 테두리가 32~34.5pt, 아래 테두리가 993~995.5pt가 됐다(촬영 VM, 0.23.6에 이 수정만 얹은 빌드). 메뉴 막대 밑으로 들어간 부분은 메뉴 막대가 덮고, 그 변의 테두리는 위 배치 규칙대로 창 안쪽에 그려진다. SwiftUI의 안전 영역은 원인이 아니었다(같은 조건에서 inset 0). PoC L1은 최대화한 창의 바깥 테두리가 메뉴 막대 영역으로 나갔다고 적었으니 그때는 패널이 밀려나지 않았다. 무엇이 달라졌는지는 확인하지 않았다.
- **추적.** 창 위치는 `CGWindowListCopyWindowInfo`로 읽는다(권한 불필요). 평소에는 10Hz, 움직이는 동안에는 30Hz다. 타이머는 `.common` 모드에 걸어, Picky 자신의 메뉴나 드래그가 이벤트를 추적하는 동안에도 표시가 따라간다. 창이 움직이기 시작하면 표시를 숨기고, 150ms 동안 멈춰 있으면 다시 띄운다. 30Hz로 따라가면 20~40ms 늦어 끄는 동안 테두리가 뒤처졌고, AX 이동 알림은 실제 드래그 중 초당 열 번 남짓이라 대안이 못 됐다(PoC L7). 창이 목록에서 빠지거나 화면 밖이면(최소화, 닫힘, 다른 Space) 숨기고, 다시 보이면 그때 끼운다. 그래야 패널이 현재 Space에 붙는다. 전체 화면 창에는 끼우기가 통하지 않으므로, 모든 Space에 보이는 전체 화면 보조 패널로 바꿔 앞으로 올린다.
- **화면 공유.** 기본은 `sharingType = .none`이고, "녹화·화면 공유에 오버레이 표시" 설정을 켜면 `.readOnly`다(`PickyOverlayScreenRecordingPolicy`). 패널이 대상 창 전체를 덮어서, 공유를 켜 두면 스크린샷의 창 선택 모드가 대상 창 대신 이 투명 패널을 고른다(커서 오버레이와 같은 이유). Picky 자체 캡처에서도 빠진다(`PickyScreenCaptureExcludedWindow`).
- **picky device.** 입력이 나가기 직전(`beginInput`)에 그 창에 표시를 붙이고, 실행이 끝나면 걷는다. 보기만 하는 단계에는 붙이지 않는다. 메뉴가 앱의 키 창으로 다시 가면 표시도 그 창으로 옮긴다.
- **실행 표시와 시간 표시.** 한 창에 둘이 겹칠 수 있다(`picky device` 실행 중에 `picky chrome`이 같은 창을 조작). 둘은 따로 센다. 실행이 끝나면 실행 표시만 걷고, `picky chrome`의 남은 시간이 있으면 그 시간까지 둔다. 실행이 조작하는 동안 이름표에는 실행 호출자의 이름이 보이고, 시간 표시는 이름을 덮지 않는다.
- **picky chrome.** 탭을 조작하는 명령(`TAB_ACTION_COMMANDS`: 클릭, 입력, 이동, 스크립트, 에뮬레이션, 대화상자, 업로드 등)이 성공하면, CLI가 `list_pages --output-format json`으로 그 탭의 제목을 읽는다. 그다음 IR `indicate { app, title }` 단계를 보낸다. 앱은 그 앱의 창 가운데 제목이 탭 제목과 같거나 "탭 제목 - "로 시작하는 창을 찾는다. 찾으면 그 탭이 앞에 보이는 탭이므로 그 창에 4초 동안 표시를 붙이고, 명령이 올 때마다 연장한다. 제목이 맞는 창이 둘 이상이면 어느 창인지 알 수 없으므로 어느 쪽에도 표시하지 않고 "<앱> 조작 중" 칩만 띄운다. 못 찾으면 백그라운드 탭이므로 창에는 표시하지 않고 칩만 "Chrome 다른 탭에서 조작 중"으로 띄운다. 창 제목은 화면 기록 권한이 있으면 window server에서, 없으면 손쉬운 사용에서 읽는다. 둘 다 없으면 칩만 띄운다. 손쉬운 사용으로 읽을 때는 호출당 응답 대기를 0.25초로 줄이고 프로세스당 앞쪽 창 8개만 읽는다. 게다가 읽기 전체(프로세스를 합쳐)에 0.5초 예산을 두고 다 쓰면 남은 창은 읽지 않는다. 그래서 멈춘 브라우저가 메인 액터를 붙잡는 시간은 최대 예산에 호출 하나의 대기를 더한 정도다. `select_page`와 `close_page`는 표시 대상에서 일부러 뺐다. `select_page`는 뒤 명령이 쓸 탭을 고를 뿐이고(다음 조작 명령이 표시를 붙인다), `close_page`는 찾을 탭이 남지 않는다. 제목 조회(`list_pages`)와 `indicate` 요청은 각각 1초를 넘기면 포기하므로(`list_pages`는 보통 100ms 안에 답한다), 표시 때문에 명령의 답과 종료 코드가 바뀌거나 CLI가 최대 2초 넘게 붙잡히지 않는다. `indicate`는 `authorize`와 같은 길(설정, 차단 목록, 실행 상태 없음)로 처리하고, 거절되거나 실패해도 명령의 답과 종료 코드는 바뀌지 않는다.
- **긴 제목 (2026-11-28 수정).** 엔진은 `list_pages`의 제목이 UTF-16 50자를 넘으면 앞 47자(글자 묶음 단위)만 남기고 `...`를 붙인다(`McpResponse.js`의 `truncateTitle`). Chrome 창의 제목은 잘리지 않으므로, 잘린 제목은 어느 창과도 같지 않았다. 그래서 제목이 긴 페이지에서는 앞에 보이는 탭도 "다른 탭에서 조작 중"이 되고 테두리가 없었다(영어 포털의 59자 제목에서 드러남. 한글 제목은 글자 수가 적어 드러나지 않았다). 고친 것: CLI의 `tabTitle`이 `...`로 끝나고 남은 부분이 30자 이상인 제목을 잘린 것으로 보고, `...`를 뗀 앞부분과 `titleCut: true`를 `indicate`에 실어 보낸다. 앱은 `titleCut`이면 제목이 그 앞부분으로 **시작하는** 창을 찾는다. 실제로 `...`로 끝나는 긴 제목도 잘린 것으로 다뤄지는데, 같은 창을 찾으므로 문제가 없다. "Loading..." 같은 짧은 제목은 그대로 둔다(앞부분으로 삼으면 다른 탭과 맞을 수 있다). 엔진의 자르는 방식은 `engine-client.test.ts`의 버전 고정 테스트가 엔진을 올릴 때 다시 읽게 하고, `chrome-cli.test.ts`가 엔진의 자르기 함수(`utils/text.js`의 `truncateText`)를 직접 불러 확인한다. 한계: 앞 47자가 같은 탭끼리는 구분하지 못한다. 그런 창이 둘 이상이면 표시하지 않고, 조작한 탭이 뒤에 있는데 앞 47자가 같은 다른 탭이 어느 창의 앞에 있으면 그 창에 표시된다(사이트 이름이 긴 제목의 앞에 오는 사이트). 실제 앱 확인(2026-11-28, 촬영 VM, 수정이 든 서명 빌드): 59자 제목의 앞 탭에서 `picky chrome click` 뒤 테두리가 위 32~34.5pt, 아래 993~995.5pt, 왼쪽 677.5~680pt, 오른쪽 1916~1918.5pt에 그려졌고(짧은 제목과 같은 값) 칩은 "Google Chrome 조작 중"이었다. 같은 탭을 뒤에 두면 테두리 없이 "다른 탭에서 조작 중"이었다. 고치기 전 빌드는 같은 앞 탭에서 테두리가 없고 "다른 탭에서 조작 중"이었다.
- **줄인 창 제목과 소리 표시 (2026-12 수정).** window server가 주는 Chrome 창 제목(`kCGWindowName`)은 손쉬운 사용 제목과 다르다. 긴 제목은 가운데가 `…`로 줄고(`신청 현황 및 서비스 선택 > 임신 사전…> 민원서비스 > 공공보건포털 e보건소`, 80자쯤의 한글 제목), 소리가 나는 탭이 앞에 있으면 끝에 ` 🔊`이 붙고, ` - Chrome - <프로필>` 꼬리는 없다. 그래서 사용자가 보던 앞 탭도 "다른 탭에서 조작 중"이 되고 테두리가 없었다(e보건소 페이지와 재생 중인 YouTube에서 사용자가 발견). 고친 것: 매칭은 끝의 ` <이모지>` 하나를 뗄 제목도 함께 본다. 창 제목에 `…`가 있으면 앞부분과 뒷부분으로 나눠, 탭 제목이 앞부분으로 시작하고 뒷부분으로 끝나면 그 창으로 본다. 잘린 탭 제목(`titleCut`)은 끝을 모르므로 두 앞부분이 서로 맞으면 되는데, 창의 앞부분이 12자 미만이면 맞추지 않는다. 한계: 앞부분이 같고 가운데만 다른 탭은 구분하지 못한다(둘이 다 앞 탭이면 표시하지 않는다). 단위 테스트로만 확인했고, 실제 앱에서는 다시 띄운 뒤 확인한다.
- **페이지 안 신호를 쓰지 않는 이유.** PoC는 처음에 `evaluate_script`로 `screenX/outerWidth/visibilityState`를 읽어 창을 찾았다. 그런데 엔진이 탭을 다룰 때 포커스를 흉내 내서(`emulateFocus`), 뒤에 있는 탭도 `visible`이고 `requestAnimationFrame`이 돈다. 한 번 보였던 탭은 `outerWidth`도 창 크기 그대로다(PoC L8). 게다가 `evaluate_script`는 실행 중에 새로 뜬 대화상자를 기본값으로 수락한다(`dialogAction` 기본 `accept`). 그래서 명령과 함께 돌리면 클릭이 띄운 확인 창을 대신 누를 수 있다. `list_pages`는 읽기 전용이라 이 위험이 없다. 같은 창에 제목이 같은 탭이 둘이면 잘못 짚을 수 있다(알려진 한계). 제목이 같은 탭이 서로 다른 두 창에 앞탭으로 있으면 어느 쪽에도 표시하지 않는다.
- **칩.** `picky chrome` 명령 뒤에는 커서 활동 칩도 4초 동안 띄운다. 앞 탭이면 "<앱> 조작 중"(단계 수 없음), 백그라운드 탭이면 "<앱> 다른 탭에서 조작 중"이다. 네이티브 실행이 돌고 있으면 그 실행의 칩을 덮지 않는다.
- **비용.** 창 하나 읽기 약 0.2ms, 순서 확인 약 0.4ms(PoC 실측)다. 평소 10Hz에서 CPU 1% 미만이다. 추적을 메인 액터에서 하는 이유도 이 측정이다. window server 읽기 한 번이 0.2~0.4ms라 표시 하나당 10Hz에서 메인 스레드의 0.4% 남짓이고, `docs/swift-concurrency.md`는 옮기기 전에 먼저 재라고 하므로 옮기지 않았다. `picky chrome` 조작 명령은 `list_pages` 한 번과 `indicate` 왕복 한 번만큼 늦게 끝난다.
- **남은 것.** Stage Manager에서는 확인하지 않았다. 두 화면에 걸친 창은 디스플레이별 Space 설정상 한 화면에만 표시될 수 있다. 전체 화면에서는 이름표가 앱 위쪽 내용을 조금 가린다(클릭은 통과).

## 8.12 호출 사이에도 이어지는 표시 (2026-11-01)

계기: 메인 에이전트와 Pickle은 처음 하는 조작이라 한 단계씩 따로 부르는 경우가 많다. 그런데 실행이 끝날 때마다 테두리를 걷고, 마스코트를 커서로 돌려보내고, 칩도 지웠다. 모델이 다음 명령을 쓰는 몇 초 동안 화면에 아무 표시가 없다가 다음 호출에서 다시 켜졌고, 마스코트는 매번 커서에서 다시 날아왔다. 같은 8단계를 묶어 보낸 실행(13.0초)과 따로 보낸 실행(13.6초)의 속도 차이는 작았지만, 따로 보내면 웹 창으로 넘어가는 단계의 비행이 0.5초에서 1.6초로 늘었다. 사용자는 SwiftUI 시안(`build/render-gallery/device-control-continuity/`)을 보고 아래 다섯 가지를 정했다.

1. **표시 유지.** 실행이 `completed`로 끝나고 입력을 보낸 창이 있으면, 그 호출자의 표시를 대기 모양으로 남긴다. 호출자는 세션 id로 구분하고, 세션이 없는 호출자(터미널, 스크립트)는 하나로 묶고, 부모 세션 단서가 있는 하위 에이전트는 부모 세션과 같이 묶는다(부모의 턴이 끝나면 함께 걷힌다). 같은 호출자의 다음 실행이 오면 그대로 실행 모양으로 돌아간다. 다음 경우에는 바로 걷는다.
   - 그 세션의 턴이 끝났다. 데몬은 기기 제어를 부른 세션만 기억했다가 턴이 끝나면(메인은 `mainTurnEnded`, Pickle은 `completed`·`failed`·`cancelled`·`waiting_for_input`·`blocked` 상태) `deviceControlTurnEnded { sessionId }`를 앱에 한 번 보낸다. 턴이 취소돼도 보낸다(`cancelSession`). desktop 전용 이벤트다.
   - 사용자가 그 창을 직접 클릭하거나 그 앱에 키를 쳤다(실행 중 개입 감지와 같은 규칙, `PickyDeviceControlInterventionMonitor.watchWindows`).
   - 다른 호출자가 실행을 시작했다.
   - 실행이 멈췄거나(`stopped`) 취소됐다. 이때는 처음부터 기다리지 않는다.
   - 12초가 지났다(`waitLimit`). 세션이 없는 호출자는 턴 신호가 없어서 이 상한과 사용자 입력으로만 끝난다.
2. **대기 모양.** 테두리는 2pt 점선, 55% 불투명도, 글로우 없음이다. 이름표는 흰 바탕 외곽선에 파란 글씨로 `<이름> 다음 동작 준비 중`이다. 칩은 `<앱> 다음 동작 준비 중`이다.
3. **마스코트.** 마지막 요소 옆, 착지 자리(링 오른쪽 아래)에서 대각선으로 20pt 더 떨어진 자리(`waitingAnchor`)로 옮겨 머문다. 착지 자리에 그대로 두면 바로 아래 오른쪽 컨트롤, 흔히 다음 대상을 가렸다(시안에서 발견). `key`와 `menu`처럼 요소가 없던 단계 뒤에는 착지한 자리에 남는다. 머무는 동안에는 포인터 출처가 `deviceControlWaiting`이라 리듀서가 다른 포인터(에이전트 가리키기, 주석 방문, 눌러서 말하기의 포인터 취소)에 마스코트를 내준다. 실행 중의 `deviceControl` 출처는 지금처럼 아무에게도 내주지 않는다.
4. **짧은 비행.** 다른 비행은 `거리/800`초에 최소 0.35초이고, 기기 제어 비행은 최소값을 0.2초로 낮췄다(`PickyPointerMotionPolicy.flightDuration`). 같은 창 안에서 옆 칸으로 옮기는 동작이 대부분이라, 이전에는 비행과 누르기가 단계마다 0.5초로 거의 고정이었다. 2026-12-16부터 기기 제어 비행의 빠르기와 입력이 기다리는 시간은 동작 속도를 따른다(8.9).
5. **묶어서 보내기.** 메인 상시 규칙과 `picky-device` 스킬에, 처음 하는 조작이라도 짐작할 수 있는 단계는 묶고 화면에 달린 지점에는 `wait_for`나 `expect`를 끼우라고 적었다. 확인이 실패하면 그 자리에서 멈추고 창 상태를 돌려주므로 더 보내서 잃는 것이 없다.

**단계 수를 보이지 않는다.** 칩의 `n/m`을 뺐다. 따로 부르면 매번 `1/1`이 되고, 묶어 보내도 몇 번째 단계인지는 사용자가 무엇이 일어나는지 아는 데 도움이 되지 않았다. 칩은 앱 이름과 상태만 말한다.

**확인하지 않은 것.** 대기 모양과 마스코트 이동은 단위 테스트와 정적 시안으로만 확인했다. 실제 앱에서 턴이 끝나는 순간 표시가 걷히는지, 12초가 적당한지는 앱을 다시 띄운 뒤 실사용으로 확인한다.


## 8.13 앱의 보조 창과 파일 선택 창 (2026-12-16)

계기: 메인 에이전트가 텔레그램(`ru.keepcoder.Telegram`, 샌드박스 앱)의 저장한 메시지에 `~/Downloads`의 파일을 첨부하려다 끝내지 못했다. 첨부 메뉴는 대화 창 트리에 없는 별도 창이라 스냅샷과 창 없는 선택자가 찾지 못했고, 메뉴를 연 클릭은 대화 창에 변화가 없어 `suspected_noop`이 되어 다시 누르면 메뉴가 닫혔다. Open 패널에서는 행 클릭, 포인터 더블클릭, 키 입력(`cmd+shift+g`)이 모두 패널에 닿지 않았고, 폴더를 연 채 Open을 눌러 폴더 전체가 첨부될 뻔했다. 알림이 키보드를 잡은 동안의 거절 문구와 hover 거절 문구에는 엔진 용어(`get_window_state`, `delivery_mode:"foreground"`)가 그대로 나왔다.

**원인(격리 VM에서 확인).** 사용자 Mac을 방해하지 않도록 `picky-ui-golden`을 복제한 VM에서 샌드박스 테스트 앱(`tools/ax-control-poc/panel-probe-app.swift`)으로 재현했다.
- 앱이 연 팝업은 자기 창(레벨 101)이고 `list_windows`에는 나오지만 기본 창 선택은 주 창만 골랐다. 진짜 `NSMenu`의 창은 트리가 비어 있고 항목은 메뉴를 연 컨트롤 아래, 주 창 트리에 있다.
- 앱 모달 알림은 레벨 8로 보일 때도, 제목 없는 일반 레벨 창으로 보일 때도 있었다(앱이 뒤에 있을 때 0).
- 메뉴나 모달 알림을 여는 누르기에는 앱이 제때 답하지 못해 엔진이 `-25204`(`kAXErrorCannotComplete`)로 실패를 알린다. 누르기는 들어갔다.
- 샌드박스 앱의 Open 패널은 패널 서비스 프로세스가 그리고, 앱 창(시트 창)에는 원격 손쉬운 사용 트리만 붙는다. 앱 pid로 보낸 키는 패널에 닿지 않고, 서비스 창에는 손쉬운 사용 표면이 없어 엔진이 백그라운드 입력을 거절한다(`off_space_or_ax_unresolved`). 파일 행의 `AXOpen`은 그 항목을 선택으로 확정하고 패널을 닫는다. 폴더도 마찬가지라 폴더로 들어가는 수단이 아니다.
- 대신 선택 속성 쓰기는 백그라운드에서 통한다. 사이드바 행의 `AXSelected`, 컬럼 보기 목록의 `AXSelectedChildren`, 목록 보기 행의 `AXDisclosing`·`AXSelectedRows`, 그리고 `OKButton`의 `AXPress`다. 아이콘 보기는 View 메뉴 항목(식별자 `cmdViewAsColumns:`, 제목은 언어마다 다름)으로 컬럼 보기로 바꾼다. 원격 패널은 성공한 쓰기에도 `-25205`를 돌려줄 때가 있어 답 대신 다시 읽어 확인한다. 샌드박스가 아닌 앱의 패널도 같은 구조였다(macOS 27).

**바꾼 것.**
- **보조 창.** 창을 지정하지 않은 스냅샷은 주 창 아래에 앱의 팝업·메뉴·알림을 각자의 머리줄(`window <id> menu|dialog|panel|popup`)과 ref로 보여 주고, 다른 일반 창을 한 줄로 이름 댄다. 보조 창은 화면에 있는 같은 앱의 창 가운데 레벨이 0보다 크고 1000보다 작은 것(메뉴 막대 레벨 24·25 제외), 그리고 주 창보다 앞에 있는 제목 없는 일반 레벨 창이다(`PickyDeviceControlAppWindows`). 주 창 트리가 이미 메뉴 항목을 보여 주는 `NSMenu` 창은 한 번만 보인다. 창 없는 선택자는 보조 창을 먼저 찾고 없으면 주 창에서 찾는다.
- **보조 창의 변화도 변화다.** 입력을 보내기 직전과 판정할 때 앱의 보조 창 목록을 비교해, 새로 열렸으면 `changed`로 판정하고 그 창을 결과에 붙인다. 닫혔어도 `changed`다. `-25204`는 거절이 아니라 보낸 입력으로 보고 같은 판정을 거친다.
- **`choose_file` 단계.** `app`, `files`(한 폴더의 절대 경로 1~10개), `timeoutMs?`(패널이 뜨기를 기다리는 시간). Picky가 패널을 직접 손쉬운 사용으로 걷는다(`PickyDeviceControlOpenPanel`): 검색어를 지우고, 파일을 담은 가장 깊은 사이드바 장소(시동 디스크, 홈, 데스크탑, 문서, 다운로드, 응용 프로그램)를 고르고, 컬럼 보기나 목록 보기에서 폴더를 따라가 파일을 고르고 Open을 누른 뒤 패널이 닫혔는지 본다. 이름은 실제 이름을 먼저 찾고, 없을 때만 Finder 표시 이름(확장자 숨김, 현지화 폴더 이름)으로 찾되 그 이름을 보이는 항목이 하나일 때만 받는다. 둘 이상이면 고르지 않고 `needs_takeover`로 멈춘다(`notes.md`를 폴더 `notes`로 고르지 않도록). 유니코드 조합형으로 맞춘다(한글 파일 이름은 파일 시스템에서 분해형으로 온다). Open은 고른 선택이 패널에 실제로 보일 때만 누른다(다시 읽어 확인하고, 안 보이면 한 번 더 준다). 선택이 빠진 채 누르면 지나온 폴더가 첨부되기 때문이다. 폴더가 아무것도 보여 주지 않은 채 기다림(폴더마다 6초)이 끝나면 `missing`이 아니라 아직 불러오는 중이라고 답한다. `window`를 주면 그 창에 붙은 패널만 쓰고(창 자신이거나 창 위쪽에 매달린 시트), 주지 않았는데 패널이 둘 이상이면 고르지 않는다. 패널 걷기는 몇 초 걸리며 여러 입력을 보내므로, 그동안 메인 액터가 사용자 개입과 취소를 보고 걷기를 멈춘다. 손쉬운 사용 요소마다 1초 메시지 제한 시간을 건다. 경로는 업로드와 같은 정책으로 거른다(숨김 경로, 키 저장소, 브라우저 프로필, Picky 데이터). 숨김 폴더를 지나는 경로는 패널이 보여 주지 않아 `missing`으로 끝난다. 손쉬운 사용 호출이 앱을 기다리며 막힐 수 있어 메인 액터 밖에서 돈다.
- **경로 검사.** 업로드 경로 정책이 파일 종류를 `FileManager.attributesOfItem` 대신 `lstat`으로 읽는다. 앞의 것은 확장 속성까지 읽어 다운로드·문서·데스크탑 폴더에서 macOS의 폴더 접근 질문을 띄우고 답이 올 때까지 메인 스레드를 붙잡았다(VM에서 10분). `lstat`은 묻지 않았다.
- **엔진 문구.** 엔진의 거절 문구를 CLI 말로 바꾼다(`PickyDeviceControlEngineWording`). `window_not_key`는 키보드를 잡은 창 id를 대고 그 창을 결과에 보여 주며, 팝업이 가린 지점은 그 팝업 id를 댄다. 그 밖의 문구도 엔진 도구 이름을 CLI 단계 이름으로 바꾸고 포그라운드 전달 권유를 지운다. 전달 방식은 에이전트가 고르는 것이 아니라, 사용자가 자리를 비웠을 때 실행기가 정한다(8.5.6).
- **hover 제거.** 엔진은 Picky가 끈 자기 오버레이에서만 포인터를 움직여 `pointer`의 `hover`는 늘 거절됐다. IR에서 뺐고, 앱은 옛 요청에 할 일을 알려 준다. 포인터 아래에서만 보이는 행의 컨트롤은 `click`의 `action: "show_alternate_ui"`로 보인다.

**확인.** 단위 테스트(`PickyDeviceControlAppWindowsTests`, `PickyDeviceControlOpenPanelTests`)와 VM 라이브 테스트(`PickyDeviceControlLiveTests.attachesAFileThroughAPopupMenuAndAnOpenPanelThroughARealDaemon`: 첨부 메뉴 열기 `changed`, 창 없이 File 누르기, `choose_file` `confirmed` 0.85초, 알림 열기와 OK). 패널 걷기는 컬럼·목록·아이콘 보기, 중첩 폴더, 여러 파일, 시동 디스크에서 시작하는 경로, 없는 파일, 숨김 경로(`/private/etc`)를 VM에서 따로 돌렸다. 실제 텔레그램과 사용자 Mac의 앱에서는 확인하지 않았다(실제 대화에 보내지 않기 위해서).
