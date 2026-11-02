# 받은함 (Inbox) 기획서

- 버전: 0.1 (초안)
- 작성일: 2026-11-02 (KST)
- 상태: 기획. 구현하지 않았다.
- 코드 조사 기준: Picky `84cd53103`

이 문서는 기획이다. 구현, 앱 재실행, 배포를 요청하지 않는다. 구현은 사용자가 따로 요청할 때 아래 결정과 단계를 따른다.

## 1. 왜 필요한가

크론 잡이나 오래 도는 Pickle이 사용자에게 무언가를 남기고 싶을 때, 지금은 남길 곳이 마땅치 않다.

- 완료 알림(macOS 배너, 메인 에이전트 전달)은 그 순간에만 보인다. 놓치면 어느 Pickle이었는지 찾아야 한다.
- 알람(`picky alarm-add`)은 정해진 시각에 짧은 한 줄을 띄우는 기능이다. 결과 본문을 담을 수 없고, 닫으면 사라진다.
- Slack DM, Gmail 같은 외부 채널로 보내려면 MCP나 연동을 따로 설정해야 하고, 로컬 작업 결과가 외부 서비스로 나간다.

받은함은 Picky 안에 남는 메시지 목록이다. 메인 Picky, Picky의 Task, Pickle, 크론 잡, 외부 스크립트가 `picky inbox-add` 한 가지 방법으로 넣고, 사용자는 원할 때 열어 본다. 데이터는 Mac에만 저장한다.

## 2. 확정한 결정

| 항목 | 결정 |
| --- | --- |
| 이름 | 받은함 (영어 Inbox). "알림함"은 기존 "알람"과, "메시지함"은 대화 메시지와 헷갈린다. |
| 넣는 주체 | 메인 Picky, Task, Pickle, 크론 잡, 외부 스크립트. 에이전트는 3절 기준에 맞는다고 스스로 판단하면 넣는다. 사용자 요청이 없어도 된다. |
| 화면 밖 표시 | 메뉴바 Picky 아이콘의 오른쪽 아래에 안 읽은 개수를 숫자 배지로 표시한다(4.4). |
| 완료 알림과의 관계 | 분리한다. Pickle 완료는 받은함에 자동으로 들어가지 않는다. `completion-router.ts`는 받은함을 모른다. |
| 저장 위치 | Host가 유일한 writer다(4.2). primary가 다시 뜨는 동안에도 무인 작업의 실패가 들어와야 하고, 쓰는 쪽(primary, child, Task, 외부)과 읽는 쪽(앱, PWA, CLI)이 모두 Host를 거친다. |
| 저장 형식 | Host가 소유하는 SQLite 파일 `Host/picky.db`에 받은함과 알람을 넣는다. 알람은 primary에서 Host로 먼저 옮긴다(4.2). 메모리, 크론 잡 정의, 설정은 넣지 않는다. |
| 넣는 수단 | 메인 Picky와 Pickle은 `inbox_post` 도구, Task는 결과 보고의 표시, 스크립트는 CLI(4.5). |
| 출처 검증 | 출처는 실행 환경이 발급한 `PICKY_CLI_CONTEXT`로만 믿는다. 세션 출처는 그 세션을 가진 daemon이 검증해 Host로 넘기고, 증명이 없는 호출은 외부(`cli`) 출처다(4.3). |
| 진행 방식 | 이 문서로 먼저 합의하고, 구현은 별도 요청으로 한다. |

## 3. 무엇을 넣고 무엇을 넣지 않나

받은함이 쓸모 있으려면 조용해야 한다. 열 때마다 "작업이 끝났습니다"가 스무 개 있으면 사용자는 곧 열지 않게 된다.

**넣는 것**

- 사용자가 나중에 판단하거나 행동해야 하는 것: 승인이 필요한 변경, 선택지가 있는 결정, 사용자만 할 수 있는 작업(로그인, 결제, 외부 회신)
- 무인 작업의 실패나 이상 징후: 크론 잡이 실패했다, 모니터링 결과가 평소와 다르다
- 사용자가 "결과를 남겨 줘", "나중에 볼게"라고 한 결과물
- 외부 스크립트가 명시적으로 보낸 메시지 (CLI를 직접 부른 것 자체가 의도 표시다)

**넣지 않는 것**

- 성공적으로 끝났다는 사실만 있는 완료 보고. 이건 완료 알림의 몫이다.
- 사용자가 지금 보고 있는 대화에서 이미 답한 내용
- 진행 상황 중계 ("50% 진행", "파일 3개 수정 중")
- 같은 내용의 반복. 4절의 `--key`로 기존 항목을 갱신한다.

이 기준은 `inbox_post` 도구 설명에 담아 메인 Picky와 Pickle이 같은 글을 보게 한다(4.5). 판단은 모델이 하지만, 넘쳤을 때 막는 장치는 Host가 가진다(5절).

## 4. 동작

### 4.1 CLI

```text
picky inbox-add <title> [--body <text> | --body-file <path> | --body -]
                        [--source <label>] [--key <dedupe key>]
                        [--important] [--json]
picky inbox-list [--unread] [--json]
picky inbox-read <id>
picky inbox-remove <id>
```

예시:

```bash
# 크론 스크립트에서
picky inbox-add "야간 빌드 실패" --source cron:nightly-build --key nightly-build \
  --important --body-file build/failure-summary.md

# Pickle 안에서
picky inbox-add "PR #812 머지 전에 확인할 것 2개" --body - <<'EOF'
- 마이그레이션이 운영 DB 락을 30초 이상 잡을 수 있음
- feature flag 기본값을 켤지 결정 필요
EOF
```

- `title`은 목록 한 줄에 보이는 문장이다. 상한 120자.
- `body`는 markdown이다. 상한 16KB. 더 큰 결과물은 파일로 남기고 경로를 본문에 적는다.
- `--source`는 사람이 읽는 출처 라벨이다. Pickle이나 메인 에이전트가 부르면 daemon이 세션을 알아서 붙이고(4.3), 외부 스크립트는 직접 적는다.
- `--key`가 같은 항목이 이미 있으면 새로 만들지 않고 제목·본문·시각을 바꾸고 안 읽음으로 되돌린다.
- `--important`는 macOS 배너를 띄운다(4.4). 없으면 조용히 쌓인다.

### 4.2 저장

알람(`agentd/src/features/alarms/`)과 같은 모양으로 만든다.

- Host 서비스로 둔다. 독 레이아웃(`agentd/src/host/dock-layout-*.ts`)처럼 순수 정책, 저장소, 프로토콜 파일로 나눈다. Pi SDK는 쓰지 않는다.
- Host만 `<app support>/Host/picky.db`(SQLite, `node:sqlite`)를 열고 쓴다. daemon과 앱은 프로토콜로만 바꾼다. 알람을 먼저 primary의 `Core/alarms.json`에서 이 DB로 옮기고(기존 파일은 첫 실행 때 한 번 가져온다), 받은함은 같은 저장 방식을 따른다.
- 이 DB에 넣는 기준: 쓰는 쪽이 Host 하나이고, 목록이 계속 늘어나며, 조회가 필요한 데이터. 메모리(Memory Layer가 `~/.pi/agent/memory`에 쓴다), 크론 잡 정의(외부 cron 확장이 `~/.pi/agent/cron/jobs.json`을 자기 잠금으로 쓴다), 설정(앱·primary·Host 실행 설정으로 쓰는 쪽이 나뉜다)은 넣지 않는다.
- 번들 Node 24.18.1의 `node:sqlite`는 v24.15.0부터 release candidate다(<https://nodejs.org/docs/latest-v24.x/api/sqlite.html>). API가 동기라서 Host 이벤트 루프를 막지 않게 한 번에 읽는 양을 작게 유지하고, 무거운 조회가 생기면 worker thread로 뺀다. WAL 모드와 스키마 버전 테이블을 둔다.
- 항목 필드: `id`, `title`, `body`, `source { kind: "main" | "task" | "pickle" | "cron" | "cli", label?, sessionId?, taskId?, cronJobId? }`, `key?`, `important`, `createdAt`, `updatedAt`, `readAt?`
- 상한 500개. 넘치면 읽은 항목 중 오래된 것부터 지운다. 읽은 항목은 30일 뒤 지운다. 안 읽은 항목은 자동으로 지우지 않는다.
- 프로토콜: 명령 `addInboxItem`, `listInboxItems`, `getInboxItem`, `markInboxItemRead`, `removeInboxItem`, 이벤트 `inboxUpdated`, `inboxCommandResult`. `inboxUpdated`는 본문 없는 요약(제목, 출처, 시각, 읽음, 중요)만 담는다. 500개에 본문 16KB면 전체 목록이 최대 8MB라, 본문은 `getInboxItem`으로 열 때 가져온다. desktop-only로 막지 않아 PWA도 같은 목록과 읽음 상태를 쓴다. 메뉴바·사이드바 숫자는 앱이 요약에서 계산하고 따로 저장하지 않는다. Swift 쪽은 `Picky/Protocol/`에 대응 모델을 둔다.

### 4.3 출처 연결

출처를 호출자가 스스로 적게 하면 아무 Pickle이나 "Picky"라고 적어 넣을 수 있다. 그래서 출처는 Picky 실행 환경이 세션에 발급하는 `PICKY_CLI_CONTEXT`로만 정한다. CLI는 이미 `readOptionalCliCallerContext`(`agentd/src/cli/caller-context.ts`)로 "세션 안이면 검증한다, 없으면 외부 호출자다"를 구분한다. 이 증명은 그 세션을 가진 daemon만 검증할 수 있으므로 흐름은 다음과 같다.

```mermaid
flowchart LR
  cli[picky inbox-add] --> host[Host]
  host -->|callerContext 있음| owner[세션 주인 daemon<br/>primary 또는 child]
  owner -->|검증한 출처를 붙여| host
  host -->|callerContext 없음<br/>cli 출처로 기록| store[(받은함)]
  host --> store
```

- 증명이 있으면 Host가 명령을 세션 주인에게 보낸다(`agentd/src/host/command-routing.ts`의 caller 세션 규칙). 주인 daemon이 증명을 검증하고, `main` 또는 `pickle` 출처와 세션 id를 붙여 Host로 넘긴다. Pickle 완료가 `completion-links.ts`로 Host에 가는 것과 같은 모양이다.
- 증명이 있는데 검증에 실패하면 받지 않는다. 증명 없이 들어온 호출은 `cli` 출처로 기록한다. 외부 호출의 `--source` 라벨은 호출자가 적은 이름이라 화면에서도 "명령줄 · 이름"으로만 보인다.
- 메인 에이전트는 기존 `--from-main`처럼 증명의 세션이 메인 세션일 때만 `main`이 된다. 표시 이름은 사용자가 저장한 메인 에이전트 이름이다(기본값 Picky).
- 크론 잡은 실행된 세션의 증명을 따른다. `--scope session` 잡은 그 세션의 출처가 되고, Picky 밖의 Pi 프로세스에서 돈 잡은 외부 출처다.

Task는 메인 Picky가 백그라운드로 돌리는 작업이다(`agentd/src/application/main-task-service.ts`, RPC worker). worker 환경은 `PICKY_`로 시작하는 변수를 모두 지운다(`agentd/src/runtime/task/picky-task-runtime.ts`의 `taskWorkerEnvironment`). 그래서 worker가 CLI를 직접 부르면 외부 호출자로 보인다. 격리를 풀지 않고 Task는 결과 보고에 "받은함에 남기기"를 표시하고, primary의 Task 서비스가 `task` 출처와 Task id를 붙여 대신 넣는 쪽을 권한다. 이 방식이면 넣을지를 메인 Picky가 한 번 더 거른다. 받은함의 "대화에서 보기"는 메인 대화의 그 Task 블록으로 이동한다. worker의 Pi 프로세스에 `picky-cli-context` 확장이 실제로 실리는지는 구현 전에 확인한다.

### 4.4 화면

- Hub 사이드바의 "대화" 아래에 받은함 페이지를 둔다. 왼쪽 목록(안 읽음 점과 굵은 제목, 출처, 시각), 오른쪽 본문(markdown)과 버튼(원본 열기, 안 읽음으로 표시, 삭제).
- 원본 열기 버튼은 출처를 따른다. 메인 Picky는 "대화 열기", Task는 "대화에서 보기", Pickle은 "Pickle 열기", 크론은 "예약 작업 열기". 외부 스크립트 항목은 돌아갈 곳이 없어 버튼이 없다.
- 삭제는 테두리 없는 보조 텍스트 버튼으로 둔다. 받은함 항목은 다시 만들 수 없는 기록이 아니라 알림이므로 확인 대화상자도 두지 않는다.
- 메뉴바 아이콘: 안 읽은 항목이 있으면 `PickyStatusBarIcon` 오른쪽 아래에 숫자 배지를 붙인다. 10개 이상은 `9+`. 로고는 18pt 그대로 두고 배지가 모서리에 5pt 걸쳐 바깥으로 나가므로, 배지가 있는 동안만 상태 항목 폭이 늘어난다. 배지는 로고 둘레를 1.5pt 도려내고 숫자를 뚫은 단색 template 이미지라, 밝은 메뉴바·어두운 메뉴바·배경 색이 비치는 메뉴바 모두 macOS가 칠한다. 접근성 라벨에 "안 읽은 메시지 N개"를 더한다.
- Hub 사이드바의 받은함 행에도 같은 숫자를 Action Blue 배지로 보여 준다. 소리와 음성은 없다.
- `important` 항목만 macOS 배너를 띄운다. 배너를 누르면 받은함 페이지의 그 항목이 열린다.
- 문구는 `design/UX_WRITING.md`와 `picky-ux-writing` 스킬로 확정한다. 이 문서의 화면 문구는 자리표시다.

### 4.5 에이전트가 넣는 방법

| 누가 | 수단 | 출처를 아는 방법 |
| --- | --- | --- |
| 메인 Picky | `inbox_post` 도구 | 도구가 메인 세션을 가진 primary 안에서 돈다 |
| Pickle | `inbox_post` 도구 | 도구가 그 Pickle을 가진 daemon(대개 child) 안에서 돈다 |
| 세션에서 도는 크론 잡 | 그 세션의 `inbox_post` | 위와 같다 |
| Task | 결과 보고에 "받은함에 남기기" 표시 | primary의 Task 서비스가 `task` 출처로 대신 넣는다 |
| Pickle 안의 서브에이전트 | 없음 | 결과를 받은 Pickle이 판단해서 넣는다 |
| 크론 스크립트, 외부 스크립트 | `picky inbox-add` CLI | `PICKY_CLI_CONTEXT`가 있으면 검증, 없으면 외부(4.3) |

- 도구는 하나만 정의하고 메인 런타임(`agentd/src/bootstrap.ts`의 메인 `customTools`)과 Pickle 런타임(`createPickyAskUserQuestionTool()` 옆)에 함께 등록한다. 도구 설명은 언어 중립적으로 쓰고 3절의 기준을 담는다. 메인 Picky의 상설 규칙에는 기준을 다시 쓰지 않는다.
- 도구는 자기 daemon 안에서 실행되므로 출처를 CLI 증명 없이 바로 안다. daemon이 Host로 보내는 길은 4.3의 "검증한 출처를 붙여 Host로" 경로와 같다.
- `ask_user_question`과 나눈다. 답을 받아야 다음으로 갈 수 있으면 `ask_user_question`으로 묻고 기다린다. 작업은 끝났거나 계속할 수 있고 사용자가 나중에 보면 되는 일만 `inbox_post`로 남긴다. 같은 내용을 둘 다로 보내지 않는다.
- 도구 호출은 HUD 도구 기록에 남는다. 사용자는 받은함 항목이 어느 대화의 어느 시점에서 왔는지 거기서 확인한다.

## 5. 넘치지 않게 하는 장치

모델의 판단만 믿지 않는다. Host가 아래를 강제하고, 거절하면 CLI가 이유를 출력해 모델이 고칠 수 있게 한다.

| 장치 | 내용 |
| --- | --- |
| 같은 key 병합 | 4.1. 매시간 도는 감시 잡이 같은 경고를 24개 쌓지 않는다. |
| 출처별 속도 제한 | 같은 출처(세션 id 또는 `--source`)에서 1시간에 5개까지. 넘치면 거절하고 "같은 `--key`로 기존 항목을 갱신하라"고 안내한다. |
| `important` 제한 | 같은 출처에서 1시간에 1개까지만 배너를 띄운다. 넘친 것은 일반 항목으로 들어간다. |
| 완료 알림 분리 | 2절. 자동 경로가 없으니 실수로 모든 완료가 들어갈 수 없다. |

숫자는 첫 구현의 기본값이고, 실제 사용 후 조정한다.

## 6. 범위와 단계

| 단계 | 내용 |
| --- | --- |
| 0 | 알람을 Host의 `picky.db`로 옮긴다. 프로토콜과 CLI는 그대로 둔다 |
| 1 | Host 받은함 서비스, `inbox_post` 도구, CLI 4개, 출처 연결, 속도 제한, Hub 페이지, 안 읽음 표시, `important` 배너, 도구 설명의 넣는 기준 |
| 2 | 폰 PWA에서 목록과 본문 읽기, 읽음 처리. `important`는 Web Push(사용자가 켠 경우만) |
| 3 | 외부 서비스용 입구. 로컬 HTTP 엔드포인트(연결 파일의 토큰 필요)로 웹훅을 받는 방안 검토 |

1단계에서 하지 않는 것: 답장(받은함 항목에서 Pickle로 후속 지시 보내기), 폴더·라벨, 검색, 항목을 외부 서비스로 전달.

## 7. 열린 질문

- **Picky가 꺼져 있을 때 CLI.** 사용자 범위 크론 잡은 Picky 밖의 Pi 프로세스에서도 돈다. Picky가 꺼져 있으면 `picky inbox-add`는 연결할 곳이 없다. 실패로 끝낼지, `Host/inbox-spool/`에 파일을 남기고 다음 시작 때 Host가 가져갈지 정해야 한다. spool은 쓰는 쪽이 여럿이 되므로 파일 하나씩 만들고 Host만 지우는 방식이어야 한다. spool 항목은 증명을 검증할 주인이 없으므로 외부 출처로만 받는다.
- **크론 잡과의 연결.** 크론은 외부 확장(`@ryan_nookpi/pi-extension-cron`)이 돌린다. 1단계는 크론 프롬프트 안에서 에이전트가 3절 기준으로 `picky inbox-add`를 부르는 것으로 충분하다고 본다. 잡마다 "결과를 받은함에 남기기" 옵션을 두려면 그 확장을 바꿔야 한다.
- **메인 에이전트에 알릴지.** 받은함에 쌓인 항목을 메인 Picky가 알고 "받은함에 확인할 게 2개 있어요"라고 말해 줄지. 편하지만 메인 대화가 시끄러워질 수 있어 1단계에서는 하지 않는 쪽을 권한다.
