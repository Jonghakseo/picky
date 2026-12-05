# Google Workspace MCP 의무화 대응

_작성: 2026-11-27. 상태: 분석과 실측(2026-12-05, 4.4). 구현은 아직 시작하지 않았다._

Google이 2026-11-24 Workspace MCP 서버 8개를 GA로 내고, Google APIs 약관에 [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools)을 추가했다. 2027-02-01부터 AI 에이전트나 AI 하네스가 Workspace 데이터에 접근하려면 Google MCP 서버나 공식 CLI(`gwscli`)를 거쳐야 한다. Picky의 Google 연결([connectors.md](connectors.md))은 에이전트 도구가 REST를 직접 부르는 구조라서 이 규정에 바로 걸린다.

이 문서는 무엇이 바뀌는지, Picky의 어느 부분이 걸리는지, 무엇을 먼저 확인해야 하는지, 어떤 방향으로 옮길지를 정리한다.

## 1. 일정

출처: [Rollout roadmap and key dates](https://developers.google.com/workspace/tools-safety)

| 날짜 | 내용 |
|---|---|
| 2026-11-11 | MCP 서버가 "Use this client for an AI-powered agent"로 지정되지 않은 OAuth client의 요청을 거절하기 시작 |
| 2026-11-24 | MCP 서버 GA(Gmail, Calendar, Drive, Docs, Sheets, Slides, Chat, Tasks). Standard, Scaled 등급 시작 |
| **2027-02-01** | Addendum 발효. 에이전트는 MCP 또는 `gwscli`만 써야 한다. REST를 직접 부르는 에이전트는 프로젝트 등급과 상관없이 Standard 쿼터로 묶인다 |
| **2027-04-01** | 쿼터 강제와 Scaled 과금 시작. Gmail, Calendar, Drive MCP는 첫 요청부터 과금 |

## 2. 규정 요약

### 2.1 MCP 의무 (Addendum 1항)

> The GWS Access Tool must use a Google MCP where the GWS Access Tool is or is driven by an AI Agent, an AI Harness or an AI model or service employing an AI model.

- "AI Harness"는 "AI 에이전트를 배치하거나, 도구나 API를 부르거나, 에이전트 작업을 조율하는 소프트웨어 계층"이다. Picky는 이 정의에 그대로 들어간다.
- 분류를 피하려고 에이전트를 숨기는 것도 금지된다. 위반하면 Google이 접근을 제한하거나 끊을 수 있다(3항).
- AI가 끼지 않는 앱은 영향이 없다. 단, [MCP 설정 가이드](https://developers.google.com/workspace/guides/configure-mcp-servers)는 하나의 client가 에이전트 기능과 비에이전트 기능을 함께 쓰면 에이전트용 client를 따로 만들라고 한다.

### 2.2 데이터 처리 (Addendum 2항)

| 조항 | 내용 |
|---|---|
| 2a | 사용자 데이터는 사용자가 승인한 진행 중인 작업에만 쓴다 |
| 2b | "Google Technical Information"을 30일 넘게 보관하지 않는다. 정의에 vector embeddings, memory indexes, user profiles, organizational graphs, findings가 들어간다. 사용자 데이터 자체는 이 정의에서 빠진다 |
| 2c | Google Technical Information도 승인된 작업에만 쓴다 |
| 2d | 연결 해제나 권한 철회 뒤에는 사용자 데이터와 Google Technical Information을 보관하지 않는다 |
| 2e | 작업에 필요한 범위를 넘는 scraping, probing 금지 |
| 2f | 모델 학습, fine-tuning, 평가 데이터셋, distillation에 쓰지 않는다 |
| 2g | Workspace와 비슷한 제품을 만드는 데 쓰지 않는다 |

### 2.3 쿼터와 과금

- **Standard**: 무료. MCP는 **프로젝트 전체 기준 하루 5,000회, 제품별**이다. 도구 하나가 여러 요청으로 세어질 수 있다(Gmail 검색은 10회로 센다는 보도가 있다). 쿼터를 늘려 달라고 신청할 수 없다.
- **Scaled**: 결제 계정이 필요하다. 프로젝트 단위로만 고른다. MCP는 무료 허용량이 없고 첫 요청부터 과금된다. REST는 하루 무료 허용량이 크다. 요청당 가격은 아직 공개되지 않았다.
- 내부 사용 예외(internal-use exception)는 같은 조직 안에서만 쓰는 프로젝트의 REST 쿼터용이다. Picky의 공용 client에는 해당하지 않는다.

### 2.4 MCP 서버가 하는 일과 못 하는 일

GA 서버 기준이다. 출처: 각 서버의 설정 가이드와 [techstackups 정리](https://techstackups.com/articles/google-workspace-ai-agents-mcp/).

| 서버 | 할 수 있음 | 못 함 |
|---|---|---|
| Gmail | 검색, 스레드 읽기, 초안 만들기·고치기·목록, 라벨, 휴지통. 2026-12-05 `tools/list`에는 `send_message`, `reply`, `forward`도 있다(`/mcp/v1`에만 있고 `/mcp/v1self`에는 없다) | 첨부 다운로드, 첨부 있는 초안(미확인) |
| Calendar | 일정 목록, 검색, 만들기, 고치기, 지우기, 시간 제안, RSVP | 캘린더 만들기, 공유, 설정 |
| Docs | 읽기, `batchUpdate` 편집 | 거의 없음 |
| Sheets | 값과 수식 읽기·쓰기, 행·열 삽입, 서식 | 스프레드시트 만들기(Drive 서버로) |
| Drive | 검색, 읽기, 다운로드, 파일과 폴더 만들기, 복사, 새 리비전 업로드 | 이동, 이름 바꾸기, 공유, 휴지통 |

민감한 호출에는 MCP 서버가 form elicitation으로 사용자 확인을 요구한다. 사용자는 저장된 승인을 직접 보거나 철회할 수 없고, 승인은 90일 뒤 만료된다.

## 3. Picky에서 걸리는 곳

### 3.1 호출 경로

`agentd/src/features/connectors/google-api.ts`가 Calendar, Docs, Sheets, Drive, Gmail REST를 직접 부르고, `google-tools.ts`가 이를 모델 도구 13개로 노출한다. main agent, Pickle, Task worker 모두 같은 경로를 쓴다. **2027-02-01부터 규정 위반이다.**

[connectors.md](connectors.md)가 MCP를 쓰지 않은 이유로 든 "Developer Preview 프로젝트만 `tools/call` 허용"은 11-24 GA로 더 이상 맞지 않는다. 같은 문서가 "정식 공개되면 같은 연결 위에서 MCP로 옮길 수 있다"고 적어 둔 그 시점이 왔다.

### 3.2 OAuth client

| client | 상태 | 영향 |
|---|---|---|
| 번들 client (`czcz-init`의 `Picky Mac App Connectors`) | 2026-10-31 생성 때 "AI-powered agent"로 지정 | MCP 서버가 받아 준다. 새로 만들 필요 없음 |
| Gmail용 사용자 자신의 client | `PickyGmailSetup.pickleInstruction`과 Hub 직접 설정 안내에 지정 단계가 없다 | 가이드대로면 MCP가 `invalid token`으로 거절한다. 2026-12-05 실측에서는 지정이 꺼진 client의 토큰도 받았다(4.4). 지정은 안내에 넣되, 기존 사용자에게 꼭 필요한 것은 프로젝트의 `gmailmcp` 활성화다 |

### 3.3 쿼터

번들 client는 모든 Picky 사용자가 한 프로젝트를 나눠 쓴다. MCP Standard 5,000회는 사용자 수와 상관없는 프로젝트 전체 한도다. Hub 캘린더와 회의 준비가 일정을 자주 읽으므로 Calendar MCP가 가장 먼저 찬다. Scaled로 올리면 모든 사용자의 호출 비용을 Picky가 낸다.

REST는 Standard에서도 한도가 훨씬 크지만, 에이전트가 쓰면 약관 위반이라 쿼터 때문에 REST에 남는 선택지는 없다.

### 3.4 에이전트 호출과 비에이전트 호출의 경계

| 경로 | 모델이 결과를 받나 | 분류 |
|---|---|---|
| `google_*` 도구 (`google-tools.ts`) | 받음 | 에이전트 |
| 회의 요약의 일정 조회 (`features/meeting-notes/summary-service.ts`의 `listCalendarEvents`) | 받음 | 에이전트 |
| 회의 자료 Task (`application/meeting-tasks.ts`, `runtime/task/worker-google.ts`) | 받음 | 에이전트 |
| Hub 캘린더 표시 (`host/meeting-planning.ts`의 `listEvents`) | 받지 않음 | 비에이전트로 볼 여지가 있으나 같은 client를 쓴다 |

### 3.5 데이터 보관

| 저장 위치 | 무엇이 남나 | 걸리는 조항 |
|---|---|---|
| Pi 세션 파일 `~/.pi/agent/sessions/` | Google 도구 결과. Pickle을 지워도 남는다([connectors.md](connectors.md) "알려진 한계") | 2d: 연결 해제 뒤 보관 |
| Picky 세션 파일, `history.db` | 같은 도구 결과 | 2d |
| `picky.db`의 회의 자료 요약 | Docs, Sheets 링크를 읽고 간추린 글 | 2d. 엄격하게 읽으면 2b |
| `~/.pi/memory` (memory dreaming 결과 포함) | 대화에서 뽑은 기억. Google 문서나 메일 내용이 섞일 수 있다 | 2b(memory indexes, findings), 2d |
| Task 세션 파일 (`main-tasks/`, `meeting-tasks/`) | worker가 읽은 내용 | 2d |

2b의 "Google Technical Information"은 사용자 데이터를 정의에서 뺀다. 사용자 문서를 요약한 기억이 사용자 데이터인지 "findings"인지는 문구만으로 판단할 수 없다.

### 3.6 기능 손실

거의 없다. Picky는 원래 메일을 보내지 않고 초안만 만들며, Drive는 `drive.file`로 만들기와 목록만 쓴다. 지금 도구 13개는 모두 GA MCP 도구 범위 안에 있다.

| Picky 도구 | MCP 서버 |
|---|---|
| `google_calendar_list_calendars`, `_list_events`, `_create_event`, `_update_event` | Calendar |
| `google_docs_read`, `google_docs_append_text` | Docs (`batchUpdate`) |
| `google_sheets_read_range`, `google_sheets_update_range` | Sheets |
| `google_drive_create_file`, `google_drive_list_app_files` | Drive |
| `google_gmail_search`, `google_gmail_read_thread`, `google_gmail_create_draft` | Gmail |

## 4. 먼저 확인할 것

옮기는 방식을 정하기 전에 실측이 필요한 세 가지다.

### 4.1 지금 scope로 MCP 도구가 도는지

각 서버 설정 가이드가 나열하는 scope:

| 서버 | 가이드의 scope | Picky가 가진 scope |
|---|---|---|
| Calendar | `calendar.calendarlist.readonly`, `calendar.events.freebusy`, `calendar.events.readonly`, `calendar.events` | `calendar.events`, `calendar.calendarlist.readonly` |
| Docs | `drive.readonly`, `drive.file`, `documents.readonly`, `documents` | `documents`, `spreadsheets` |
| Drive | `drive.readonly`, `drive.file` | `drive.file` |
| Sheets | 미확인 | `spreadsheets` |

가이드는 이 scope를 "Data Access에 추가하라"고만 하고, 도구마다 무엇이 필수인지는 적지 않는다. **Docs와 Drive에 `drive.readonly`가 필수라면 문제가 커진다.** `drive.readonly`는 restricted scope라서 CASA 연간 보안 평가가 필요하다. Gmail을 공용 client에서 분리한 이유가 바로 그 평가였다([connectors.md](connectors.md) "Gmail"). scope를 더하면 동의 화면 재심사도 다시 받아야 한다.

확인 방법: 번들 client와 지금 scope로 받은 토큰으로 각 MCP 서버의 `tools/list`와, Picky 도구에 대응하는 `tools/call`을 하나씩 부른다. 실패하면 어떤 scope가 빠졌다고 답하는지 기록한다.

### 4.2 elicitation

Google MCP는 민감한 호출에 form elicitation을 보낸다. Pi 내장 MCP 클라이언트(`@earendil-works/pi-coding-agent` 1.6.0의 `dist/extensions/mcp`)에는 elicitation 처리가 없다. Notion처럼 Pi MCP에 얹으면 확인 요청이 사용자에게 보이지 않고 호출이 실패하거나 멈출 가능성이 크다.

확인 방법: `google_calendar_create_event`, `google_docs_append_text`, `google_gmail_create_draft`에 대응하는 MCP 호출이 elicitation을 보내는지, elicitation을 지원하지 않는다고 선언한 클라이언트에는 어떻게 답하는지 본다.

### 4.3 호출 수

Hub 캘린더 한 번 열기, 회의 브리핑 한 번, 일반적인 Pickle 작업 하나가 MCP 요청을 몇 회 쓰는지 센다. Gmail 검색처럼 한 번에 여러 회로 세는 도구가 있으므로 실제 대시보드([API quotas dashboard](https://developers.google.com/workspace/guides/quota-dashboard)) 숫자로 확인한다.

### 4.4 2026-12-05 실측 결과

번들 client(`czcz-init`)로 배포본과 같은 scope만 승인받아(추가 scope 0개) 실계정에서 `/mcp/v1`의 `tools/call`을 불렀다. 내용은 기록하지 않고 상태와 개수만 봤다. 만든 일정과 임시 파일은 지웠고, 빈 테스트 문서 하나(`Picky MCP scope check ...`)만 Drive에 남겼다.

**먼저 걸린 것: 프로젝트의 MCP 서비스.** `tools/list`는 인증 없이도 성공하지만, `tools/call`은 프로젝트에서 서비스를 켜기 전까지 HTTP 403과 `result.isError: true`("... MCP API has not been used in project ... or it is disabled")로 실패한다. scope 부족과는 다른 오류다. `docsmcp`, `drivemcp`, `calendarmcp`, `sheetsmcp`를 켰다. 켠 직후 몇 분 동안은 같은 403이 간헐적으로 다시 나온다. Gmail용 사용자 client의 프로젝트에도 `gmailmcp.googleapis.com`을 켜야 한다(설정 안내에 넣을 것).

**4.1 scope: 지금 scope로 13개 중 Workspace 도구 10개의 대응 호출이 모두 돈다.** `drive.readonly`를 더할 필요가 없으므로 CASA 평가와 scope 재심사도 필요 없다.

| Picky 도구 | MCP 호출 | 결과 |
|---|---|---|
| `google_calendar_list_calendars` | Calendar `list_calendars` | 성공 |
| `google_calendar_list_events` | Calendar `list_events` | 성공. 12월 한 달이 REST `events.list`와 같은 개수 |
| `google_calendar_create_event` | Calendar `create_event` | 승인 뒤 성공(아래 4.2) |
| `google_calendar_update_event` | Calendar `update_event` | 승인 뒤 성공 |
| `google_docs_read` | Docs `read_doc` | 성공 |
| `google_docs_append_text` | Docs `update_doc`(`insertText` + `endOfSegmentLocation`) | 성공. 승인 요청 없음 |
| `google_sheets_read_range` | Sheets `get_values` | 성공. 쓴 값을 다시 읽음 |
| `google_sheets_update_range` | Sheets `update_values` | 성공. 승인 요청 없음 |
| `google_drive_create_file` | Drive `create_file`(텍스트, Google 문서 변환, 스프레드시트) | 성공. 승인 요청 없음 |
| `google_drive_list_app_files` | Drive `list_recent_files`, `search_files` | 호출은 성공하지만 보이는 범위가 다르다(아래) |

`search_files`의 `query`는 Drive REST의 `q`와 문법이 다르다. 이름은 `name`이 아니라 `title`이고(`title contains '...'`), 검색식 없이 글자만 보내면 HTTP 200에 `result.isError`로 실패한다([문법](https://developers.google.com/workspace/drive/api/reference/mcp/tools_list/search_files)). 방금 만든 파일은 검색 색인에 늦게 잡힌다(3개를 만든 직후 `title contains`가 1개만 찾았다).

**Drive MCP는 `drive.file`의 파일 단위 제한을 지키지 않는다.** 같은 토큰으로 REST `files.list`는 Picky가 만든 파일 1개만 보여 주는데, `list_recent_files`는 20개 중 19개, `search_files`는 34개 중 33개가 그 밖의 파일이었다. 그중 하나는 REST `files.get`이 404인데도 `get_file_metadata`와 `read_file_content`가 승인 요청 없이 성공해 내용이 돌아왔다. `/mcp/v1self`도 같다. 즉 MCP로 옮기면 `drive.file` 토큰이 사용자 Drive 전체를 읽는 권한처럼 동작한다. 지금 Picky는 "Picky가 만들거나 사용자가 고른 파일만 보인다"고 약속한다(`google_drive_list_app_files`의 설명, [connectors.md](connectors.md), 동의 화면의 `drive.file` 문구). 전송만 바꾸면 이 약속이 깨지므로 5.5의 결정이 필요하다.

**4.2 elicitation: 직접 구현해야 하고, 구현하면 동작한다.**

- 기능을 선언하지 않으면 `create_event`는 HTTP 400과 JSON-RPC 오류 `-32021`(`requiredCapabilities.elicitation.form`)로 막힌다. 참석자 없는 본인 일정도 마찬가지다. `/mcp/v1self`도 같은 오류를 낸다. `/mcp/v1self`에는 `delete_event`가 없다.
- 선언하면 서버가 `resultType: "input_required"`와 `inputRequests.approval_choice`(`elicitation/create`, `mode: "form"`), `requestState`를 돌려준다. 같은 인자에 `requestState`와 `inputResponses`를 붙여 다시 부르면 실행된다. `create_event`, `update_event`, `delete_event`를 이 왕복으로 끝까지 실행했다.
- 선택지는 호출마다 다르다: `create_event`는 한 번 허용, 이 도구 항상 허용, 허용 안함. `update_event`는 여기에 "이 일정 항상 허용"이 더해진다. `delete_event`는 한 번 허용과 허용 안함뿐이다. 서버가 준 `enum`과 `enumNames`를 그대로 그려야 한다.
- `Accept-Language: ko`를 보내면 질문("Picky에서 create_event 도구를 사용하도록 허용하시겠습니까?"), 선택지, 일정 미리보기가 한국어로 온다. 질문의 앱 이름은 요청의 `clientInfo.name`이다.
- 선언하면 읽기에도 승인을 물을 수 있다. `list_recent_files`는 선언 없이 20개를 바로 돌려주고, 선언하면 승인을 먼저 묻는다(선언 없이는 승인 없이 볼 수 있는 부분만 돌려준다는 [가이드](https://developers.google.com/workspace/guides/mcp-elicitation) 설명과 맞는다). 어떤 호출이 물을지는 서버 정책이 매번 정하므로 모든 `tools/call`이 `input_required`를 받을 수 있다고 보고 만든다.
- 전송 규칙(MCP 2026-07-28, 상태 없는 Streamable HTTP): `initialize` 세션이 없다. 요청마다 `params._meta`에 `protocolVersion`, `clientInfo`, `clientCapabilities`를 넣고, 헤더 `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: tools/call`, `Mcp-Name: <도구 이름>`을 본문과 같은 값으로 보낸다. 하나라도 빠지면 HTTP 400 `-32020`(Header mismatch)이다. `_meta`와 이 헤더들을 모두 빼면 예전 방식으로 받아 주지만 승인이 필요한 호출은 못 한다.

Pi 내장 MCP 클라이언트는 이 왕복을 모르므로 5.1의 방향(Picky가 직접 부르고 `askUserQuestion`으로 묻기)이 맞다. 사용자에게 물을 수 없는 실행(Task worker, 예약 작업)은 승인이 필요한 호출을 할 수 없다. 지금도 worker에는 읽기 도구만 있으므로 달라지는 것은 없다.

**Gmail(같은 날 추가 실측): 초안은 그대로 되고, 읽기는 승인이 있어야 한다.** 사용자 자신의 client("Picky Mac", `czcz-init`)로 `gmail.readonly`, `gmail.compose`만 승인받아 불렀다. 그 프로젝트에 `gmailmcp.googleapis.com`을 켜야 했다.

| Picky 도구 | MCP 호출 | 결과 |
|---|---|---|
| `google_gmail_create_draft` | Gmail `create_draft` | 성공. 승인 요청 없음(선언하든 안 하든) |
| `google_gmail_search` | Gmail `search_threads` | 선언 없이는 남이 보낸 메일이 결과에서 빠진다(`threads` 0개, `omittedContent`에 `DATA_PROTECTION_POLICY` 3건. `from:me`는 3건 중 1건만 온다). 선언하면 승인을 묻고, 한 번 허용하면 3건이 온다 |
| `google_gmail_read_thread` | Gmail `get_thread` | 선언 없이는 `-32021`로 막힌다. 선언하면 승인을 묻고, 허용하면 메시지가 온다 |

- 이 client는 콘솔에서 "Use this client for an AI-powered agent"가 꺼져 있는데도 MCP가 토큰을 받았다. 3.2에 적은 `invalid token` 거절은 이 날 관찰되지 않았다. Google 가이드는 여전히 지정을 요구하므로 설정 안내에는 넣는다.
- Picky의 Gmail 실행 전 확인(Hub 설정)과 Google의 승인이 겹칠 수 있다. 둘 다 켜지면 한 번의 읽기에 두 번 묻는다.

**남이 가진 문서: 읽을 때마다 승인을 묻는다.** 다른 사람이 공유한 Google 문서와 스프레드시트를 id로 읽었다(`read_doc`, `get_spreadsheet`). 선언 없이는 `/mcp/v1`과 `/mcp/v1self` 모두 "requires user confirmation"으로 실패하고, 선언하면 승인을 물은 뒤 내용이 온다. 선택지에 "이 소유자 항상 허용"(문서)이나 "이 파일 항상 허용"(스프레드시트), "이 도구 항상 허용"이 있다. Drive 검색도 같다: `sharedWithMe = true`는 선언 없이 0건이고(빠졌다는 표시도 없다), 선언하면 승인을 묻고 허용하면 5건이 온다. 내가 가졌고 링크로 공유한 파일은 승인 없이 읽힌다. Calendar `list_events`는 9~12월 44건을 승인 없이 돌려줬는데, 남이 만든 일정이 이 계정에 없어서 그 경우는 보지 못했다.

**사용자에게 물을 수 없는 실행이 막힌다.** 지금 Task worker는 회의 자료의 Docs·Sheets 링크를 읽고(`worker-google.ts`), 예약 작업은 Gmail을 읽는다. MCP로 옮기면 동료가 공유한 문서와 받은 메일이 승인 없이는 읽히지 않으므로, 이 두 기능은 그대로는 동작하지 않는다. "항상 허용"이 이 문제를 푼다(같은 날 사용자 동의를 받아 시험). Gmail `search_threads`에 "이 도구 항상 허용"으로 답한 뒤:

- 기능을 선언한 호출은 승인을 다시 묻지 않고 바로 결과를 준다. 다른 검색어도 같다(도구 단위 승인).
- 선언하지 않은 호출은 `/mcp/v1`과 `/mcp/v1self` 모두 여전히 남이 보낸 메일을 뺀다. 저장된 승인은 선언한 client에만 적용된다.
- 승인하지 않은 `get_thread`는 그대로 승인을 묻는다.

따라서 worker도 기능을 선언해 부르면 된다. 사용자가 대화에서 "항상 허용"을 해 둔 도구는 worker에서 바로 돌고, 그렇지 않은 호출은 `input_required`가 돌아오므로 worker는 "대화에서 먼저 허용해야 한다"는 오류로 끝내거나 그 질문을 대화로 올린다(Vault의 `main-question-queue`와 같은 방식). 남의 문서는 선택지가 "이 소유자 항상 허용"이나 "이 파일 항상 허용"이라서, 처음 보는 소유자의 회의 자료는 한 번은 사용자에게 물어야 한다. 승인은 2.4에 적은 대로 사용자가 직접 보거나 철회할 수 없고 90일 뒤 만료되므로, 만료 뒤 예약 작업이 조용히 실패하지 않게 그 오류를 수신함으로 알려야 한다. 이 시험으로 이 계정의 Gmail client에는 `search_threads` 항상 허용이 남아 있다.

**4.3 호출 수: 공용 프로젝트는 한도에 한참 못 미친다.** Cloud console의 Project billing usage(2026-11-04~12-03, 성공한 요청만)에서 `czcz-init`은 30일 동안 Calendar REST 5,130회(하루 평균 171회), Drive 2회, Gmail 66회(이 사용자의 Gmail client가 같은 프로젝트에 있다)였다. Dashboard는 세 서비스 모두 "Low impact", 프로젝트 쿼터 사용 0%로 표시한다. Calendar MCP의 하루 5,000회와 비교하면 지금 사용량의 약 29배 여유다. 단, 하루 최대치는 보지 않았고(평균만), MCP 도구가 여러 요청으로 세어지는 배수도 재지 않았다. 사용자가 늘면 Calendar가 먼저 찬다는 3.3의 판단은 그대로다.

**확인하지 못한 것:** Workspace 조직 계정과 관리자 정책(조직 계정이 없다), 남이 만든 일정의 읽기와 참석자 있는 일정 만들기, MCP 요청 배수와 하루 최대 호출 수.

## 5. 옮기는 방향

### 5.1 도구는 그대로 두고 전송만 바꾼다 (권장)

`google-tools.ts`의 도구 이름, 설명, 입력 형식은 유지하고, `google-api.ts`의 REST 호출만 Google MCP 서버(streamable HTTP)를 부르는 클라이언트로 바꾼다. 토큰은 지금처럼 `ConnectorsAccess`에서 받는다.

이 방식을 고르는 이유:

- 도구 이름과 정의가 그대로라 프롬프트 캐시가 깨지지 않는다.
- Gmail 실행 전 확인, `<untrusted_google_content>` 래핑, Task worker의 읽기 전용 목록(`worker-google.ts`), 401 재시도와 refresh 규칙을 그대로 쓴다.
- elicitation을 Picky가 받아 `askUserQuestion`으로 보여 줄 수 있다. 4.2가 막히는 Pi MCP 경로와 달리 이 문제를 Picky 안에서 푼다.
- MCP 도구가 Picky 도구보다 많아도 모델에는 지금 범위만 보인다. 새 도구는 필요할 때 하나씩 더한다.

Pi 내장 MCP에 Google 서버를 등록하는 방식은 고르지 않는다. elicitation 처리가 없고, Google은 동적 client 등록을 지원하지 않아 Pi의 MCP 로그인을 쓸 수 없으며, 토큰 refresh와 Gmail 확인을 Picky가 잃는다.

### 5.2 쿼터: 공용 client와 사용자 자신의 client

| 선택지 | 장점 | 단점 |
|---|---|---|
| A. 공용 client 유지, Standard | 설정이 지금과 같다 | 모든 사용자가 하루 5,000회를 나눈다 |
| B. 공용 client, Scaled | 한도를 늘릴 수 있다 | 모든 호출 비용을 Picky가 낸다. 가격 미공개 |
| C. 사용자 자신의 client | 사용자마다 하루 5,000회. 과금 없음. local-first 원칙과 맞다 | 설정이 번거롭다. 심사받은 공용 앱의 장점을 잃는다 |

C는 Google이 새로 낸 "Personal mode onboarding"으로 부담이 줄었다. 본인 계정 전용 client를 앱 심사나 동의 화면 설정 없이 한 화면에서 만들고, API와 MCP 서비스도 함께 켠다. 지금 Gmail 설정 흐름(Desktop client를 손으로 만들고 "확인되지 않은 앱" 경고를 넘김)보다 단계가 적다.

권장 순서: **Gmail 설정을 먼저 Personal mode로 바꾼다.** Gmail은 이미 사용자 client를 쓰므로 바뀌는 범위가 작고, client 재생성이 어차피 필요하다(3.2). 공용 client는 4.3의 호출 수를 본 뒤 A로 버틸 수 있는지 판단한다.

### 5.3 비에이전트 읽기

Hub 캘린더 표시는 MCP로 함께 옮기는 쪽을 권한다. 비에이전트 client를 따로 두면 사용자가 Google 로그인을 두 번 해야 하고, 회의 요약처럼 같은 일정을 모델에 넘기는 경로와 경계가 흐려진다. 4.3에서 Hub 캘린더가 쿼터의 대부분을 쓴다고 나오면 그때 client 분리를 다시 본다.

### 5.4 데이터 보관

2d(연결 해제 뒤 보관 금지)는 해석의 여지가 적으므로 먼저 다룬다.

- 연결 해제 때 Pi 세션 파일까지 지우는 경로가 없다. 세션 전체를 지울 수는 없으므로, Google 도구 결과만 지우는 방법이 필요하다(도구 결과를 표식으로 찾아 내용만 비우는 등).
- 회의 자료 요약은 출처가 Google 링크인 것을 연결 해제 때 지운다.
- memory와 memory dreaming은 2b의 해석이 정해질 때까지 Google 도구 결과를 기억의 원천으로 쓰지 않는 방안을 검토한다.

개인정보처리방침(`picky-day/src/content/docs/privacy.md`와 `ko/`)과 동의 다이얼로그 문구도 바뀐 보관 범위에 맞춘다.

### 5.5 Drive에서 보이는 범위 (2026-12-05 결정: B)

4.4의 실측대로 Drive MCP는 `drive.file` 토큰으로도 사용자 Drive 전체를 찾고 읽는다. 선택지:

| 선택지 | 내용 | 걸리는 점 |
|---|---|---|
| A. Picky가 범위를 지킨다 | Picky가 만든 파일의 id를 Picky가 기록해 두고, 목록과 읽기를 그 id로 걸러 낸다. Drive MCP의 검색·읽기 도구는 모델에 내놓지 않는다 | 지금 약속과 문구가 그대로다. 다른 기기나 재설치 뒤에는 예전에 만든 파일이 목록에서 빠진다. 사용자가 링크로 준 문서는 지금처럼 Docs·Sheets 도구로 읽는다 |
| B. 범위를 넓힌다 | Drive 검색과 읽기를 새 기능으로 내놓는다 | 도구 설명, 연결 화면 문구, 개인정보처리방침, [connectors.md](connectors.md)를 바꿔야 한다. 동의 화면은 여전히 "이 앱에서 쓴 파일만"이라고 말하므로 사용자가 본 것과 실제가 다르다 |
| C. 목록 도구를 뺀다 | `google_drive_list_app_files`를 없애고 만들기만 남긴다 | 도구 정의가 바뀐다. 만든 파일을 다시 찾을 수 없다 |

**사용자가 B를 골랐다.** Drive 검색과 읽기를 새 기능으로 내놓는다. 전송을 바꾸는 변경과 함께 해야 할 일:

- `google_drive_list_app_files`의 이름과 설명("Other Drive files are not visible")이 맞지 않게 된다. 검색·읽기 도구로 바꾸거나 새 도구를 더한다. 도구 정의가 바뀌므로 그 릴리즈에서 프롬프트 캐시가 한 번 다시 쓰인다.
- 연결 화면과 Hub의 Drive 항목 문구, [connectors.md](connectors.md)의 `drive.file` 설명, 개인정보처리방침(`picky-day/src/content/docs/privacy.md`와 `ko/`)을 실제 범위에 맞춘다. Google 동의 화면은 `drive.file`의 문구("이 앱에서 사용하는 파일만")를 그대로 보여 주므로, Picky의 연결 화면이 실제 범위를 말해야 한다.
- 내 파일은 승인 없이 읽히고, 남이 가진 파일은 Google이 승인을 묻는다(4.4). Picky가 따로 막지 않는 한 모델은 사용자의 모든 내 파일을 읽을 수 있다.
- 읽은 파일 내용은 지금처럼 `<untrusted_google_content>`로 감싼다. 5.4의 보관 정리 대상도 그만큼 넓어진다.

## 6. 할 일

| 순서 | 일 | 기한 |
|---|---|---|
| 1 | 4.1~4.3 실측 스파이크. 2026-12-05에 끝났다(4.4). "항상 허용" 뒤의 동작까지 확인했다 | 12월 초 |
| 2 | 방향 확정. scope 재심사는 필요 없다(4.4). Drive 범위는 B로 정했다(5.5). worker는 기능을 선언해 부르고, 승인이 없으면 대화로 올린다(4.4) | 실측 직후 |
| 3 | Gmail 설정을 Personal mode + agent 지정으로 바꾸고, 기존 Gmail 사용자에게 다시 설정을 안내(`needsReauthReason`에 새 사유) | 2027-01 중순 |
| 4 | `google-api.ts` 전송을 MCP로 교체, elicitation을 `askUserQuestion`으로 연결 | 2027-01 말 |
| 5 | 연결 해제 때 Google 데이터 정리, 방침 문구 갱신 | 2027-01 말 |
| 6 | 쿼터 대시보드로 공용 프로젝트 사용량 확인, 등급 결정 | 2027-03 말(과금 전) |

## 7. Picky 밖의 영향

커뮤니티 `gws` CLI(`~/.config/gws/client_secret.json`을 쓰는 개인 스킬)도 REST를 부르므로 에이전트가 쓰면 같은 규정 대상이다. `gws` README도 에이전트 용도로는 공식 [`gwscli`](https://developers.google.com/workspace/guides/workspace-cli)를 쓰라고 안내한다. Picky 코드와는 무관하다.

## 출처

- [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools)
- [Rollout roadmap and key dates](https://developers.google.com/workspace/tools-safety)
- [Configure the Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers)
- [Calendar MCP 설정](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server), [Docs MCP 설정](https://developers.google.com/workspace/docs/api/guides/configure-mcp-server), [Drive MCP 설정](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server)
- [Google Workspace makes MCP mandatory for AI agents (techstackups)](https://techstackups.com/articles/google-workspace-ai-agents-mcp/)
