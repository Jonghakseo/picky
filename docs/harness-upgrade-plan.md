# Picky 하네스 고도화 전략: 일정 엔진, 트리거, 작업 보드, Recall

_상태: 설계(제안). 일부 구현: 4.5 A2(U1~U6), 5.3.1, 5.7 절 끝의 필수 Cron · 작성일: 2026-11-04 · 코드 조사 기준: `main` `1d9da8b08`_

사용자가 요청한 네 가지를 하나의 전략으로 묶는다.

1. Cron 내재화
2. 구조화된 트리거 이벤트 정의, 트리거를 붙일 수 있는 어댑터, 그 관리 인터페이스
3. 모든 Pickle 세션이 함께 쓰는 세션 저장소. 지금은 메모리가 일부를 맡는다
4. Chain of Recall로 장기 기억에 닿는 길

2026-11-04 후속 요청으로 하나를 더했다. 세션 기록도 Picky가 SQLite로 갖고, Pickle을 지워도 기록은 남기고, `~/.pi` 안에는 세션을 두지 않고, 대화를 찾는 전용 도구와 SQL을 지원한다(8절).

[수퍼하네스 계획](./super-harness-plan.md)의 C3(Trigger), C4(Recall), C7(지속), C10(공유 환경 조정)을 구현할 수준으로 내린 문서다. 계획이며 구현 승인이 아니다. 단계마다 사용자가 진행을 정한다. 기존 확정 기획과 다르게 가는 곳은 10절에 모았다.

## 1. 요약

네 요청은 같은 빈자리에서 나온다. Picky에는 어떤 객체가 있고, 서로 어떻게 이어지고, 누가 만질 수 있는지 아는 곳이 없다. 예약 job은 외부 패키지의 `jobs.json`, 예약 메시지는 또 다른 외부 패키지의 JSON, 기억은 Markdown 파일, Pickle은 세션 JSON, Task는 `main-tasks/`, 우편함과 PR 지켜보기는 `picky.db`에 있다. 주인도 형식도 ID 규칙도 달라서, 세션 사이에 일을 나누지도 못하고 오래된 일을 따라가지도 못한다.

그래서 기반 하나와 기능 넷을 만든다.

| | 하는 일 | 지금 그 일을 하는 것 |
| --- | --- | --- |
| F0 기반 | Host 시계 하나, 객체 ID와 링크 규칙, 대화 기록과 색인 파일(`history.db`), 단일 쓰기 가드, 앱과 따로 도는 Host | 기능마다 따로 둔 Host 타이머 여섯 벌, 앱과 함께 끝나는 Host |
| 1 일정 엔진 | Cron과 예약 메시지를 Host가 소유한다. Cron job은 시계 어댑터에 붙은 규칙이 된다 | 외부 패키지 둘(launchd 데몬, Pickle child 안의 타이머) |
| 2 트리거 평면 | 이벤트 봉투, 어댑터, 규칙, 실행 기록, 관리 화면 | PR 지켜보기 한 벌 |
| 3 작업 보드 | 세션 사이에 나누는 작업 상태. 메모, 사실, 클레임, 인계 | 기억(Memory Layer) |
| 4 대화 기록과 Recall | Picky가 대화 기록을 SQLite로 갖는다. Pickle을 지워도 말은 남고, Pi 대화 파일은 `~/.pi` 밖에 둔다. 모든 객체를 ID, 요약, 링크로 색인해 `recall` 도구로 찾고 따라가고 읽는다. 메인은 읽기 전용 SQL도 쓴다 | 메인 전용 `conversation_history`, Task 전용 `task_context`, `~/.pi/agent/sessions`에 남는 Pi 대화 파일 |

순서는 F0, 일정 엔진, 대화 기록과 Recall, 작업 보드, 트리거 평면, 외부 어댑터다(9절). 가장 큰 판단은 Cron을 규칙 모델 위의 첫 어댑터로 옮기는 것이다. Cron 전용 저장 구조를 따로 만들면 트리거 평면을 세울 때 한 번 더 옮겨야 한다.

```mermaid
flowchart LR
  subgraph src[원천]
    CLK[시계 어댑터<br/>예약 규칙 · 예약 메시지]
    GH[GitHub 어댑터]
    PK[Picky 내부<br/>Pickle · Task · 실행 완료]
    EXT[일정 · 메일 · 파일<br/>단계 F]
  end
  subgraph host[Host]
    TP[트리거 평면<br/>이벤트 · 규칙 · 실행 기록]
    BD[작업 보드<br/>메모 · 사실 · 클레임 · 인계]
    DB[(picky.db)]
    IX[기록·색인 워커<br/>history.db]
  end
  subgraph wk[작업하는 쪽]
    M[메인 Picky]
    P[Pickle]
    T[Task worker]
  end
  MEM[기억 파일<br/>Memory Layer]
  CLK --> TP
  GH --> TP
  PK --> TP
  EXT -.-> TP
  TP -- 규칙 실행 --> M
  TP -- 규칙 실행 --> P
  TP -- 규칙 실행 --> T
  M -- board --> BD
  P -- board --> BD
  T -- board --> BD
  TP --- DB
  BD --- DB
  DB -- 요약과 링크 --> IX
  M -- 말과 링크 --> IX
  P -- 말과 링크 --> IX
  MEM -. primary가 읽어 보냄 .-> IX
  M -- recall · SQL --> IX
  P -- recall --> IX
  T -- recall --> IX
```

## 2. 지금 상태

`main` `1d9da8b08` 기준이다. 경로 앞부분이 없으면 `agentd/src/` 아래다.

### 2.1 일정

| 무엇 | 지금 | 근거 |
| --- | --- | --- |
| Cron | Picky가 설치·관리하는 큐레이션 npm 패키지 `@ryan_nookpi/pi-extension-cron` 0.6.0(MIT, ts·mjs 4,742줄, 테스트 없음). LaunchAgent `dev.pi.cron`이 데몬을 띄우고 30초마다 깬다. 저장은 `~/.pi/agent/cron/jobs.json`(v2, `jobs`와 `history`)이고 데몬은 틱마다 이 파일 전체를 다시 쓴다 | 패키지 `daemon.mjs` `TICK_INTERVAL_MS`, `application/cron-package-lifecycle.ts` |
| 사용자·프로젝트 job | 데몬이 `PI_CRON_PI_BIN`을 헤드리스(`-p`)로 띄운다. 2026-11-16부터 그 값이 Picky의 `picky-pi` 래퍼면 이 호출은 Task worker로 간다(5.3.1). 래퍼가 아닌 LaunchAgent(번들 Pi 이전에 설정한 것)는 여전히 사용자의 `pi`를 띄운다. 결과는 실행 로그 파일에만 남는다 | 패키지 `daemon.mjs`, `PI_CRON_PI_BIN`, `runtime/bundled-pi-cli.ts` |
| 세션 job | 살아 있는 세션에는 소켓으로 보내고, 닫힌 세션은 `pi --mode rpc`로 연다. Pickle child가 잠든 동안은 Host가 패키지의 `session-delegate.mjs`를 동적 import해 lease를 쥔다. Host import 가드는 문자열 리터럴만 검사해서 이 import를 보지 못한다 | `host/cron-session-delegates.ts` `loadDelegateModule`, `scripts/check-architecture-rules.js` `checkHostImportBoundary` |
| 동시 실행 | 상한 없음. job과 세션 단위로 중복만 막는다 | 패키지 `daemon.mjs` |
| 놓친 실행 | 반복 job은 깨어난 뒤 한 번만 돈다. 한 번짜리 job은 늦게 한 번 돈다 | 패키지 `daemon.mjs` |
| 예약 메시지 | 다른 패키지 `@ryan_nookpi/pi-extension-delayed-action` 0.6.0(805줄)이 Pickle child 안의 `setTimeout`으로 보낸다. Host는 가장 이른 시각 15초 전에 child를 깨우기만 한다. Picky는 패키지 파일을 바이트 단위로 맞춰 읽는다 | `domain/delayed-action-store.ts`, `host/scheduled-message-wake.ts` |
| 앱 화면 | Swift가 `jobs.json`을 직접 읽는다(`Picky/App/PickyCronJobReader.swift` 385줄, 10초마다 크기와 수정 시각을 보는 `Picky/Sessions/PickyCronSessionScheduleStore.swift` 208줄, `Picky/Hub/PickyCronJobRecovery.swift` 143줄). Hub의 예약 캘린더는 Cron job만 보여 준다. 알람과 우편함 예약은 없다 | 같은 파일들, `Picky/Hub/Pages/PickyHubCalendarPage.swift` |
| Host 시계 | 알람, 우편함, dreaming, 예약 메시지 깨우기, Cron lease, GitHub 읽기가 각자 타이머를 둔다. 알람과 우편함은 절전 중 Node 타이머가 멈추는 것을 피하려고 15초마다 다시 확인한다. 놓친 일 처리는 기능마다 다르다. 알람은 60초 넘게 늦으면 놓침, 우편함은 놓침 없이 도착, dreaming은 조건을 다시 본다 | `features/alarms/alarm-service.ts`, `host/inbox-service.ts`, `features/memory-dreaming/dreaming-service.ts` |

Picky가 두 패키지를 붙이려고 쓴 코드는 agentd 1,078줄(테스트 제외), Swift 736줄이다.

### 2.2 기억과 세션 사이 공유

| 무엇 | 지금 | 근거 |
| --- | --- | --- |
| Memory Layer | (2026-11-13 내장됨: `docs/memory-dreaming.md` "내장 메모리". 아래는 계획을 쓸 때의 상태다.) 사용자가 설치하는 선택 패키지 `@ryan_nookpi/pi-extension-memory-layer` 0.6.0(2,688줄). 도구는 `memory_remember`, `memory_recall`, `memory_forget`, `memory_list`. 파일은 `~/.pi/memory/user/<topic>.md`, `projects/<projectId>/<topic>.md` | 패키지, `features/memory/memory-store.ts` |
| 주입 | 매 턴 시스템 프롬프트 끝에 제목 인덱스를 최대 200줄 붙인다. 본문은 `memory_recall`로 읽는다 | 패키지 `inject.ts` |
| 항목 ID | 범위, 프로젝트, 주제, 제목, 본문을 이은 문자열의 해시 앞 12자. 본문을 고치면 ID가 바뀐다 | `features/memory/memory-store.ts` `memoryEntryId` |
| 공유 범위 | user·project 메모리는 메인, Pickle, Task worker가 같은 파일을 읽고 쓴다. 세션 사이에 무언가를 넘길 수 있는 범용 저장소는 이것뿐이다 | `runtime/task/rpc-worker.ts`, 패키지 `storage.ts` |
| 다른 Pickle 보기 | `picky pickle-list`는 메타데이터만 준다(요약 없음). 다른 Pickle의 대화를 읽는 명령은 없다 | `cli.ts` |
| 검색 | `conversation_history`는 메인 세션 파일만 부분 문자열로 훑는다(기본 20건, 최대 50건, 메시지당 600자). `task_context`는 Task가 시작할 때 찍은 부모 대화 스냅샷만 본다 | `runtime/main-conversation-history-tool.ts`, `runtime/task/context.ts` |
| 완료 알림 | 메인에 가는 Pickle 완료 프롬프트는 제목, 상태, 최종 답 전문, 산출물 목록이다. Pickle ID는 없다 | `prompt-builder.ts` `buildMainAgentPickleCompletionPrompt` |
| 삭제 | Pickle을 지우면 Picky 세션 JSON과 child 폴더가 지워진다. `~/.pi/agent/sessions/` 아래의 Pi 대화 파일은 남는다. 2026-11-04 이 Mac에는 가리키는 Picky 기록이 없는 Pickle 대화 파일이 1,110개(2.3GB) 있었다(8.2) | `session-store.ts` `deleteSession`, `runtime/pi-sdk-runtime.ts`(`SessionManager.create(cwd)`) |

### 2.3 어댑터 견본, 저장소, 검색 엔진

- PR 지켜보기(`host/github/`, 29개 파일 5,621줄, 테스트 2,888줄, 픽스처 54개)가 어댑터 모양을 갖춘 유일한 구현이다. 원천과 상관없이 쓸 수 있는 부분은 단일 읽기 대기열(같은 키는 한 번, 사용자 요청 우선), 자동 읽기 몫(시간당 한도의 20%), 주기 단계(보통, 느림, 멈춤), 커서, 2분 묶음, 하루 상한과 자동 정지, 대응 방식 문장 라이브러리, 본문을 넣지 않는 넘기기 봉투다. GitHub 전용은 `gh` 관리, GraphQL 질의, 사람 활동 판정, CI 반복 카운터, PR 동작이다.
- `picky.db`는 `node:sqlite`와 WAL을 쓰고 마이그레이션이 8개다(2026-11-02~04). 쓰는 쪽이 Host 하나라는 규칙은 생성 위치가 `host/main.ts` 한 곳이라는 사실과 주석뿐이다. 그 주석은 "메모리, Cron job 정의, 설정은 다른 주인이 쓰므로 넣지 않는다"고 적는다(`host/picky-db.ts`).
- 번들 Node 24.22.2(SQLite 3.53.4)에서 FTS5와 `trigram`, `unicode61` 토크나이저가 동작한다. 2026-11-04 메모리 DB로 확인했다. 한국어 결과는 8.10절에 있다.
- 같은 Node의 `node:sqlite`는 읽기 전용 연결과 권한 콜백(`DatabaseSync.setAuthorizer`)을 지원하지만, 돌고 있는 쿼리를 끊는 API는 없다. 2026-11-04 실험 결과는 8.7절에 있다.

## 3. 설계 판단

1. **정의와 상태의 주인은 Host 하나다.** 예약 규칙, 실행 기록, 이벤트, 커서, 작업 보드는 Host가 `picky.db`에 쓴다. 지금 Cron 정의가 `picky.db` 밖에 있는 이유는 "다른 주인이 쓴다"였다. 내재화하면 그 이유가 사라진다.
2. **Cron은 규칙의 한 종류다.** Cron job은 "언제 + 조건(guard) + 무엇을(프롬프트) + 누구에게"이고, 트리거 규칙은 "어떤 이벤트에 + 조건 + 무엇을 + 누구에게"다. 규칙과 실행 기록의 형식을 먼저 정하고, Cron을 시계 어댑터의 규칙으로 옮긴다.
3. **기억, 보드, 기록을 나눈다.**

   | | 기억 | 작업 보드 | 기록 |
   | --- | --- | --- | --- |
   | 담는 것 | 오래 맞는 사실, 선호, 규칙, 결정 | 진행 중인 일의 상태. 누가 무엇을 쥐었나, 언제 확인한 사실인가, 넘길 자료 | 일어난 일. 대화, 완료 보고, Task 보고, 실행 기록, 이벤트 |
   | 수명 | 사람이 지울 때까지 | 만료되거나 일이 끝나면 내려간다 | 말은 Pickle을 지워도 남고 사람이 지울 때까지 간다(8.3). 나머지는 원본을 따른다 |
   | 고쳐 쓰나 | 고쳐 쓴다 | 고쳐 쓴다(revision 검사) | 쓰지 않는다 |
   | 프롬프트 | 매 턴 제목 인덱스 | 관련 있는 몇 줄만, 턴 입력에 | 넣지 않는다. Recall로 꺼낸다 |
   | 주인 | Memory Layer 파일(지금) | Host(`picky.db`) | 대화는 Host(`history.db`). 나머지는 원본마다(Task 저장소, `picky.db`) |

   기획서 B §8.1은 "안정된 선호는 저장하되 변하는 PR·branch·가격·테스트 결과는 다시 확인한다"고 정했다. 지금은 세션 사이에 무언가를 넘길 곳이 기억뿐이라, 금방 낡는 작업 상태가 매 턴 들어가는 기억 인덱스에 섞인다. 작업 보드가 그 몫을 가져간다.
4. **대화 기록은 Picky가 갖는다.** Pi의 대화 파일은 살아 있는 세션의 작업 파일로 두고, 말은 Picky가 `history.db`에 따로 쌓는다. 데몬이 턴마다 새 항목을 Host에 보내고, Host가 기록하고 색인한다. Pi가 SQLite에 직접 쓰게 하지 않는 이유는 8.1에 있다. 기억 파일과 Task 같은 다른 원본은 지금처럼 각자 두고 색인만 한다.
5. **경계를 지나는 것에는 ID와 한 줄 요약을 붙인다.** 완료 알림, 실행 결과, 이벤트, 보드 항목은 본문 대신 ID와 요약으로 전한다. 본문은 Recall로 꺼낸다.
6. **신뢰 표시는 따라간다.** 외부 이벤트로 시작한 실행이 쓴 보드 항목과 기록에는 "신뢰하지 않음"이 붙고, 다른 세션에 보일 때도 데이터로 인용된다. 공격 문장이 보드를 거쳐 다른 Pickle의 지시로 둔갑하는 길을 막는다. 보안 경계는 아니다. 에이전트는 셸로 파일을 읽을 수 있다.
7. **프롬프트 캐시를 지킨다.** 메인은 프롬프트 캐시를 한 시간 유지한다(`7764ad6ff`). 시스템 프롬프트가 턴마다 바뀌면 캐시가 깨지므로, 보드 요약과 사건 요약처럼 자주 바뀌는 내용은 턴 입력에 붙인다.

## 4. 기반 (F0)

### 4.1 객체와 ID

| 객체 | ID | 원본 | Recall 요약 |
| --- | --- | --- | --- |
| Pickle | `session-<uuid>`(지금) | `sessions/<id>/<id>.json`(살아 있는 동안), `history.db`(지운 뒤에도) | 제목, `finalAnswer` 또는 `lastSummary` |
| 대화 묶음 | `pi:<sessionId>#<entryId>`(Pi 항목 ID) | `history.db`(말), Pi 대화 파일(살아 있는 동안의 전부) | 사용자 메시지와 답의 앞부분 |
| 압축 요약 | `pi:<sessionId>#<entryId>` | `history.db`, Pi 대화 파일의 compaction 항목 | 요약 본문 |
| Task | `task-<uuid>`(지금) | `main-tasks/tasks.json` | `summary`, 보고 |
| 위임 결정 | `delegation-<uuid>`(지금) | `main-tasks/decisions.json` | 원요청 |
| 규칙 | `rule-<ulid>`(새로) | `picky.db` | 이름과 조건 요약 |
| 실행 기록 | `run-<ulid>`(새로) | `picky.db` | 상태와 보고 요약 |
| 이벤트 | `evt-<ulid>`(새로) | `picky.db` | 어댑터가 코드로 만든 요약 |
| 스레드 | `<어댑터>:<키>`(예: `github:owner/repo#812`) | `picky.db` | 최근 이벤트 |
| 보드 항목 | `note-<ulid>`, `fact-<ulid>`, `claim-<ulid>`, `handoff-<ulid>`(새로) | `picky.db` | 제목과 요약 |
| 기억 항목 | `mem-<ulid>`(새로, 색인이 붙인다) | Memory Layer 파일 | 제목과 본문 앞부분 |
| 산출물 | `link-<kind>-<hash>`(지금) | 세션 JSON의 `artifacts` | 제목과 위치 |
| 우편함 항목 | `inbox-<hex>`(지금) | `picky.db` | 제목 |

있는 ID는 바꾸지 않는다. 새 객체는 접두어와 ULID(시각 순으로 정렬된다)를 쓴다. 기억 항목은 파일 형식을 바꾸지 않고, 색인이 (범위, 프로젝트, 주제, 제목)을 키로 `mem-` ID를 붙인다. Picky의 기억 저장소는 같은 주제 안의 제목 중복을 거부한다. 패키지가 중복을 만들면 순번을 붙인다. 제목이 바뀌면 새 ID가 된다. Hub에서 고친 경우에는 Picky가 옛 제목을 알므로 ID를 그대로 넘긴다.

### 4.2 Host 시계

Host에 시계 서비스 하나를 둔다(`host/clock/`).

- 기능은 "다음 시각"을 등록한다. 시계는 다음 할 일까지 최대 15초를 기다리고 벽시계로 다시 확인한다. 지금 알람과 우편함이 각자 하는 일을 한 곳으로 모은다.
- 벽시계가 기다린 시간보다 크게 건너뛰면 `woke` 신호를 낸다(절전에서 깸). Host가 시작할 때는 `host_meta`에 1분마다 남긴 마지막 시각과 비교해 꺼져 있던 구간을 알린다.
- 놓친 일 처리는 기능이 고른다. 늦게라도 한 번(Cron, 우편함), 놓침으로 표시(알람), 다음 기회로 넘김(dreaming). 실행 기록에 늦은 시간과 합친 횟수를 남긴다.
- 2³¹ms 타이머 상한 처리를 한 곳에 둔다. 지금은 세 곳에 있다.
- 테스트는 가짜 시계를 넣어 시각을 옮긴다.
- 앱이 macOS의 잠들기·깨어남 알림을 Host에 넘기면 15초를 기다리지 않고 바로 확인한다. 넘기지 않아도 동작한다. Host는 플랫폼 중립이어야 한다([멀티 플랫폼 계획](./multi-platform-plan.md)).

알람, 우편함, dreaming, 예약 메시지 깨우기, GitHub 읽기 주기를 이 시계로 옮긴다. 동작은 바꾸지 않고 각 기능의 기존 테스트가 그대로 통과해야 한다.

### 4.3 파일 둘

| 파일 | 담는 것 | 쓰는 쪽 | 잃으면 |
| --- | --- | --- | --- |
| `Host/picky.db`(지금) | 우편함, 알람, PR 지켜보기에 더해 규칙, 실행 기록, 이벤트, 커서, 작업 보드 | Host 메인 스레드 | 되살릴 수 없다. 백업 대상이다 |
| `Host/history.db`(새로) | 대화 기록(8.1), 객체 요약과 링크, FTS 색인, 기억 ID 대응표 | Host 기록 워커 스레드 | 대화 기록은 되살릴 수 없다. 지운 Pickle의 말은 여기에만 있으므로 백업 대상이다. 요약, 링크, 색인은 기록과 원본에서 다시 만든다 |

나누는 이유는 둘이다. 하나는 Host의 이벤트 루프다. Host는 모든 세션 메시지를 중계하고 `node:sqlite`는 동기식이다(`picky-db.ts` 주석은 문장을 짧게 유지하라고 적는다). 기록 쓰기, FTS 검색, 첫 가져오기를 중계 스레드에서 돌리면 HUD 이벤트가 늦어진다. Host는 git 질의도 이미 워커 스레드에서 돌린다(`host/repository/repository-worker-host.ts`). 다른 하나는 크기와 수명이다. 기록은 턴마다 자라고, 보존 기간과 지우기를 따로 다룬다(8.3).

### 4.4 가드

- `picky.db`와 `history.db`를 여는 코드는 `agentd/src/host/` 안에만 둔다. 지금은 관례이고 아키텍처 가드에 넣는다. SQL 도구의 읽기 전용 연결도 Host가 띄운 프로세스에서만 연다(8.7).
- `runtime/`에서 세션 폴더 없이 `SessionManager.create(cwd)`를 부르면 실패로 본다. 폴더를 넘기지 않으면 Pi가 `~/.pi/agent/sessions/`에 대화 파일을 만든다(8.2).
- 이전이 끝나면 Swift는 예약 저장 파일을 읽지 않는다. `checkAppRunsNoGit`과 같은 방식으로 `Picky/`에서 `cron/jobs.json`과 `delayed-action` 경로 문자열을 금지한다.
- Host가 외부 패키지 코드를 동적 import하는 경로(`cron-session-delegates.ts`)를 없앤다. Host import 가드는 템플릿 문자열로 만든 import도 실패로 본다.

### 4.5 Host를 앱과 따로 켜 두기

> 진행 상태(2026-12): 구현 계약과 단위별 상태는 [Host 백그라운드 모드](./host-background-mode.md)에 있다. U1(agentd 코어: `PICKY_HOST_LIFETIME=background`, Host 토큰과 빌드 ID, Host 하나만, 같은 빌드 이어받기, 데몬의 고아 규칙, Host가 만드는 PATH와 실행 환경, Host가 쓰는 로그, 버전과 상관없는 생명주기 명령)부터 U6(Host가 띄우는 원격 게이트웨이)까지 구현됐다. 백그라운드 모드는 설치된 릴리즈 빌드에서 U5부터 기본 켜짐이고(결정 D6), 개발 빌드는 기본 꺼짐이다. 아래 "이어받기는 부모 PID 대신 Host의 버전과 실행 기록으로 판단한다"는 빌드 ID 완전 일치와 `hello.instance` 일치로 구현했다.

(작성 당시) 지금 Host는 앱이 띄우고 앱과 함께 끝난다. 부모 프로세스 감시(`agentd/src/parent-watchdog.ts`)가 앱 종료를 보고 Host를 내리고, 새로 뜬 앱의 Host는 이전 Host가 띄운 데몬을 이어받지 않는다(`host/adoption.ts`의 `other-app`). 그래서 앱이 다시 시작되면(업데이트 포함) 실행 중이던 Pickle은 막힘으로 남고, 사용자가 메시지를 보내야 이어진다(`session-store.ts`의 `ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY`).

Cron을 Host 안으로 옮기면 이 수명이 예약에도 걸린다. 사용자 가이드는 지금 "예약은 Picky를 닫아도 유지되고 Mac의 백그라운드 서비스가 실행해요"라고 약속한다(`docs/guides/ko/scheduled-jobs.md`). 이 약속을 지키려면 Host가 앱 없이 돌아야 한다. 2026-11-04 사용자도 이 방향을 정했다. Host를 앱과 따로 켜 두면 나중에 Host를 클라우드나 사용자가 고른 환경으로 옮겨 원격으로만 동작하는 구성도 할 수 있다는 이유다.

바꾸는 것:

- 앱이 등록한 LaunchAgent가 Host를 띄운다. 후보는 `SMAppService.agent`다. 앱은 이미 같은 프레임워크로 자기 로그인 항목을 등록한다(`Picky/App/PickyLoginItemController.swift`, `SMAppService.mainApp`).
- 앱은 지금처럼 WebSocket 하나로 Host에 붙는 클라이언트다. 앱이 끝나도 Host는 남는다. 이어받기는 부모 PID 대신 Host의 버전과 실행 기록으로 판단한다.
- 앱이 새로 뜨면 돌고 있는 Host에 붙는다. 앱과 Host의 프로토콜 버전이 다르면, Host는 실행 중인 일을 마무리한 뒤 새 번들의 Host로 바뀐다.
- Host가 하나만 돌아야 한다는 조건(기획서 B §9.4)은 그대로 지킨다.

얻는 것:

1. 예약과 트리거가 앱이 꺼져 있어도 돈다.
2. 앱 업데이트와 재시작이 실행 중인 Pickle을 끊지 않는다.
3. Host를 다른 기기에서 돌리는 길의 바탕이 된다. Host는 이미 플랫폼 중립 코어로 만들었고([멀티 플랫폼 계획](./multi-platform-plan.md) 2단계), Linux 검사(`scripts/check-agentd-linux.sh`)가 있다.

앱이 없는 동안: 화면 맥락, 기기 제어, 음성, 알림 배너는 앱이 Host에 등록하는 기능이다. 앱이 없으면 쓸 수 없다. 그런 기능이 필요한 실행은 기다리거나 이유를 남기고 실패하며, 결과는 우편함에 남아 앱이 뜨면 보인다. 구현됨(A2 U5, 2026-12-10): 기능별 동작 표, 완료 배너의 수신함 항목, 화면 맥락 없이 진행하는 `picky submit`, 데몬이 직접 하는 OSC 52 복사는 [Host 백그라운드 모드](./host-background-mode.md)에 있다.

기본값(2026-11-04 사용자 결정, 10절 결정 13): 켜짐. 앱을 닫아도 Host가 돌고, 로그인할 때도 앱과 상관없이 Host가 시작한다. 지금의 Cron 데몬이 앱과 상관없이 돌던 것과 같다.

앱이 지금 쥐고 있어서 Host 쪽으로 옮겨야 하는 것:

| 무엇 | 지금 | 앱이 꺼진 동안 |
| --- | --- | --- |
| 원격 게이트웨이(폰 접속) | 앱의 자식 프로세스다(`Picky/Remote/PickyRemoteGatewayLauncher.swift`). 2026-11-04 이 Mac에서도 게이트웨이의 부모가 앱이었다 | 원격 접속을 켠 사용자는 Host가 게이트웨이를 띄운다. 그래야 앱을 닫아도 폰에서 이어 쓴다 |
| 잠자기 방지 | 앱이 원격 접속 중에만 `ProcessInfo.beginActivity(.idleSystemSleepDisabled)`를 쥔다(`Picky/Remote/PickyRemoteAccessController.swift`) | 실행 중인 일이나 곧 돌 예약이 있으면 Host가 쥔다. Host는 플랫폼 중립이므로 플랫폼 어댑터(`agentd/src/platform/`)로 둔다. macOS에서는 `/usr/bin/caffeinate -i -w <Host pid>`가 후보다. `-i`는 유휴 잠자기를 막고 `-w`는 그 프로세스가 끝나면 함께 풀린다(`man caffeinate`) |
| 알림 배너, 커서 말풍선, 음성 | 앱이 그린다 | 결과를 우편함에 남기고, 원격 접속이 켜져 있으면 폰 Web Push로 보낸다 |

끄는 길:

- Hub 설정에 "앱을 닫아도 계속 실행" 스위치를 둔다. 끄면 LaunchAgent 등록을 풀고 지금처럼 Host가 앱과 함께 끝난다. 예약은 앱이 켜져 있을 때만 돈다는 것을 같은 자리에 한 줄로 적는다.
- 메뉴의 종료는 둘로 나눈다. 창만 닫는 종료(Host는 계속), 백그라운드까지 끄는 종료(Host도 멈추고 다음에 앱을 열거나 로그인할 때 다시 시작). 문구는 `picky-ux-writing` 스킬로 정한다.
- macOS도 끄는 길을 준다. `SMAppService.register()`는 "subject to user approval"로 등록하고, 사용자는 시스템 설정의 로그인 항목에서 끌 수 있다. 앱은 `SMAppService.status`로 상태를 읽고 필요하면 `openSystemSettingsLoginItems()`로 그 화면을 연다([SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice)).
- Apple 배포 가이드는 "macOS 26 이상에서 앱이 시작한 백그라운드 작업이 앱 종료 뒤에도 남아 있으면, 남겨 둘지 사용자에게 묻는다"고 적는다([Manage login items and background tasks on Mac](https://support.apple.com/guide/deployment/manage-login-items-background-tasks-mac-depdca572563/web)). 이 Mac은 macOS 27.0.1이다. 이 확인 창이 LaunchAgent로 띄운 Host에도 뜨는지, 사용자가 허용하지 않으면 Host가 어떻게 되는지 실제 Mac에서 확인한다. 허용하지 않은 사용자에게는 앱이 꺼진 동안 예약이 멈춘다는 것을 Hub에 보인다. 그러면 Picky가 따로 첫 종료 안내를 띄울 필요가 없다.

비용(2026-11-04 이 Mac, `ps` RSS 기준): Host 246MB, primary 1,381MB(3시간 가동), 원격 게이트웨이 357MB, 실행 중이던 Pickle child 3개 184~364MB, 앱 597MB. 쉬는 child는 지금도 10분 뒤 내려간다(`application/child-idle-release.ts`). 앱이 붙어 있지 않고 메인이 쉬는 동안 primary가 메인 런타임을 내려놓으면 얼마가 주는지 A2에서 잰다. A2 U5가 잰 값과 제안은 [Host 백그라운드 모드](./host-background-mode.md) "메모리"에 있다. 그날 Mac이 메모리 압박 중이라 RSS가 압축되어, 압박 없는 Mac에서 `footprint`로 다시 재야 한다.

먼저 확인할 것:

- **환경 변수.** 지금은 앱이 사용자 셸의 PATH를 만들어 데몬에 넘긴다(`Picky/PickyAgentDaemonLauncher.swift`의 `augmentedExecutablePATH`). launchd가 띄운 Host는 최소 PATH로 시작하므로 Host가 직접 만들어야 한다. 그러지 않으면 Pickle이 `brew`, `mise`, `gh` 같은 도구를 찾지 못한다.
- **업데이트.** Sparkle이 앱 번들을 바꿔도 돌고 있는 Host는 옛 번들의 코드다. 마무리하고 바꾸는 절차가 필요하다. Cron 패키지가 `update-runtime`으로 풀던 문제와 같다.
- **권한.** launchd가 띄운 프로세스가 문서 폴더 같은 곳을 읽을 때 macOS 개인정보 보호 권한(TCC)이 어느 앱에 붙는지 바뀔 수 있다. 실제 Mac에서 확인한다.
- **개발 빌드.** `scripts/run-dev-signed-app.sh`의 개발 빌드는 번들 ID가 `com.jonghakseo.picky.dev`로 다르지만, 지원 폴더(`~/Library/Application Support/Picky`, `Picky/Context/PickyAppSupport.swift`)와 Host 포트 17631은 릴리즈 빌드와 같다. 두 번들이 각자 LaunchAgent를 등록하면 Host 두 개가 같은 폴더와 포트를 두고 다툰다. 지원 폴더 하나에 Host 하나만 뜨도록 잠그고, 개발 빌드의 백그라운드 모드는 기본 꺼짐으로 둔다.
- **개발 하네스.** 이 모드가 들어가면 앱을 다시 시작해도 실행 중인 Pickle이 끊기지 않는다. 그때 `AGENTS.md`의 앱 재시작 금지 규칙을 다시 볼 수 있다. 같은 문서의 패키지 앱 스모크 기대값("quitting the app closes the Host, its daemons, and the port")은 A2 U5에서 고쳤다. 그 명령은 `PICKY_AGENTD_ROOT`를 쓰는 개발 실행이라 여전히 앱 종료로 Host가 끝나고, 릴리즈 빌드의 백그라운드 모드에서는 남는다고 적었다. 앱 재시작 금지 규칙은 그대로 두고, 재시작해도 실행 중인 일이 끊기지 않는다는 사실만 더했다.

Host를 다른 기기로 옮기는 일은 이 문서의 범위가 아니다. 그러려면 화면 맥락, 기기 제어, 로컬 저장소, Keychain을 Mac 앱이 원격 Host에 제공하는 기능으로 바꾸고, 실행과 원본을 Mac에 둔다는 정책 문구(`AGENTS.md`, [계정 서비스 계획](./account-services-plan.md) 결정 4, 멀티 플랫폼 계획 9절)를 고쳐야 한다. [수퍼하네스 계획](./super-harness-plan.md) 결정 7에서 따로 정한다.

## 5. 일정 엔진 (Cron 내재화)

### 5.1 목표

- 예약 정의, 실행 기록, 다음 실행 시각을 Host가 `picky.db`에 둔다.
- LaunchAgent와 헤드리스 `pi -p`를 쓰지 않는다. 실행은 Picky의 세션과 Task worker가 한다(기획서 B §9.1).
- 예약 메시지(`delay`)도 같은 엔진으로 옮긴다. 기획서 B §9.2.1은 예약 메시지가 "Picky의 내장 일정 서비스와 영속 receipt를 재사용하고 새 Pi 세션·별도 scheduler를 만들지 않는다"고 정했다.
- 에이전트가 쓰는 `cron`, `delay` 도구의 명령 형식은 그대로 둔다. 모델과 스킬이 이미 이 형식을 안다.
- Task 내재화(`runtime/task/PROVENANCE.md`)와 같은 방식이다. 원본과 동작을 대조해 옮기고, 그 뒤로는 Picky가 혼자 유지보수한다.

### 5.2 Cron job을 규칙으로

| Cron job 필드 | 규칙 |
| --- | --- |
| `kind`(`cron`, `at`, `delay`), `schedule`, `runAt`, `timezone`, `once` | `on`: 시계 어댑터의 `schedule.due`와 일정 |
| `guard`, `guardMode`(`exit`, `changed`), `guardTimeoutMs` | `condition`: 셸 검사. 판정 규칙은 그대로다(부록 A) |
| `scope: session`, `sessionId`, `sessionFile` | `action.target`: 그 Pickle 또는 메인 |
| `scope: user`, `scope: project`, `cwd`, `projectId` | `action.target`: Task(작업 폴더는 `cwd`) |
| `promptFile` | `action.instruction` |
| `enabled`, `disabledReason` | `mode`(끔, 관찰, 자동)와 멈춘 이유 |
| `nextRunAt`, `lastRunAt`, `lastGuardHash`, `guardErrorStreak` | 규칙 상태. 정의와 따로 둔다 |
| `history`, `runs/` 아래 로그 | 실행 기록 |

### 5.3 실행

규칙이 한 번 울리면 이렇게 간다.

1. 시계가 규칙의 시각을 알린다. 같은 규칙의 실행이 이미 돌고 있으면 기다린다(규칙마다 하나씩).
2. 조건이 있으면 셸 검사를 돌린다. 건너뛰면 실행 기록을 만들지 않는다(부록 A의 5번).
3. 실행 기록을 만들고(`queued`) 대상에 넘긴다.

| 대상 | 넘기는 방법 | 지금과 다른 점 |
| --- | --- | --- |
| Pickle | Host가 child를 깨우고 후속 입력으로 보낸다. PR 넘기기가 쓰는 길이다(`host/main.ts`의 `sessionCommands.send`, `wake: true`) | 대화를 쓰는 쪽이 child 하나뿐이라 패키지의 lease, 소켓, RPC 재개가 필요 없다 |
| 메인 | Task 결과와 같은 관문으로 보낸다. 사용자 턴, 열린 질문, compaction, PTT 일시정지 중에는 기다린다(`application/main-task-completion-delivery.ts`) | 패키지가 지키던 PTT 일시정지 계약(`docs/extension-safety-cutover.md`)을 이 관문이 그대로 지킨다 |
| Task | primary가 `origin: schedule`인 Task를 만든다. 번들 Pi, `task_report`, 작업 폴더, 정지와 정리를 그대로 쓴다. 메인 대화의 Task 블록과 목록에는 넣지 않고 실행 기록 화면에서 본다 | PATH의 `pi` 대신 번들 Pi와 Picky의 모델 설정으로 돈다. 결과가 로그 파일이 아니라 보고로 남는다 |
| 예약 메시지 | 그 Pickle이 쉬고 있으면 사용자 메시지로, 일하는 중이면 후속 입력으로 보낸다 | 타이머가 child 밖으로 나온다. 잠든 child는 Host가 제시각에 깨운다 |

- 실행 기록 상태: `queued`, `delivered`(대상이 받음), `working`, 보고(`ready`, `waiting`, `blocked`, `failed`, `dropped`), `skipped`(한도), `missed`. 받은 것과 성공한 것을 나눈다(부록 A의 8번, 기획서 B §9.1의 "수락·실제 실행·성공을 다른 상태로 저장한다").
- Task 대상은 규칙마다 시간 제한을 두고 기본은 10분이다(패키지 기본값). 넘으면 Task를 멈추고 `failed`로 남긴다.
- 일정과 트리거로 시작한 Task는 Task 엔진의 자리 4개(`MAIN_TASK_MAX_CONCURRENCY`, 잠정값) 가운데 최대 2개만 쓴다. 사용자가 시작한 Task가 자리를 못 얻는 일을 막는다. 수치는 라우팅 확정안 12절과 함께 정한다.
- 대상 Pickle이 보관되면 규칙을 멈추고 이유를 남긴다. 지금도 Host는 보관된 세션을 깨우지 않는다.
- 결과 알림은 규칙의 `delivery`가 정한다.

  | `delivery` | 하는 일 |
  | --- | --- |
  | `none` | 기록만 남긴다. `blocked`, `failed`, `waiting`은 Hub에 주의 표시를 띄운다 |
  | `inbox` | 우편함 항목을 남긴다. 키가 규칙 ID라서 매일 도는 규칙의 결과가 한 주제로 묶인다 |
  | `main` | Picky가 말해 준다. 메인 관문을 지난다 |
  | `pickle` | 대상 Pickle의 대화 안에 남는다 |

  이전한 사용자·프로젝트 job의 기본값은 `none`이다. 지금도 결과가 로그 파일에만 남기 때문이다. 대화에서 새로 만든 규칙은 사용자의 말("끝나면 알려 줘")에 따라 에이전트가 고른다. 보고가 `dropped`(할 일 없음)면 어느 경우든 알리지 않는다.

### 5.3.1 먼저 옮긴 것: 헤드리스 실행을 Task worker로 (2026-11-16)

단계 B 전체(Host가 규칙과 실행 기록을 갖는 것)는 그대로 남아 있다. 그 전에 사용자·프로젝트 job의 실행 프로세스만 Task worker로 바꿨다. 계기는 2026-11-16 오전의 실패다. LaunchAgent가 사용자의 `/usr/local/bin/pi`를 띄웠고, 그 Pi의 `~/.pi/agent/auth.json`에 남은 Anthropic refresh token은 Picky가 계정을 자기 저장소로 가져간 뒤 갱신하면서 무효가 돼 있었다. 슬랙 백업과 다운로드 집계가 도구를 한 번도 부르지 못하고 `invalid_grant`로 끝났다.

스케줄러는 그대로 Cron 패키지의 데몬이다. 데몬은 job마다 `PI_CRON_PI_BIN -p --session <agent dir>/cron/runs/<job>/<run>.session.jsonl @<실행용 프롬프트>`를 띄우고(모델을 지정한 job이면 cron 0.8.0부터 프롬프트 앞에 `--model <id>`가 붙는다), stdout·stderr·종료 코드를 실행 로그에 남기고, 종료 코드 0만 성공으로 치고, 시간 제한에 SIGTERM을 보낸다. 이 계약을 그대로 두고 띄워지는 쪽을 바꿨다.

1. `picky-pi` 래퍼가 위 두 모양의 호출만 job runner(`dist/cron-job-runner.js`)로 넘긴다. 세션 job의 `--mode rpc` 호출과 서브에이전트 호출은 전처럼 번들 Pi다.
2. runner가 Host의 세션 엔드포인트로 primary에 `runScheduledJob`(job ID, 실행용 프롬프트, 작업 폴더, 데몬의 시간 제한, job의 모델)을 보내고 `scheduledJobResult`를 기다린다.
3. primary의 `ScheduledTaskRunner`가 자기 저장소(`scheduled-tasks`)에 Task를 만들어 돌린다. 메인 Task와 같은 worker 구성(번들 Pi, Picky의 계정과 모델 설정, MCP, 메모리, 읽기 전용 Google 도구, Vault 도구)다. Vault는 항목 설정만 따르고 묻고 쓰기 항목은 메인 대화에서 묻는다(`docs/vault-implementation.md` 15.6). 메인 Task와 달리 Gmail 읽기 도구(사용자가 "Gmail 실행 전 확인"을 꺼 둔 동안, `docs/connectors.md`)와 수신함 도구(`inbox_post`, 그 잡의 항목만 읽는 `inbox`, `docs/inbox-plan.md` 4.3)가 붙는다(2026-12-05). 메인 대화에는 나타나지 않는다.
4. runner가 worker의 보고를 stdout에 쓰고 끝난다. `success`는 0, `failed`는 1, `blocked`는 2다.

| 지키는 것 | 어떻게 |
| --- | --- |
| 중복 방지 | 데몬의 claim과 `running` 표시가 그대로다. primary도 같은 job ID의 실행이 돌고 있으면 새 실행을 거절한다(`busy`) |
| 취소와 시간 제한 | 데몬의 SIGTERM으로 runner가 끝나면 연결이 닫히고, primary가 그 Task를 멈춘다. 데몬이 멈추지 못한 경우를 위해 primary도 데몬의 제한에 30초를 더한 시점에 멈춘다 |
| 실행 상태와 오류 기록 | 데몬이 전과 같은 필드(`lastExitCode`, `lastRunLog`, `lastRunAt`)와 실행 로그를 쓴다. 로그의 stdout이 Pi의 출력에서 Task 보고(요약, 산출물, 검증, 막힌 이유)로 바뀐다 |
| guard, 놓친 실행, 한 번짜리 job | 데몬이 한다. 바뀌지 않았다 |
| 세션 job의 전달 | 바뀌지 않았다. 살아 있는 세션에는 소켓, 닫힌 세션에는 RPC, 잠든 child에는 Host의 lease다 |
| 다시 보내지 않기(부록 A의 9번) | 요청이 나간 뒤 응답이 끊기면 runner는 실패로 끝난다. 다시 돌리지 않는다 |

바뀐 것은 이렇다.

- 모델이 Pi 설정의 기본 모델에서 Task의 `balanced` 단계 모델로 바뀐다. 5.8의 "번들 Pi와 Picky의 모델, 확장, MCP로 돈다"와 같다. 모델을 지정한 job은 그 모델로 돈다. `pi --model`처럼 읽고 생각 수준이 없으면 Pi 기본값(`medium`)이다. Picky 카탈로그에 없거나 로그인이 안 된 모델이면 다른 모델로 돌리지 않고 이유를 실행 로그에 남겨 실패한다.
- 동시에 도는 예약 Task는 2개까지다(5.3). 그보다 많으면 차례를 기다리고, 기다리는 시간도 데몬의 시간 제한에 들어간다.
- worker는 `task_report`로만 끝난다. 사용자에게 묻는 도구는 없고, 결정이 필요하면 `blocked`로 보고해 그 실행은 실패로 남는다.
- 실행의 대화 파일이 `runs/<job>/<run>.session.jsonl`이 아니라 `scheduled-tasks/<task>/session.jsonl`에 남는다. Hub의 사용량 통계는 이 폴더도 읽는다. 3일 뒤 primary가 시작할 때 지운다.

Task를 시작하지 못했고 앞으로도 시작하지 않을 때만 runner가 같은 인자로 번들 Pi를 헤드리스로 돌린다. Picky가 꺼져 있을 때(연결 파일이 없거나 연결이 안 될 때), primary가 명령을 거절했을 때, 메인 에이전트가 아직 모델을 알리지 않았을 때다. 이때도 `picky-pi`가 Picky의 인증 파일을 쓰므로 위 실패는 나지 않는다. 앱이 꺼져 있어도 예약이 돈다는 지금의 약속(4.5) 때문에 남겼고, 단계 B에서 Host가 실행을 가지면 없앤다.

알려진 한계.

- `PI_CRON_PI_BIN`이 `picky-pi` 래퍼가 아닌 LaunchAgent는 필수 Cron 확인이 래퍼로 옮긴다(2026-11-16 사용자 결정). `/cron install`이 데몬을 내렸다 올리므로 `jobs.json`에 돌고 있는 job이 없을 때만 하고, 있으면 5분 뒤 다시 본다. 이 Picky의 agent 폴더와 패키지로 설정한 LaunchAgent만 옮기고, 다른 빌드의 래퍼를 가리키는 것은 옮긴 것으로 본다. `running` 표시가 1시간 넘게 남아 있으면 죽은 데몬이 남긴 것으로 본다. 읽은 뒤 내리기 전에 시작한 job은 끊길 수 있고, 다음 일정에 다시 돈다.
- runner가 응답을 기다리는 동안 primary가 다시 시작하면 그 Task는 `interrupted`로 남고, runner는 데몬의 시간 제한까지 기다리다 실패로 끝난다.
- 실행 기록 화면과 `delivery`(5.3)는 아직 없다. 결과는 전처럼 실행 로그에서 본다.

### 5.4 놓친 실행

부록 A의 동작을 지킨다. 반복 규칙은 몇 번을 놓쳤든 깨어난 뒤 한 번 돈다. 한 번짜리 규칙과 예약 메시지는 늦게 한 번 간다. 실행 기록에 늦은 시간과 합친 횟수를 남기고 화면에 늦게 실행됐음을 표시한다. 깨어난 순간 할 일이 여럿이면 동시 실행 상한 안에서 차례로 돈다. 기획서 B §9.2의 "놓친 외부 발송을 기동 순간 한꺼번에 수행하지 않는다"와 같다.

### 5.5 저장

- `trigger_rules`: 정의와 revision. 프롬프트 본문을 함께 둔다(최대 64KB).
- `trigger_rule_state`: 다음 시각, 마지막 실행, guard 해시, 연속 오류, 하루 횟수. 정의와 따로 둬서 시각이 바뀔 때마다 정의 revision이 오르지 않게 한다.
- `trigger_runs`: 실행 기록. guard 출력을 붙인 실행용 프롬프트도 여기에 둔다(guard 출력은 패키지와 같은 16KB까지).
- 실행 기록의 보존 기간과 개수 상한은 구현 때 정한다. 규칙을 지워도 실행 기록은 규칙 이름과 함께 남긴다.

### 5.6 도구, 프로토콜, 화면

- `cron` 도구는 `help`, `status`, `list`, `history`, `upsert`, `update`, `run`, `enable`, `disable`, `remove`와 기존 플래그를 그대로 받는다. `--scope session`은 지금 세션을 대상으로 한다(Pickle이면 그 Pickle, 메인이면 메인). 새 플래그는 `--deliver`와 `--tier`다. 데몬과 launchd 명령(`start-daemon`, `install-launchd` 등)은 Picky가 예약을 직접 실행한다는 오류를 돌려준다.
- `delay` 도구는 같은 인자(`delay`, `prompt`, `id`)로 Host의 예약 메시지를 만든다.
- 두 도구는 우편함 도구와 같은 길로 Host에 닿는다. `runtime/picky-<x>-extension.ts`에서 `*Access`, `*Requested` 이벤트, `host/<x>-agent-requests.ts` 순서다.
- Host 프로토콜 `schedules`는 목록과 변경 이벤트를 보낸다. 앱과 폰이 같은 것을 받는다. Swift의 세 리더는 이 프로토콜 클라이언트로 바꾸고, 파일을 직접 읽는 코드는 지운다.
- Hub 예약 캘린더는 예약 규칙, 예약 메시지, 알람, 우편함 예약 도착을 한 화면에 보여 준다. 도크의 시계 링과 입력창의 예약 줄은 모습을 바꾸지 않고 데이터 출처만 바꾼다.

### 5.7 이전

기획서 B는 "기존 writer·scheduler를 이전하는 안전 절차도 필요하다"고 적었다. `docs/extension-safety-cutover.md`는 실행기를 한 번에 하나만 두고, 바꾸기 전에 멈추고 백업하라고 정했다. 이전은 이 순서로 한 번 한다.

1. Host가 시작할 때 `~/.pi/agent/cron/`과 `~/.pi/delayed-action/`을 읽기만 해서 이전 계획을 만든다. 옮길 job, 옮기지 못할 job, 바뀌는 동작(5.8)을 Hub에 보여 주고 사용자 확인을 받는다.
2. 두 폴더를 Picky 지원 폴더에 백업한다.
3. 규칙을 `off`로 가져온다. 원래 job ID는 규칙에 남긴다.
4. 돌고 있는 job이 끝나기를 기다린 뒤, Picky가 설치한 Cron 패키지의 LaunchAgent를 지금 있는 제거 경로로 내린다(`cron-package-lifecycle.ts`, 결과는 plist와 `launchctl print`로 확인). 실패하면 가져온 규칙을 `off`로 둔 채 멈추고 알린다.
5. 가져온 규칙을 원래 상태로 켜고 결과를 보고한다.

- 이전은 Host를 앱과 따로 켜 두는 모드(4.5)가 들어간 뒤에 한다. 그 전에 launchd를 내리면 앱이 꺼져 있는 동안 예약이 멈춘다.
- 2026-11-05 사용자 결정: 예약 작업 플러그인을 내재화해서 더 이상 선택 사항이 아니게 한다. 먼저 Cron 패키지를 필수 패키지로 만들었다. primary 데몬이 시작 15초 뒤 패키지가 없으면 설치하고, 패키지만 있고 LaunchAgent가 없으면 설정한다(실패하면 30분마다 다시 시도, 다른 패키지와 도구가 겹치면 설치하지 않는다). 이미 있는 LaunchAgent는 시작할 때 고치지 않는다(예외 하나: 사용자의 `pi`를 띄우는 LaunchAgent는 돌고 있는 job이 없을 때 `picky-pi`로 옮긴다, 5.3.1). 사용자는 Picky에서 Cron을 지우거나 끌 수 없다. Host로 옮기는 일(단계 B)은 그대로 A2를 기다린다. 구현은 `PackageOperations.ensureRequiredCron`(`agentd/src/runtime/package-operations.ts`)이고, `PICKY_SKIP_REQUIRED_PACKAGES=1`이면 건너뛴다.
- 사용자 Pi 폴더의 원본 파일은 고치거나 지우지 않는다(기획서 B §7.1).
- Picky 밖의 Pi 세션(사용자가 터미널에서 띄운 `pi`)을 대상으로 한 세션 job은 옮기지 않는다. Picky가 그 세션에 전달할 수 없다. 목록으로 알린다.
- 앱 재시작을 요구하지 않는다. 사용자가 다음에 앱을 열 때 Host가 시작하면서 확인을 묻는다.
- 이전 뒤 Picky는 큐레이션 목록에서 Cron과 delayed-action 패키지를 뺀다. 사용자가 패키지를 다시 설치하면 두 실행기가 같은 job을 돌릴 수 있다. 알려진 한계로 적는다.

### 5.8 바뀌는 동작

| 지금 | 바뀐 뒤 |
| --- | --- |
| 앱이 꺼져 있어도 launchd가 사용자·프로젝트 job을 돌린다 | 같다. Host를 앱과 따로 켜 두므로(4.5) 앱이 꺼져 있어도 돈다. Host까지 멈춘 동안(로그아웃, 완전 종료)의 실행은 다음 시작 때 합쳐서 한 번 돈다 |
| 사용자·프로젝트 job이 PATH의 `pi`와 그 사용자 설정으로 돈다 | 번들 Pi와 Picky의 모델, 확장, MCP로 돈다 |
| 결과가 실행 로그 파일에만 남는다 | 실행 기록과 보고로 남고 `delivery`에 따라 알린다 |
| 동시 실행 상한이 없다 | 일정·트리거 Task는 최대 2개다 |
| Pickle 카드를 지워도 그 세션의 job이 남는다(`docs/extension-safety-cutover.md`) | Pickle을 지울 때 그 Pickle을 대상으로 한 규칙을 함께 지울지 묻는다 |
| 사용자 터미널의 Pi도 Picky가 설치한 `cron` 도구를 쓴다 | Picky가 관리하지 않는다. 쓰려면 사용자가 패키지를 직접 설치한다 |

### 5.9 계약을 먼저 고정한다

원본 패키지에는 테스트가 없다. 옮기기 전에 원본의 순수한 부분을 픽스처로 녹화한다(`contracts/schedule/`). 대상은 `schedule.ts`의 다음 시각 계산, `store.ts`의 v1에서 v2로의 정규화와 완료 ID 재사용 금지, guard 판정이다. 시간대가 다른 경우(`Asia/Seoul`, 서머타임 전환일의 `America/New_York`)를 넣는다. 포팅한 TypeScript가 같은 답을 내야 한다. Swift의 git 코드를 Host로 옮길 때 `contracts/repository/`에서 쓴 "기존 답을 녹화해 스펙으로 삼기"와 같은 방식이다. 실행 부분(데몬, launchd, 소켓, lease)은 옮기지 않고 Host 시계 위에 새로 쓴다.

출처는 `PROVENANCE.md`에 남긴다. 원본 버전 0.6.0, 리비전, npm 무결성, MIT 고지, 지킨 계약, 바꾼 계약이다. `third-party/watchlist.json`에는 Cron 항목이 따로 없고 `curated-plugins` 안의 한 줄뿐이다. 포트 항목을 새로 만든다.

시험은 실제 Host 하네스(`host/__tests__/real-host.ts`)에 가짜 시계를 넣어, 규칙 생성부터 전달과 기록까지 한 번에 돈다. 이전 시험은 사용자 `~/.pi`를 건드리지 않도록 임시 HOME에서 한다.

## 6. 트리거 평면

### 6.1 이벤트 봉투

| 필드 | 뜻 | 신뢰 |
| --- | --- | --- |
| `id` | `evt-<ulid>` | |
| `source` | 어댑터 종류와 인스턴스(예: `github`, 연결 계정) | 신뢰 |
| `type` | `<어댑터>.<대상>.<동작>`(예: `github.pr.ci_failed`) | 신뢰 |
| `occurredAt`, `observedAt` | 일어난 시각, Picky가 본 시각 | 신뢰 |
| `dedupeKey` | 어댑터가 정한다. 같은 키는 한 번만 받는다 | 신뢰 |
| `thread` | 같은 대상의 이벤트를 묶는 키와 제목 | 키는 신뢰, 제목은 신뢰하지 않음 |
| `subject` | 대상의 종류, ID, URL | 신뢰 |
| `actor` | 행위자 ID와 관계(`self`, `trusted`, `known`, `unknown`, `bot`) | 신뢰. 어댑터가 API의 구조화된 값으로 정한다 |
| `facts` | 종류마다 정한 작은 값(상태, 개수, 작업 이름) | 신뢰 |
| `summary` | 어댑터가 신뢰 필드로만 만든 한 줄 | 신뢰 |
| `payloadRef` | 제3자가 쓴 글(댓글, 메일 본문)의 참조. 크기 제한과 보존 기한이 있다 | 신뢰하지 않음 |
| `causedBy` | 이 이벤트를 만든 Picky 실행 기록의 ID | 신뢰 |

프롬프트에 들어가는 것은 신뢰 필드와 ID뿐이다. `payloadRef`의 본문과 `thread`의 제목은 넣지 않는다. 작업하는 쪽이 필요하면 원천에서 직접 읽고 데이터로 다룬다. PR 넘기기가 이미 그렇게 한다(`host/github/pr-handoff-message.ts`).

### 6.2 이벤트 종류

| 어댑터 | 이벤트 | facts | 스레드 키 | 단계 |
| --- | --- | --- | --- | --- |
| `schedule` | `schedule.due` | 규칙 ID, 예정 시각, 늦은 시간, 합친 횟수 | `schedule:<ruleId>` | B |
| `picky` | `picky.pickle.finished`, `picky.task.finished`, `picky.run.finished` | 세션·Task·실행 ID, 결과 상태 | `pickle:<id>`, `task:<id>`, `run:<id>` | E(기록과 메인 요약에만. 규칙에 쓰는 일은 10절 결정 10) |
| `github` | `github.pr.review_submitted`, `github.pr.comment_added`, `github.pr.ci_failed`, `github.pr.ci_passed`, `github.pr.merged`, `github.pr.closed` | 저장소, 번호, 리뷰 상태, CI 작업 이름, 같은 작업 연속 실패 수 | `github:<owner>/<repo>#<n>` | E |
| `github`(넓힘) | `github.issue.opened`, `github.issue.comment_added`, `github.review.requested` | 저장소, 번호 | 같은 형식 | F |
| `calendar` | `calendar.event.upcoming`, `calendar.event.invited` | 시작까지 남은 분, 응답 상태 | `calendar:<eventId>` | F |
| `mail` | `mail.thread.received` | 보낸 사람 관계, 라벨 | `mail:<threadId>` | F |
| `fs` | `fs.path.changed` | 감시 루트, 바뀐 종류 | `fs:<root>` | F |

종류마다 facts 스키마를 zod로 정하고 `contracts/triggers/`에 픽스처를 둔다. Swift와 TypeScript가 같은 픽스처를 읽는다.

### 6.3 어댑터

```ts
interface TriggerAdapter {
  manifest(): AdapterManifest; // 이벤트 종류, facts 스키마, 거를 수 있는 필드, 설정 스키마, 읽기 예산
  start(ctx: AdapterContext): void;
  stop(): Promise<void>;
  health(): AdapterHealth; // 연결, 마지막 성공, 연속 실패, 읽기 단계, 커서
}

interface AdapterContext {
  emit(events: TriggerEventInput[], cursor: unknown): Promise<void>; // 이벤트와 커서를 한 트랜잭션에
  cursor(): unknown;
  clock: HostClock;
  budget: ReadBudget; // 자동 읽기 몫, 사용자 요청 우선
  payloads: { put(text: string): PayloadRef };
  log: Logger;
}
```

- 이벤트 저장과 커서 이동을 한 트랜잭션에 묶는다. 재시작해도 같은 이벤트를 두 번 받지 않는다(`dedupeKey` 고유 색인).
- 어댑터는 Host 안에서 돈다. Pi SDK를 import하지 않는다(Host 가드).
- PR 지켜보기의 일반 부품(읽기 대기열, 자동 읽기 몫, 주기 단계)을 꺼내 공용으로 만든다.
- 웹훅처럼 밀어 주는 원천은 중계 서버가 생긴 뒤 `emit`을 부르는 수신 경로로 붙인다(기획서 B §9.3).

### 6.4 규칙

트리거를 어댑터에 붙인다는 것은 규칙의 `on`이 어댑터 인스턴스와 그 이벤트 종류를 가리킨다는 뜻이다. 한 어댑터에 규칙을 여러 개 붙일 수 있고, 연결 카드와 규칙 화면이 붙은 규칙을 보여 준다.

| 필드 | 뜻 |
| --- | --- |
| `on` | 어댑터 인스턴스, 이벤트 종류, 스레드 키(정확히 또는 접두어), facts 조건(선언된 필드와 연산자 `=`, `in`, `prefix`, `>`), 행위자 관계 |
| `condition` | 셸 검사(`exit`, `changed`). 없어도 된다 |
| `batch` | 묶음 창(예: 2분)과 최대 개수 |
| `limits` | 하루 상한, 연속 실패 시 멈춤, 쉬는 시간 |
| `action` | 대상(지정한 Pickle, 새 Pickle, Task, 메인, 우편함만), 지시 문장, 붙일 맥락(이벤트 요약과 ID) |
| `delivery` | 결과 알림(5.3의 표) |
| `mode` | `off`, `observe`(했을 일만 기록), `auto` |
| `mandate` | 허용 범위, 외부 행동(발송, push, 삭제, 기기 조작) 전에 확인할지 |
| `owner`, `createdBy`, `revision` | 만든 사람과 경로(Hub, 대화의 어느 세션), 버전 |

- **구독은 스레드를 고정한 규칙이다.** PR 지켜보기의 자동관리는 `on.thread = github:owner/repo#812`, `action.target = 그 Pickle`, 지시 문장 = 대응 방식인 규칙이다. 수퍼하네스 계획의 Subscription을 따로 두지 않아 개념이 하나 준다.
- **기본 모드.** 시간 규칙은 지금처럼 바로 `auto`다. 에이전트가 외부 이벤트 규칙을 만들면 `observe`로 시작한다. 같은 턴에서 사용자가 바로 켜라고 했으면 `auto`로 만든다. 위임 결정이 "사용자가 시작한 턴에서만 생성"을 검사하는 것과 같은 방식이다. 10절 결정 5.
- **행위자 기본값.** 쓰기 행동이 있는 규칙은 행위자가 `self`나 `trusted`일 때만 돈다. GitHub의 `trusted`는 저장소에 쓰기 권한이 있는 사람이다(`authorAssociation`). 수퍼하네스 계획 4.2의 위험이 여기서 닫힌다.
- **모델 판단 단계는 따로 두지 않는다.** 걸러진 이벤트를 받은 작업자가 할 일이 없다고 보면 `dropped`로 보고하고 조용히 끝난다. 원문의 두 단계 필터 가운데 느린 경로를 작업자의 첫 판단으로 대신한다. 메인이 판단해야 하는 규칙은 대상을 메인으로 둔다.

### 6.5 실행 기록

규칙이 울릴 때마다 실행 기록이 하나 생긴다. 상태는 5.3절과 같다. `observe` 규칙은 `observed`로 남고 대상에 아무것도 보내지 않는다. 실행 기록은 이벤트 ID, 규칙 revision, 대상(Task ID, Pickle 세션 ID와 완료 ID), 보고 요약, 산출물을 가리킨다. Recall로 규칙에서 실행, Pickle 턴, 결과까지 따라갈 수 있다.

### 6.6 안전장치

- **고리 막기.** Picky 실행이 만든 이벤트(`causedBy`)는 같은 규칙을 다시 울리지 않는다. 다른 규칙을 거쳐 돌아오는 고리는 세 단계에서 끊는다.
- **하루 상한과 연속 실패 정지.** PR 지켜보기의 값(하루 30회, 같은 CI 작업 5회 연속)을 기본값으로 쓴다.
- **전체 예산.** 일정·트리거 Task는 동시에 2개까지(5.3), 시간당 실행 수에도 상한을 둔다. 실행량은 기획서 B F24의 사용량 표시에 들어간다.
- **외부 행동.** 외부 이벤트로 시작한 실행의 발송, push, 삭제, 기기 조작은 사용자 확인 뒤에 둔다(수퍼하네스 계획 결정 3).
- **CLI 권한.** 트리거로 시작한 Task worker는 지금 Task worker의 `picky` 명령 허용 목록(`domain/task-worker-cli-policy.ts`)을 그대로 쓴다.

### 6.7 관리 인터페이스

Host 프로토콜 `triggers`(어댑터 목록과 상태, 규칙, 실행 기록) 하나를 네 곳이 쓴다.

| 어디서 | 무엇을 |
| --- | --- |
| 대화 | 사용자가 말하면 에이전트가 `trigger` 도구로 규칙을 만들고, 대화에 규칙 카드(무엇이 오면, 누가, 무엇을, 모드)를 띄운다. 카드에서 모드를 바꾼다. 기획서 B §9.1의 "Pi가 대화에서 Routine을 작성하고, 사용자는 같은 정의를 패널에서 고친다"와 같다 |
| Hub | 지금의 예약 캘린더를 넓힌다. 예약(시간 규칙, 예약 메시지, 알람, 우편함 예약), 규칙(어댑터별, 모드, 최근 실행, 상태), 실행 기록(규칙과 상태로 거르기, "했을 일" 포함). 연결 카드(GitHub, Google)에는 그 어댑터에 붙은 규칙 수와 바로가기를 둔다 |
| Pickle | 대화 메뉴와 도크에 이 Pickle을 대상으로 한 규칙을 보여 준다. 지금의 PR 칩과 시계 링이 하는 일을 넓힌 것이다 |
| CLI·폰 | `picky trigger-list`, `trigger-mode`, `trigger-runs`(메인은 `--from-main`). 폰은 목록과 모드 바꾸기부터 한다 |

- 규칙 편집 화면은 어댑터 manifest로 그린다. 어댑터마다 화면을 따로 만들지 않는다. 데몬은 이벤트 종류와 필드를 코드로 보내고 앱이 사용자 언어로 그린다. Gmail 확인 문구를 `presentation` 코드로 다시 그리는 방식과 같다(`docs/connectors.md`).
- "최근 이벤트로 맞춰 보기"는 저장된 최근 이벤트에 규칙을 대 보고 무엇이 걸렸을지만 보여 준다. 아무것도 실행하지 않는다. 시간 규칙의 "지금 실행"은 실제 실행이다. 기획서 B §9.2는 테스트 실행을 dry-run이라고 표시하지 말라고 했다.
- 화면 이름은 `picky-ux-writing` 스킬로 정한다. `design/UX_WRITING.md`는 "자율 루틴"과 "공유 기억"을 출시 전 금지 표현으로 둔다. "예약"은 이미 쓰는 말이고 "트리거"는 기준이 없다.

### 6.8 PR 지켜보기 옮기기

| 지금 | 트리거 평면에서 |
| --- | --- |
| `GithubFollowService`의 읽기 순서(알림 피드, GraphQL 묶음) | `github` 어댑터 |
| `observe()`, `isHumanActivity` | 어댑터가 이벤트와 행위자 관계를 만든다. 사람 판정에 `authorAssociation`을 더한다 |
| PR별 자동관리 스위치와 대응 방식 | 스레드를 고정한 규칙의 `mode`와 지시 문장 |
| 2분 묶음, 하루 30회, 같은 CI 작업 5회 | 규칙의 `batch`와 `limits` |
| `pr-handoff-message.ts`의 봉투 | 규칙 실행의 공통 봉투 |
| PR 칩, 팝오버, Hub 카드 | 그대로 둔다. 데이터 출처만 규칙으로 바꾼다 |

동작을 바꾸지 않는 이동이다. 기존 테스트 2,888줄과 픽스처 54개가 그대로 통과해야 한다. `authorAssociation` 검사는 이 이동을 기다리지 않고 먼저 넣는다(수퍼하네스 계획 8절).

## 7. 작업 보드 (공용 세션 저장소)

### 7.1 항목

| 종류 | 무엇 | 키 | 수명 |
| --- | --- | --- | --- |
| `note` | 조사 결과, 결정, 알아낸 것 | 없음 | 사람이나 작성자가 내릴 때까지. 프로젝트 범위 항목은 남는다 |
| `fact` | 확인한 사실과 그 시각("staging 응답 없음", "최신 릴리즈 0.19.11") | 범위 안에서 고유 | `recheckAfter`가 지나면 낡음으로 보인다 |
| `claim` | 지금 쥐고 있는 것(폴더, worktree, 빌드 캐시, PR) | 범위 안에서 고유 | 만료 시각, 쥔 세션이 끝나거나 잠들면 풀린다 |
| `handoff` | 다른 세션에 넘기는 자료(목표, 상태, 바뀐 파일, 실행한 확인, 남은 일) | 받는 쪽 | 받는 쪽이 읽거나 그 일이 끝나면 내려간다 |

항목마다 제목, 요약(200자), 본문(최대 64KB), 작성자(세션, 실행, Task), 신뢰 표시, 링크, revision을 둔다. 고칠 때는 revision이 맞아야 한다. 먼저 쓴 쪽의 내용을 모르고 덮지 않게 한다.

### 7.2 범위

- 프로젝트: Memory Layer와 같은 규칙으로 정한 프로젝트 ID다. origin remote, 첫 커밋, 경로 해시 순서다(`features/memory-dreaming/project-of-cwd.ts`).
- Pickle, 스레드(예: PR 하나), 사용자 전체.
- 세션은 기본으로 자기 프로젝트, 자기 Pickle, 자기가 다루는 스레드, 사용자 전체를 본다. 메인은 모두 본다.

### 7.3 도구

- `board`: `post`, `update`, `claim`, `release`. 쓰기만 한다.
- 읽기는 Recall로 한다(8절). `recall({ kinds: ["board"], scope: "project" })`처럼 거른다.
- 도구는 우편함과 같은 길로 Host에 간다. `picky.db`에 쓰는 쪽은 Host 하나다.

### 7.4 턴마다 보이는 것

턴 입력 끝에 몇 줄을 붙인다. 붙일 것이 없으면 아무것도 붙이지 않는다.

- Pickle: 같은 저장소에서 다른 세션이 쥔 클레임, 나에게 온 인계, 내가 쓴 사실 중 낡은 것. 최대 8줄.
- 메인: 지난 턴 뒤에 일어난 일(Pickle 완료, 규칙 실행, 새 인계)의 ID와 한 줄 요약. 최대 12줄. 수퍼하네스 계획 7.1의 사건 기록이다.

시스템 프롬프트에는 넣지 않는다(3절 7번). 줄 수와 캐시 적중률은 단계 D에서 잰다.

### 7.5 클레임

수퍼하네스 계획 7.10의 임대를 클레임으로 만든다.

- Host는 세션 수명을 안다. 세션이 끝나거나 child가 잠들거나 Pickle이 보관되면 그 세션의 클레임을 푼다. 만료가 지난 클레임은 Host 시계가 거둔다.
- 다른 세션이 같은 키를 쥐고 있으면 `claim`은 거절되고 쥔 세션, 이유, 만료 시각을 돌려준다.
- 클레임은 권고다. 막지 않고 알린다.
- Pickle이 git 저장소 안의 작업 폴더에서 첫 턴을 시작하면 Host가 `folder:<경로>` 클레임을 대신 잡는다. 여러 Pickle이 함께 쓰는 기본 작업 폴더(`pickleAgent.defaultCwd`)는 잡지 않는다. 지금은 두 Pickle이 같은 저장소 폴더를 써도 알아챌 방법이 없다. 겹치면 앱이 대화에 한 줄로 알린다(문구는 UX 스킬로 정한다).
- 빌드 캐시처럼 에이전트만 아는 자원은 에이전트가 `claim`으로 잡는다.

### 7.6 기억과의 관계

- 기억에는 지금처럼 오래 맞는 것만 남긴다. 보드의 `note`는 사용자가 Hub에서 기억으로 올리거나 dreaming이 제안한다. dreaming의 입력(지금은 압축 요약과 보관한 Pickle, `docs/memory-dreaming.md`)에 만료되거나 보관된 보드 항목을 더한다.
- 기억으로 올린 항목은 원래 보드 항목과, 그 항목을 쓴 대화로 링크된다.
- 지금 기억에 들어 있는 작업 상태를 보드로 옮기자는 제안은 dreaming의 새 원칙으로 넣을 수 있다. 자동으로 옮기지는 않는다.

### 7.7 신뢰와 보존

- 외부 이벤트로 시작한 실행이 쓴 항목에는 "신뢰하지 않음"이 붙는다. 다른 세션의 턴 입력이나 Recall 결과에 보일 때 인용 블록으로 감싼다.
- Pickle을 지우면 그 Pickle 범위의 항목과 클레임을 지운다. 프로젝트 범위 항목은 남긴다.

## 8. 대화 기록과 Recall

2026-11-04 사용자가 정했다. Picky가 대화 기록을 SQLite로 갖는다. Pickle을 지워도 기록은 남기고, `~/.pi` 안에는 세션을 두지 않고, 대화를 찾는 전용 도구와 SQL을 지원한다. Recall은 이 기록 위에 선다.

### 8.1 대화 기록과 대화 파일

Picky의 대화 기록과 Pi의 대화 파일은 하는 일이 다르다.

| | 대화 기록(`Host/history.db`) | 대화 파일(Pi JSONL) |
| --- | --- | --- |
| 담는 것 | 말(사용자 메시지, 답, 압축 요약). Pickle의 제목, 최종 답, 요약, 산출물 목록. 도구 이름과 성공 여부 | Pi가 이어 가기, 압축, 되감기에 쓰는 전부. 도구 인자와 결과, 이미지, thinking |
| 쓰는 쪽 | Host의 기록 워커 하나. 데몬은 턴이 끝날 때 새 항목을 Host에 보낸다 | 그 세션을 돌리는 데몬(Pi SDK) |
| 수명 | 사용자가 지울 때까지(8.3) | 세션이 살아 있는 동안. Pickle을 지우면 함께 지운다 |
| 위치 | Picky 지원 폴더의 `Host/` | Picky 지원 폴더(8.2) |

- Pi가 SQLite에 직접 쓰게 하지 않는다. Pi SDK의 `SessionManager`는 내부 메서드(`_persist`, `_rewriteFile`)에서 파일에 바로 쓰고, 이어 가기와 압축과 되감기가 그 파일을 읽는다(SDK `dist/core/session-manager.js`). 이것을 바꾸려면 SDK 내부를 패치하고, SDK를 올릴 때마다 다시 맞춰야 한다. 대화 파일은 Pi의 형식 그대로 두고, 기록은 Picky의 것으로 따로 쌓는다.
- 항목은 Pi 항목 ID와 부모 ID로 넣는다. 같은 항목을 다시 보내도 한 번만 남는다. Host는 세션마다 어디까지 받았는지(커서)를 두고, child가 턴 중에 죽으면 다음에 시작할 때 커서부터 다시 보낸다.
- 메인 턴의 사용자 메시지는 Picky가 붙인 맥락을 빼고 사용자가 한 말만 남긴다. 지금 `conversation_history`가 쓰는 `mainUserMessageText`와 같다.
- 쓰기 전에 비밀값을 가린다(`features/memory-dreaming/principles.ts`의 `redactSecrets`). 이미지는 남기지 않고 개수만 적는다.
- 되감기로 잘린 가지는 기록에 표시하고 검색에서 뺀다.

### 8.2 대화 파일을 `~/.pi` 밖으로

기획서 B §7.1은 사용자 Pi 디렉터리를 Picky의 상태 저장소로 쓰지 않는다고 정했다. 대화 파일부터 옮긴다. `~/.pi/agent`의 설정, 확장, MCP 설정은 지금처럼 쓴다. 그것을 Picky 전용으로 나누는 일은 기획서 B 단계 3이다.

- 새 대화 파일은 Pickle이면 자기 폴더(`sessions/<id>/transcripts/`), 메인이면 `main-agent/transcripts/`에 만든다. Task는 지금처럼 `main-tasks/<id>/`다. `SessionManager.create(cwd, sessionDir)`에 폴더를 넘기면 된다(`runtime/pi-sdk-runtime.ts`). 다시 열 때 `SessionManager.open`은 파일이 있는 폴더를 세션 폴더로 쓰므로, 이어 가다가 새 파일이 생겨도 같은 폴더에 남는다(SDK `session-manager.js`의 `open`).
- Pickle 폴더 안에 두면 `deleteSession`이 폴더째 지울 때 대화 파일도 함께 지워진다(`session-store.ts`).
- 번들 서브에이전트 제공자는 `~/.pi/agent/sessions/subagents/`에 쓴다(`agentd/vendor/async-task-providers/packages/subagent/session.ts`의 `getSubagentSessionDir`). Picky가 띄운 세션에서는 부른 세션의 폴더 아래에 쓰도록 벤더 사본을 고치고, 로컬 수정을 그 폴더의 `PROVENANCE.txt`에 남긴다.
- 터미널 이어 하기 명령은 파일 경로를 직접 넘기므로(`pi --session <경로>`, `Picky/Sessions/PickyTerminalOverlay.swift`) 그대로 동작한다. 이 명령은 기획서 B 단계 3에서 없앤다.
- 사용자 Pi의 이어 하기 목록에 Pickle 대화가 끼지 않는다. 메인 대화 검색이 같은 폴더에 섞인 Pickle 파일을 첫 메시지로 걸러 내던 일도 필요 없어진다.

이미 있는 파일은 다음과 같다. 2026-11-04 이 Mac의 `~/.pi/agent/sessions/`를 첫 사용자 메시지의 표식(`# Picky Pickle task`, 메인 시작 안내 문장)으로 나눠 셌다. 표식은 파일 끝까지 찾았다. 앞부분 512KB만 본 첫 측정은 지운 Pickle의 파일을 982개로 낮게 셌다.

| 종류 | 파일 | 크기 | 처리 |
| --- | --- | --- | --- |
| 살아 있거나 보관한 Pickle의 대화 | 155개 | 380MB | 그 Pickle의 child가 다음에 시작할 때, 런타임을 열기 전에 자기 폴더로 옮기고 `piSessionFilePath`를 고친다 |
| 지운 Pickle이 남긴 대화(가리키는 Picky 기록 없음) | 1,110개 | 2.3GB | 말을 기록으로 가져온 뒤, 사용자 확인을 받아 지운다(10절 결정 14) |
| 지난 메인 대화 | 207개 | 714MB | 말을 기록으로 가져온 뒤 같은 확인으로 지운다 |
| 지금 메인 대화 | 1개 | 5.7MB | 다음 메인 세션부터 새 위치에 만든다 |
| 서브에이전트 폴더 | 14,906개 | 5.3GB | Picky와 사용자 Pi가 같은 폴더에 써서 가릴 수 없다. 건드리지 않는다 |
| Picky 표식이 없는 대화 | 4,527개 | 7.1GB | 사용자 Pi의 대화로 보고 건드리지 않는다 |

- 정리는 Hub에서 한 번 묻는다(10절 결정 14). 기록으로 가져온 말의 양과 지울 파일의 수와 크기를 보여 주고, 사용자가 확인하기 전에는 아무 파일도 지우지 않는다. 기록으로 가져오지 못한 파일은 확인해도 지우지 않는다.
- 이미 있는 파일을 옮기거나 지우는 일은 Cron 이전(5.7) 뒤에 한다. 지금 Cron 패키지의 세션 job이 대화 파일 경로(`sessionFile`)로 세션을 가리키기 때문이다.
- 알려진 한계 둘. 터미널에서 이어 쓰던 파일이라도 그 Pickle을 지웠으면 정리 대상에 들어간다. 말은 기록으로 가져온 뒤라 남는다. 또 child가 파일을 옮기는 순간 터미널 Pi가 그 파일에 쓰고 있으면, 그 Pi는 옛 경로에 새 파일을 만든다. Pi는 항목을 쓸 때마다 경로로 파일을 연다(`appendFileSync`). 같은 파일을 둘이 쓰면 지금도 생기는 문제다.

### 8.3 Pickle을 지울 때

지우는 쪽은 child가 깨어 있으면 child, 아니면 primary다.

1. 대화 파일을 커서부터 끝까지 읽어 남은 항목을 Host에 보내고, 기록됐다는 답을 받는다. 터미널에서 이어 쓴 항목도 들어간다.
2. Pickle의 마지막 상태를 기록에 남긴다. 제목, 작업 폴더, 프로젝트, 만든 시각, 보관한 시각, 지운 시각, 최종 답, 요약, 산출물 목록이다.
3. Hub 통계가 사용량을 옮겨 둔다. Task 대화 파일을 지울 때 `preserveTaskUsage`로 하는 일과 같다(`application/hub-statistics-service.ts`).
4. 대화 파일과 Pickle 폴더를 지운다. 되감기로 잘린 가지의 기록도 이때 지운다.

- 1~3 가운데 하나라도 실패하면 지우지 않는다.
- 지우는 대화 파일은 Picky가 만든 것뿐이다. 핸드오프로 고정한 Pickle이 가리키는 사용자 Pi의 파일은 지우지 않는다.
- 30일 자동 삭제와 "모두 삭제"도 같은 순서를 따른다.
- 남는 양: 2026-11-04 이 Mac의 Pickle 대화 1,265개(2.7GB, 2026-05부터 쌓임)에서 말(사용자 메시지, 답, 압축 요약)은 29MB로 1.1%였다. 도구 결과가 1.9GB로 69.4%였다(스크린샷 포함).
- 기록은 기본으로 계속 둔다(10절 결정 15). Hub에 기록이 차지하는 크기, 보존 기간(기본은 기한 없음), 기록 지우기를 둔다. 보존 기간은 메인과 Pickle의 기록에 함께 쓴다.
- 보존 기간은 보관한 Pickle을 30일 뒤 지우는 설정과 따로 간다. 그 설정이 Pickle을 지워도 말은 기록에 남는다.
- "기록까지 지우기"를 따로 둔다. Pickle 하나는 삭제 확인에서, 전체는 Hub에서 고른다.

출시하는 커밋에서 함께 고칠 문구:

| 위치 | 지금 | 바꿀 내용 |
| --- | --- | --- |
| `picky-day/src/content/docs/privacy.md`, `ko/privacy.md`의 "What stays on your Mac" | Pickle을 지우면 Picky의 파일은 지워지지만 Pi의 세션 파일(`~/.pi/agent/sessions`)은 남을 수 있다 | 대화 파일은 Picky 폴더에 있고 Pickle과 함께 지워진다. 말은 Mac의 대화 기록에 남는다. 기록은 따로 지우거나 Hub에서 보존 기간을 정할 수 있다 |
| `docs/user-manual.md`의 보관한 Pickle 영구 삭제 | 영구 삭제, 되돌릴 수 없음 | 말이 기록에 남는다는 것, 기록까지 지우는 길, 보존 기간 |
| 삭제 확인 문구(`hud.archivedList.confirmDeleteAllMessage`, `settings.pickle.archiveAutoDelete.note` 등) | "영구 삭제해요", "되돌릴 수 없어요" | 같은 내용. 문구는 `picky-ux-writing` 스킬로 정한다 |

### 8.4 색인하는 것

Pickle(제목, 최종 답), 대화 묶음(기록의 말, Pi 항목 ID), 압축 요약, Task(요약, 보고), 위임 결정, 규칙과 실행 기록, 이벤트와 스레드(신뢰 요약만), 보드 항목, 기억 항목, 산출물, 우편함 항목.

### 8.5 만드는 방법

- **말은 기록에서.** 기록 워커가 말을 넣을 때 같은 트랜잭션에서 FTS 색인에도 넣는다.
- **다른 원본은 각자 보낸다.** primary는 Task와 기억 파일을 보낸다. 기억 파일은 Memory Layer 패키지가 직접 쓰므로 primary가 수정 시각을 보고 바뀐 파일만 다시 읽는다. 규칙, 실행 기록, 이벤트, 보드는 Host가 스스로 넣는다.
- **처음 채우기.** 이미 있는 대화 파일(8.2의 표)과 Task는 primary가 조용할 때 조금씩 기록과 색인으로 가져온다. dreaming과 같은 조건(모든 대화가 30분 쉬었고 실행 중인 Pickle이 없음)을 쓴다.
- **모델을 부르지 않는다.** 이미 있는 요약(압축 요약, 최종 답, Task 보고, dreaming이 보관한 Pickle을 요약한 결과)을 쓰고, 없으면 앞부분을 잘라 쓴다.
- **비밀값을 가린다.** 말(8.1)과 마찬가지로 다른 원본의 요약도 넣기 전에 `redactSecrets`를 거친다.
- Host는 받은 것을 기록 워커 스레드에서 `history.db`에 쓴다(4.3).

### 8.6 링크

| 관계 | 예 |
| --- | --- |
| `part_of` | 대화 묶음에서 Pickle로, 실행 기록에서 규칙으로 |
| `produced` | 실행 기록에서 Task로, Task에서 산출물로 |
| `about` | 이벤트에서 스레드로, Pickle에서 PR로 |
| `handed_to` | Task에서 Pickle로, 인계 항목에서 받는 세션으로 |
| `answers` | 실행 기록에서 그것을 울린 이벤트로 |
| `derived_from` | 기억에서 그 기억을 남긴 대화 묶음으로, 보드 항목에서 그것을 쓴 실행으로 |
| `mentions` | 본문에 나온 ID와 URL을 자동으로 이은 것 |

`derived_from`은 이렇게 만든다. `memory_remember`가 성공하면 그 세션을 가진 데몬이 도구 인자(범위, 주제, 제목)와 Pi 항목 ID를 Host에 보내고, 색인이 그 기억 항목과 대화 묶음을 잇는다.

### 8.7 대화 찾기와 SQL

`recall`이 대화를 찾는 전용 도구다. 하나로 세 가지를 한다.

| 호출 | 돌려주는 것 | 크기 |
| --- | --- | --- |
| `recall({ query, kinds?, scope?, since?, until? })` | 최대 8건. ID, 종류, 제목, 요약, 시각, 이웃 링크 최대 3개, 신뢰 표시 | 약 2.5KB |
| `recall({ id })` | 그 객체의 요약, 이웃 링크 전부(페이지 단위), 본문 앞부분과 이어 읽을 `ref` | 약 3KB |
| `recall({ ref, offset })` | 본문 한 페이지 | 2,000자(`task_context`와 같은 값) |

- 메인의 `conversation_history`는 `recall`로 바꾼다(10절 결정 7). 메인 런타임 계약과 vcc 압축 프롬프트의 안내 문장도 함께 고친다.
- Pickle에도 `recall`을 붙인다. 지금 Pickle에는 다른 세션을 볼 도구가 없다.
- Task worker는 `task_context`를 그대로 쓰고, `recall`은 자기 프로젝트 범위로 읽기만 한다.
- 말은 Host가 기록에서 준다. 살아 있는 세션의 도구 결과처럼 대화 파일에만 있는 것은 요청한 데몬이 그 파일을 직접 읽는다. 지운 Pickle에는 말만 남아 있다. `ref`는 권한 경계가 아니다. 에이전트는 읽기 도구로 파일을 직접 열 수 있다.
- 메인이 Pickle의 대화 본문을 읽는 것은 사용자가 그 일을 물었을 때다([수퍼하네스 계획](./super-harness-plan.md) 7.4). `recall`과 SQL 도구의 설명에 이 규칙을 둔다.

**SQL.** 메인은 `history_sql` 도구로 기록에 읽기 전용 SELECT 한 문장을 보낸다. 사용자는 같은 일을 CLI `picky history-sql`로 한다. 정해 둔 뷰만 읽는다. `sessions`, `messages`, `tool_calls`, `compactions`, `tasks`, `runs`, `rules`, `events`, `board`, `artifacts`다. 뷰 이름과 열은 계약이다. 바꾸면 `contracts/history/`의 픽스처를 함께 고친다.

강제하는 방법은 2026-11-04 번들 Node 24.22.2(SQLite 3.53.4)에서 확인했다.

| 장치 | 확인한 것 |
| --- | --- |
| 읽기 전용 연결(`new DatabaseSync(path, { readOnly: true })`) | INSERT가 "attempt to write a readonly database"로 막혔다 |
| 권한 콜백(`setAuthorizer`)으로 SELECT, 허용한 함수, 허용한 뷰의 읽기만 받는다 | 원본 테이블, 서브쿼리로 원본에 닿기, `sqlite_master`, ATTACH, 재귀 CTE가 모두 막혔다. 뷰를 거친 읽기에는 콜백이 그 뷰 이름을 넘겨 준다 |
| 범위는 뷰 정의 안의 `in_scope()` 함수로 건다. Host가 연결마다 부른 쪽의 범위로 이 함수를 등록한다 | 범위 밖 프로젝트의 행이 뷰에서 빠졌다. 함수를 등록하지 않은 연결에서는 "no such function: in_scope"로 뷰가 열리지 않았다 |
| FTS는 내부 테이블(`*_config`, `*_data` 등)과 FTS5가 안에서 쓰는 PRAGMA 둘(`data_version`, `page_size`)을 허용해야 돈다 | `MATCH`가 돌고, 본문은 범위가 걸린 뷰를 거쳐서만 나왔다. 원본 테이블을 읽는 FTS 열은 막혔다. 다만 범위 밖 행의 번호(rowid)는 `MATCH` 결과에 보였다 |
| 시간 제한. 쿼리는 Host가 띄운 별도 프로세스에서 돌리고, 시간이 넘으면 그 프로세스를 끝내고 새로 띄운다 | `node:sqlite`에는 도는 쿼리를 끊는 API가 없다. 워커 스레드는 종료를 요청해도 쿼리가 끝날 때까지 3.3초를 기다렸다. 별도 프로세스는 강제 종료 뒤 2ms 안에 끝났다 |

- 처음 값은 시간 2초, 결과 200행, 16KB, 칸마다 500자다.
- 결과에는 신뢰 표시 열(`trust`)이 함께 나온다. 외부 이벤트로 시작한 실행의 말은 데이터로 다루라는 안내를 도구 설명에 둔다.
- 메인부터 연다(10절 결정 16). Pickle은 `recall` 사용 기록을 본 뒤 정하고, 연다면 FTS 테이블은 빼고 전문 검색은 `recall`로 한다. 범위 밖 행의 번호가 보이기 때문이다. Task worker에는 열지 않는다.

### 8.8 경계마다 ID

- Pickle 완료가 메인에 갈 때 Pickle ID와 산출물 ID를 더한다. 지금은 제목, 상태, 최종 답 전문, 산출물 목록만 간다. 전문을 요약과 ID로 줄일지는 단계 C의 측정 뒤 정한다.
- 규칙 실행, 이벤트 넘기기, 인계 항목도 같은 형식으로 보낸다.
- 기억 인덱스 줄(`- [scope/tier] topic/title`)에 `mem-` ID를 붙이는 일은 Memory Layer가 외부 패키지인 동안 할 수 없다. 기획서 B 단계 3에서 기억을 내장할 때 한다(10절 결정 11).

### 8.9 범위와 순위

- 범위로 먼저 거르고 그다음에 순위를 매긴다(기획서 B §7.6). 범위는 7.2절과 같다.
- FTS 점수가 높을수록, 최근일수록, 같은 프로젝트일수록, 지금 세션에서 링크로 가까울수록 앞에 둔다. 점수가 같으면 정리된 지식인 기억 항목을 앞에 둔다.

### 8.10 한국어 검색

번들 Node 24.22.2의 SQLite 3.53.4에서 메모리 DB로 확인했다. 문서는 "배포 실패 원인은 CI가 깨졌기 때문이다"와 "배포가 끝났다" 두 개다.

| 토크나이저 | 질의 | 결과 |
| --- | --- | --- |
| `unicode61` | `배포` | 첫 문서만 찾는다. "배포가"는 다른 토큰이다 |
| `unicode61` | `배포*`(접두어) | 둘 다 찾는다. 조사가 붙은 낱말을 잡는다 |
| `trigram` | `배포`(두 글자) | 찾지 못한다. 세 글자 이상만 색인으로 찾는다 |
| `trigram` | `"배포 실패"` | 찾는다. 띄어쓰기를 포함한 부분 문자열이다 |
| `trigram` | `LIKE '%배포%'` | 둘 다 찾는다. 세 글자 미만 패턴은 색인 없이 훑는다 |

한국어 낱말은 두 글자가 많고 뒤에 조사가 붙는다. 기본은 `unicode61`로 하고 질의의 낱말마다 접두어 검색을 붙인다. 코드 식별자처럼 낱말 중간을 찾는 경우를 위해 `trigram` 색인을 함께 둘지는 단계 C의 평가 질문으로 정한다.

### 8.11 장기 기억에 닿는 길

Memory Layer는 지금처럼 매 턴 제목 인덱스를 보여 주고 `memory_recall`로 본문을 준다. Recall이 더하는 것은 두 가지다.

1. 기억과 기록을 함께 찾는다. "지난번 pre-push가 왜 막혔지?"를 물으면 기억 항목(규칙)과 그 일을 겪은 대화(근거)가 같이 나온다.
2. 기억에서 근거로 따라간다. 기억 항목에서 `derived_from`으로 그 기억을 남긴 대화 묶음에 가서 그때 주고받은 말을 읽는다. Pickle을 지워도 말은 기록에 남으므로 이 길이 끊기지 않는다. "이 규칙은 왜 생겼나"에 답할 수 있다.

### 8.12 색인 지우기

- 원본 객체(Task, 규칙, 보드 항목)를 지우면 그 색인 행과 링크도 지운다.
- Pickle을 지우면 대화 파일은 지우고 기록과 색인은 남긴다(8.3). "기록까지 지우기"를 고르면 그 Pickle의 기록, 색인 행, 링크를 지운다.
- 기억 항목을 지우면 다음에 파일을 다시 읽을 때 색인에서 빠진다.

## 9. 단계

| 단계 | 산출물 | 다음으로 갈 증거 | 관계 |
| --- | --- | --- | --- |
| 0 측정 | 지금 수치: 기억 항목 수(범위·단계별, 내용은 열지 않음), Cron job과 예약 메시지의 수와 종류, `conversation_history` 호출 수 | 수치가 기록된다 | 수퍼하네스 단계 0 |
| A 기반 | Host 시계와 기존 기능의 이동, 4.4의 가드, 객체 ID 규칙, `history.db`와 기록 워커 | 알람, 우편함, dreaming, GitHub 테스트가 그대로 통과한다. Host 중계 지연 p99가 이전과 같다(`docs/perf-profiling.md` 방식) | |
| A2 Host 분리 | 4.5의 LaunchAgent Host(기본 켜짐), 앱의 재연결과 버전 교체, Host가 만드는 PATH, Host가 띄우는 원격 게이트웨이, Host가 쥐는 잠자기 방지, 끄는 길 | 앱을 끝내도 Host와 실행 중인 Pickle이 남고 다시 뜬 앱이 붙는다. 앱 업데이트 시나리오에서 실행 중인 일이 끝난 뒤 Host가 바뀐다. launchd가 띄운 Host에서 Pickle의 파일 접근 권한을 실제 Mac으로 확인한다 | 수퍼하네스 결정 4. 구현됨(2026-12, 6개 PR): U1~U5(U5: 앱 없는 동안의 동작, 잠자기 방지, 설치된 릴리즈 빌드의 기본 켜짐), U6(Host가 띄우는 원격 게이트웨이와 터널, 앱 없이 쓰는 폰·Telegram), [Host 백그라운드 모드](./host-background-mode.md). 실기(launchd, 실제 폰·터널) 확인은 남았다. 단계 A를 기다리지 않는다(결정 17) |
| B 일정 엔진 | 규칙과 실행 기록 표, Cron과 예약 메시지 포트, `cron`·`delay` 도구, `schedules` 프로토콜, Hub 캘린더 통합, 이전 | 원본에서 녹화한 픽스처를 포트가 통과한다. 실제 Host 하네스에서 네 대상(Pickle, 메인, Task, 예약 메시지)의 가짜 시계 시나리오가 통과한다. 임시 HOME에서 이전 시나리오가 통과한다 | 기획서 B 단계 2(Routine)의 바탕. 단계 3의 내장 Cron을 앞당긴다(10절 결정 1) |
| C 대화 기록과 Recall | 데몬에서 Host로 가는 기록, 새 대화 파일 위치, Pickle 삭제 순서, 이미 있는 파일 가져오기와 정리, 색인, `recall` 도구, 메인의 SQL 도구와 `picky history-sql`, 완료 알림의 ID, 기억 연결 | 임시 HOME의 실제 Host 하네스에서 Pickle을 만들고, 대화하고, 지운 뒤 `~/.pi/agent/sessions/`에 파일이 없고 기록에서 그 Pickle의 말과 최종 답을 찾는다. child가 턴 중에 죽은 뒤 다시 시작하면 빠진 항목이 채워진다. 임시 HOME에 둔 옛 대화 파일을 가져온 뒤, 확인 전에는 아무 파일도 지우지 않고, 확인하면 Picky 표식이 있는 파일만 지운다. SQL 도구는 허용한 뷰 밖의 읽기, 쓰기, ATTACH, 재귀 CTE를 거부하고 시간이 넘으면 끊긴다. 과거 작업에서 답을 아는 평가 질문 30개로 상위 5건 적중률과 호출당 토큰을 잰다. 기준은 재기 전에 숫자로 정한다 | 수퍼하네스 C4 |
| D 작업 보드 | `board` 도구, 클레임(폴더, 빌드 캐시), 인계 항목, 턴 입력 요약, dreaming 연결 | 두 Pickle이 같은 저장소에서 일하는 시나리오에서 겹침을 알린다. 요약을 붙인 뒤에도 메인의 캐시 적중률이 떨어지지 않는다 | 수퍼하네스 C10 |
| E 트리거 평면 | 이벤트 봉투와 픽스처, 어댑터 인터페이스, `picky` 내부 어댑터, GitHub 이동, 규칙 화면, `trigger` 도구와 CLI | GitHub 테스트와 픽스처가 그대로 통과한다. `observe` 규칙의 기록에서 "했을 일"이 보인다 | 수퍼하네스 C3 |
| F 외부 어댑터 | GitHub 넓힘, 일정, 메일 초안, 파일 변경 | 기획서 B F10의 재개 조건 | |

A가 끝나면 B, C, D는 나란히 갈 수 있다. A2는 A를 기다리지 않고 먼저 시작했다(10절 결정 17). B의 이전(5.7)만은 A2를 기다리고, C에서 이미 있는 대화 파일을 옮기거나 지우는 일은 B의 이전 뒤에 한다(8.2). E는 B의 규칙·실행 모델과 C의 색인을 쓴다. 모든 단계는 실행 중인 Picky 앱을 다시 시작하지 않고, 임의 포트와 임시 지원 폴더로 띄운 Host에서 검증한다.

## 10. 결정할 것

| # | 결정 | 추천 | 절 |
| --- | --- | --- | --- |
| 1 | 기획서 B 13.1이 단계 3에 둔 내장 Cron을 이 전략의 단계 B로 앞당길지 | **정함(2026-11-04, 사용자).** 앞당긴다. Cron 내재화가 필요하다. 기획서 B 9.1에 반영했다 | 5 |
| 2 | 앱이 꺼져 있을 때의 예약 실행 | **방향 정함(2026-11-04).** Host를 앱과 따로 켜 둔다(4.5). 앱이 꺼져 있어도 예약이 돈다는 지금의 약속을 지키고, 나중에 Host를 다른 환경으로 옮길 바탕이 된다(사용자 의견). 이전(5.7)은 A2 뒤에 한다. 그 사이 Cron 패키지는 필수 패키지로 Picky가 설치·설정한다(2026-11-05, 사용자 결정) | 4.5, 5.7, 5.8 |
| 3 | 사용자·프로젝트 job을 무엇이 실행할지 | `origin: schedule` Task | 5.3 |
| 4 | 이전 방식 | 사용자 확인 뒤 한 번. 원본 파일은 건드리지 않고 Picky가 설치한 LaunchAgent는 내린다. Picky 밖 Pi 세션의 job은 옮기지 않는다 | 5.7 |
| 5 | 에이전트가 만든 외부 이벤트 규칙의 기본 모드 | `observe`. 사용자가 같은 턴에 켜라고 했을 때만 `auto` | 6.4 |
| 6 | 보드와 기억을 나누고, 보드에서 기억으로 올리는 길 | 나눈다. 올리기는 사람이 하거나 dreaming이 제안한다 | 7.6 |
| 7 | `conversation_history`를 `recall`로 바꿀지 | 바꾼다 | 8.7 |
| 8 | Pickle을 지울 때 Pi 대화 파일도 지울지 | **정함(2026-11-04, 사용자).** 지운다. 그 전에 기록을 마지막 항목까지 맞추고, 말(사용자 메시지, 답, 압축 요약), 최종 답, 요약, 도구 이름, 산출물 목록은 `history.db`에 남긴다. 대화 파일은 Picky 폴더에 두고 `~/.pi`에는 세션을 두지 않는다. "기록까지 지우기"를 따로 둔다 | 8.1~8.3 |
| 9 | 한국어 토크나이저 | `unicode61`과 접두어 검색으로 시작하고 단계 C 평가로 정한다 | 8.10 |
| 10 | Pickle과 Task의 완료 이벤트를 규칙의 `on`에 쓸지(Pickle이 끝나면 다른 Pickle이 시작) | 보류한다. 기록과 메인 요약에만 쓴다. 기획서 B F04·F05의 재개 조건을 따른다 | 6.2 |
| 11 | Memory Layer 내재화 시점 | 기획서 B 단계 3 그대로. 그때까지는 색인이 ID를 붙인다 | 4.1, 8.8 |
| 12 | 화면 이름 | `picky-ux-writing` 스킬로 정한다 | 6.7 |
| 13 | Host를 앱과 따로 켜 두는 모드의 기본값과 끄는 길 | **정함(2026-11-04, 사용자).** 기본 켜짐. 로그인할 때도 시작한다. 끄는 길은 Hub 스위치, 백그라운드까지 끄는 종료, macOS 로그인 항목 셋이다. 메모리 비용은 A2에서 잰다. A2로 구현됨(2026-12): 릴리즈 빌드 기본 켜짐(U5), 세 가지 끄는 길(U3), 앱을 닫아도 원격 접속이 계속 열려 있고 Hub의 원격 끄기나 "백그라운드 작업까지 종료"로 닫힌다(U6) | 4.5 |
| 14 | 지운 Pickle이 남긴 대화 파일(1,110개, 2.3GB)과 지난 메인 대화(207개, 714MB)를 정리할지 | **정함(2026-11-04, 사용자).** 말을 기록으로 가져온 뒤 사용자 확인을 받아 지운다. 서브에이전트 폴더와 Picky 표식이 없는 파일은 건드리지 않는다. Cron 이전 뒤에 한다 | 8.2 |
| 15 | 대화 기록을 얼마나 둘지 | **정함(2026-11-04, 사용자).** 기본은 계속 둔다. 2026-05부터 쌓인 Pickle 대화 1,265개의 말이 29MB였다. Hub에 보존 기간과 기록 지우기를 둔다 | 8.3 |
| 16 | SQL 도구를 누가 쓸지 | **정함(2026-11-04, 사용자).** 메인부터 연다. Pickle은 `recall` 사용 기록을 본 뒤 정하고, 연다면 FTS는 뺀다. Task worker에는 열지 않는다 | 8.7 |
| 17 | A2를 단계 A(Host 시계) 뒤에 할지 | **정함(2026-12-10, A2 지휘 세션, 사용자가 반대하지 않음).** 기다리지 않고 먼저 한다. 코드상 의존이 없다. 나머지 지휘 세션 결정(D1~D6)은 [Host 백그라운드 모드](./host-background-mode.md)에 있다 | 4.5, 9 |

## 11. 하지 않는 것

- 기록이나 색인을 Picky 서버로 보내기.
- 사용자용 전역 검색 화면. 기획서 B F19(보류)다. Recall은 에이전트의 도구이고, 사람은 CLI(`picky history-sql`)로 기록을 읽는다.
- Pi가 SQLite에 직접 쓰도록 SDK 내부를 고치기(8.1).
- 모든 이벤트를 모델이 판단하는 상시 감시.
- Room과 봇 사이 인계(기획서 B F04·F05).
- 단계 3 전에 Memory Layer 파일 형식을 바꾸기.
- 중계 서버 전에 웹훅을 받기.
- 원본 Cron 패키지와 Picky 포트를 함께 유지보수하기.
- Pickle 카드 JSON(`sessions/<id>/<id>.json`)을 `history.db`로 옮기기. 2026-11-04 이 Mac에 336개(127MB, 가장 큰 것 11.8MB)가 있고, 바뀔 때마다 파일 전체를 다시 쓴다. 옮길 만하지만 Pickle마다 child가 자기 파일을 쓰는 구조를 바꾸는 일이라 따로 다룬다.

## 부록 A. 지킬 Cron 동작

원본 패키지 0.6.0의 동작이다. 포트의 픽스처와 시험이 이것을 확인한다.

1. 밀린 반복 job은 한 번만 돌고, 건너뛴 시각은 다시 돌리지 않는다. 다음 시각은 실행이 끝난 시각부터 계산한다(`daemon.mjs`).
2. 밀린 한 번짜리 job은 늦게 한 번 돌고 history로 간다.
3. 완료된 한 번짜리 job의 ID는 history에 남아 다시 쓰이지 않는다(`store.ts`).
4. job ID는 `[a-zA-Z0-9._-]`만 받고, 프롬프트 경로는 prompts 폴더 안으로 제한한다.
5. guard 건너뜀은 실행 기록과 `lastRunAt`을 남기지 않는다.
6. guard exit 1은 건너뜀이고 오류가 아니다. 그 밖의 결과(exit 2 이상, 시간 초과, 실행 실패)는 오류로 연속 횟수를 올린다. 3회 이상이면 막힌 job으로 보인다.
7. `changed` 모드는 exit 0이고, stdout이 비어 있지 않고, SHA-256이 지난번과 다를 때만 실행한다. 해시는 성공한 실행 뒤에만 바꾼다.
8. 세션 전달의 받음(`queued`, `settled`)은 작업 성공이 아니다.
9. 요청을 보낸 뒤 응답이 없으면 다시 보내지 않는다.
10. 실행마다 프롬프트 복사본을 만들고 원본은 건드리지 않는다. guard 출력은 복사본에만 붙이고(16KB까지), 데이터이지 지시가 아니라는 안내를 단다.
11. guard는 `/bin/sh -c`로 job의 작업 폴더에서 별도 프로세스 그룹으로 돈다. 기본 60초, 최대 120초다.
12. 헤드리스 실행은 기본 10분 제한, SIGTERM 뒤 5초에 SIGKILL이다. 포트에서는 Task의 시간 제한과 정지로 바뀐다.
13. job의 scope는 바꿀 수 없다. 다른 scope가 필요하면 새로 만든다.
14. 같은 세션에는 전달이 한 번에 하나만 간다.
15. 예약 메시지는 그 세션이 쉬면 바로, 일하는 중이면 후속 입력으로 간다. 밀린 예약 메시지는 세션이 준비된 뒤 한 번 간다.
16. 프로젝트 ID는 origin remote, 첫 커밋, 경로 해시 순서로 정한다(`project-id.ts`).

## 부록 B. 바뀌는 코드

| 지금 | 바뀐 뒤 | 단계 |
| --- | --- | --- |
| `application/cron-package-lifecycle.ts`(397줄) | 이전 때 LaunchAgent를 내리는 데 쓰고, 이전이 끝나면 지운다 | B |
| `host/cron-session-delegates.ts`(278줄), `domain/cron-session-delegate.ts`(65줄) | 지운다. Host가 직접 전달한다 | B |
| `features/cron-jobs/`(117줄) | 트리거 기능의 규칙 삭제로 바꾼다 | B |
| `domain/delayed-action-store.ts`(93줄), `host/scheduled-message-wake.ts`(128줄) | 지운다. 예약 메시지가 Host 규칙이 된다 | B |
| `domain/curated-package-safety.ts`의 Cron 항목 | 지운다 | B |
| Swift `PickyCronJobReader.swift`, `PickyCronSessionScheduleStore.swift`, `PickyCronJobRecovery.swift`(합계 736줄) | `schedules` 프로토콜 클라이언트로 바꾼다 | B |
| `features/alarms/alarm-service.ts`, `host/inbox-service.ts`, `features/memory-dreaming/dreaming-service.ts`, `host/github/follow-service.ts`의 타이머 | Host 시계를 쓴다 | A |
| `runtime/main-conversation-history-tool.ts` | `recall` 도구로 바꾼다 | C |
| `runtime/pi-sdk-runtime.ts`의 `SessionManager.create(cwd)` | 세션 폴더를 넘긴다(Pickle은 자기 폴더, 메인은 `main-agent/transcripts/`) | C |
| `session-store.ts`의 `deleteSession`, `application/archived-session-purge.ts` | 지우기 전에 기록을 맞추고 사용량을 옮긴다(8.3) | C |
| `application/hub-statistics-service.ts` | Pickle 대화 파일을 지우기 전에 사용량을 기록한다(`preserveTaskUsage`와 같은 방식) | C |
| `agentd/vendor/async-task-providers/packages/subagent/session.ts` | 서브에이전트 대화 파일을 부른 세션의 폴더에 쓴다. 로컬 수정은 `PROVENANCE.txt`에 남긴다 | C |
| `features/memory-dreaming/archive-sources.ts`, `runtime/vcc/archive-summary.ts`, `application/pi-session-syncer.ts`, `application/pinned-session-source.ts` | 옮긴 대화 파일이나 기록을 읽는다 | C |
| `prompt-builder.ts`의 Pickle 완료 프롬프트 | Pickle ID와 산출물 ID를 더한다 | C |
| `host/github/` | `github` 어댑터와 스레드 고정 규칙으로 옮긴다 | E |
| `agentd/src/parent-watchdog.ts`, `host/adoption.ts`, `Picky/PickyAgentDaemonLauncher.swift` | Host가 앱 종료로 끝나지 않고, 앱은 돌고 있는 Host에 붙는다 | A2 |
| 새로 | `host/clock/`, `host/triggers/`, `host/board/`, `host/history/`(기록, 색인, SQL 실행 프로세스), `runtime/picky-{cron,delay,trigger,board,recall,history-sql}-extension.ts`, `contracts/{schedule,triggers,board,history}/` | A~E |
