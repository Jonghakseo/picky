# Google Workspace MCP 의무화 대응

_작성: 2026-11-27. 상태: 분석과 실측(2026-12-05~06, 4.4와 4.5), 실행 계획(6장). 구현은 아직 시작하지 않았다._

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

**먼저 걸린 것: 프로젝트의 MCP 서비스.** `tools/list`는 인증 없이도 성공하지만, `tools/call`은 프로젝트에서 서비스를 켜기 전까지 HTTP 403과 `result.isError: true`("... MCP API has not been used in project ... or it is disabled")로 실패한다. scope 부족과는 다른 오류다. `docsmcp`, `drivemcp`, `calendarmcp`, `sheetsmcp`를 켰다. 켠 직후 몇 분 동안은 같은 403이 간헐적으로 다시 나온다. Gmail용 사용자 client의 프로젝트에도 `gmailmcp.googleapis.com`을 켜야 한다(6.4 단계 7).

**4.1 scope: 지금 scope로 13개 중 Workspace 도구 10개의 대응 호출이 모두 돈다.** `drive.readonly`를 더할 필요가 없으므로 CASA 평가와 scope 재심사도 필요 없다.

| Picky 도구 | MCP 호출 | 결과 |
|---|---|---|
| `google_calendar_list_calendars` | Calendar `list_calendars` | 5개까지 읽어 성공. 전체를 읽으면 실패한다(4.5) |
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

**Drive MCP는 `drive.file`의 파일 단위 제한을 지키지 않는다.** 같은 토큰으로 REST `files.list`는 Picky가 만든 파일 1개만 보여 주는데, `list_recent_files`는 20개 중 19개, `search_files`는 34개 중 33개가 그 밖의 파일이었다. 그중 하나는 REST `files.get`이 404인데도 `get_file_metadata`와 `read_file_content`가 승인 요청 없이 성공해 내용이 돌아왔다. `/mcp/v1self`도 같다. 즉 MCP로 옮기면 `drive.file` 토큰이 사용자 Drive 전체를 읽는 권한처럼 동작한다. 지금 Picky는 "Picky가 만들거나 사용자가 고른 파일만 보인다"고 약속한다(`google_drive_list_app_files`의 설명, [connectors.md](connectors.md), 동의 화면의 `drive.file` 문구). 전송만 바꾸면 이 약속이 깨진다. 5.5에서 범위를 넓히기로 정했다.

**4.2 elicitation: 직접 구현해야 하고, 구현하면 동작한다.**

- 기능을 선언하지 않으면 `create_event`는 HTTP 400과 JSON-RPC 오류 `-32021`(`requiredCapabilities.elicitation.form`)로 막힌다. 참석자 없는 본인 일정도 마찬가지다. `/mcp/v1self`도 같은 오류를 낸다. `/mcp/v1self`에는 `delete_event`가 없다.
- 선언하면 서버가 `resultType: "input_required"`와 `inputRequests.approval_choice`(`elicitation/create`, `mode: "form"`), `requestState`를 돌려준다. 같은 인자에 `requestState`와 `inputResponses`를 붙여 다시 부르면 실행된다. `create_event`, `update_event`, `delete_event`를 이 왕복으로 끝까지 실행했다.
- 선택지는 호출마다 다르다: `create_event`는 한 번 허용, 이 도구 항상 허용, 허용 안함. `update_event`는 여기에 "이 일정 항상 허용"이 더해진다. `delete_event`는 한 번 허용과 허용 안함뿐이다. 서버가 준 `enum`과 `enumNames`를 그대로 그려야 한다.
- `Accept-Language: ko`를 보내면 질문("Picky에서 create_event 도구를 사용하도록 허용하시겠습니까?"), 선택지, 일정 미리보기가 한국어로 온다. 질문의 앱 이름은 요청의 `clientInfo.name`이다.
- 선언하면 읽기에도 승인을 물을 수 있다. `list_recent_files`는 선언 없이 20개를 바로 돌려주고, 선언하면 승인을 먼저 묻는다(선언 없이는 승인 없이 볼 수 있는 부분만 돌려준다는 [가이드](https://developers.google.com/workspace/guides/mcp-elicitation) 설명과 맞는다). 어떤 호출이 물을지는 서버 정책이 매번 정하므로 모든 `tools/call`이 `input_required`를 받을 수 있다고 보고 만든다.
- 전송 규칙(MCP 2026-07-28, 상태 없는 Streamable HTTP): `initialize` 세션이 없다. 요청마다 `params._meta`에 `protocolVersion`, `clientInfo`, `clientCapabilities`를 넣고, 헤더 `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: tools/call`, `Mcp-Name: <도구 이름>`을 본문과 같은 값으로 보낸다. 하나라도 빠지면 HTTP 400 `-32020`(Header mismatch)이다. `_meta`와 이 헤더들을 모두 빼면 예전 방식으로 받아 주지만 승인이 필요한 호출은 못 한다.

Pi 내장 MCP 클라이언트는 이 왕복을 모르므로 5.1의 방향(Picky가 직접 부르고 `askUserQuestion`으로 묻기)이 맞다. 사용자에게 물을 수 없는 실행(Task worker, 예약 작업)은 승인이 필요한 호출을 그대로는 할 수 없다. 읽기에도 승인이 필요한 경우가 있어서(아래) worker의 읽기 도구도 영향을 받는다.

**Gmail(같은 날 추가 실측): 초안은 그대로 되고, 읽기는 승인이 있어야 한다.** 사용자 자신의 client("Picky Mac", `czcz-init`)로 `gmail.readonly`, `gmail.compose`만 승인받아 불렀다. 그 프로젝트에 `gmailmcp.googleapis.com`을 켜야 했다.

| Picky 도구 | MCP 호출 | 결과 |
|---|---|---|
| `google_gmail_create_draft` | Gmail `create_draft` | 성공. 승인 요청 없음(선언하든 안 하든) |
| `google_gmail_search` | Gmail `search_threads` | 선언 없이는 남이 보낸 메일이 결과에서 빠진다(`threads` 0개, `omittedContent`에 `DATA_PROTECTION_POLICY` 3건. `from:me`는 3건 중 1건만 온다). 선언하면 승인을 묻고, 한 번 허용하면 3건이 온다 |
| `google_gmail_read_thread` | Gmail `get_thread` | 선언 없이는 `-32021`로 막힌다. 선언하면 승인을 묻고, 허용하면 메시지가 온다 |

- 이 client는 콘솔에서 "Use this client for an AI-powered agent"가 꺼져 있는데도 MCP가 토큰을 받았다. 3.2에 적은 `invalid token` 거절은 이 날 관찰되지 않았다. Google 가이드는 여전히 지정을 요구하므로 설정 안내에는 넣는다.
- Picky의 Gmail 실행 전 확인(Hub 설정)과 Google의 승인이 겹칠 수 있다. 둘 다 켜지면 한 번의 읽기에 두 번 묻는다.

**남이 가진 문서: 읽을 때마다 승인을 묻는다.** 다른 사람이 공유한 Google 문서와 스프레드시트를 id로 읽었다(`read_doc`, `get_spreadsheet`). 선언 없이는 `/mcp/v1`과 `/mcp/v1self` 모두 "requires user confirmation"으로 실패하고, 선언하면 승인을 물은 뒤 내용이 온다. 선택지에 "이 소유자 항상 허용"(문서)이나 "이 파일 항상 허용"(스프레드시트), "이 도구 항상 허용"이 있다. Drive 검색도 같다: `sharedWithMe = true`는 선언 없이 0건이고(빠졌다는 표시도 없다), 선언하면 승인을 묻고 허용하면 5건이 온다. 내가 가졌고 링크로 공유한 파일은 승인 없이 읽힌다. Calendar `list_events`는 9~12월 44건을 승인 없이 돌려줬는데, 그 범위에 남이 만든 일정이 없었다. 있으면 실패한다(4.5).

**사용자에게 물을 수 없는 실행이 막힌다.** 지금 Task worker는 회의 자료의 Docs·Sheets 링크를 읽고(`worker-google.ts`), 예약 작업은 Gmail을 읽는다. MCP로 옮기면 동료가 공유한 문서와 받은 메일이 승인 없이는 읽히지 않으므로, 이 두 기능은 그대로는 동작하지 않는다. "항상 허용"이 이 문제를 푼다(같은 날 사용자 동의를 받아 시험). Gmail `search_threads`에 "이 도구 항상 허용"으로 답한 뒤:

- 기능을 선언한 호출은 승인을 다시 묻지 않고 바로 결과를 준다. 다른 검색어도 같다(도구 단위 승인).
- 선언하지 않은 호출은 `/mcp/v1`과 `/mcp/v1self` 모두 여전히 남이 보낸 메일을 뺀다. 저장된 승인은 선언한 client에만 적용된다.
- 승인하지 않은 `get_thread`는 그대로 승인을 묻는다.

따라서 worker도 기능을 선언해 부르면 된다. 사용자가 대화에서 "항상 허용"을 해 둔 도구는 worker에서 바로 돌고, 그렇지 않은 호출은 `input_required`가 돌아오므로 worker는 "대화에서 먼저 허용해야 한다"는 오류로 끝내거나 그 질문을 대화로 올린다(Vault의 `main-question-queue`와 같은 방식). 남의 문서는 선택지가 "이 소유자 항상 허용"이나 "이 파일 항상 허용"이라서, 처음 보는 소유자의 회의 자료는 한 번은 사용자에게 물어야 한다. 승인은 2.4에 적은 대로 사용자가 직접 보거나 철회할 수 없고 90일 뒤 만료되므로, 만료 뒤 예약 작업이 조용히 실패하지 않게 그 오류를 수신함으로 알려야 한다. 이 시험으로 이 계정의 Gmail client에는 `search_threads` 항상 허용이 남아 있다.

**4.3 호출 수: 공용 프로젝트는 한도에 한참 못 미친다.** Cloud console의 Project billing usage(2026-11-04~12-03, 성공한 요청만)에서 `czcz-init`은 30일 동안 Calendar REST 5,130회(하루 평균 171회), Drive 2회, Gmail 66회(이 사용자의 Gmail client가 같은 프로젝트에 있다)였다. Dashboard는 세 서비스 모두 "Low impact", 프로젝트 쿼터 사용 0%로 표시한다. Calendar MCP의 하루 5,000회와 비교하면 지금 사용량의 약 29배다. 그런데 이 사용량은 Mac 한두 대의 것이다. 캘린더 동기화를 켠 Mac은 15분마다 일정을 읽어 하루 최대 96회를 쓰므로, 한도는 그런 Mac 약 50대에서 찬다(6.3의 D1). 단, 하루 최대치는 보지 않았고(평균만), MCP 도구가 여러 요청으로 세어지는 배수도 재지 않았다. 사용자가 늘면 Calendar가 먼저 찬다는 3.3의 판단은 그대로다.

남이 만든 일정의 읽기, 참석자 있는 일정 만들기, MCP 요청 배수는 다음 날 확인했다(4.5).

### 4.5 2026-12-06 남은 확인의 결과

6.2에 적어 둔 확인을 같은 계정에서 했다. 초대받은 일정을 만들려고 두 번째 계정(사용자의 다른 Google 계정)에서 이 계정을 초대했고, 이 계정이 수락했다. 스크립트는 `tools/google-mcp-spike/`에 있다.

**Calendar의 목록 도구는 남이 만든 항목이 하나라도 있으면 통째로 실패한다. 지금은 막을 방법이 없다.**

- `list_events`의 한 쪽(page)에 남이 주최한 일정이 들어 있으면 HTTP 200에 `result.isError`와 "Cannot complete request because one or more events are restricted by DLP or grounding policies."가 온다. 그 쪽의 내 일정도 함께 못 받는다. 12월 한 달을 읽으면 초대받은 일정 하나 때문에 전부 실패한다.
- 기능을 선언해도 승인을 묻지 않고 같은 오류가 온다. `/mcp/v1self`도 같다. 그 일정의 주최자를 "이 소유자 항상 허용"으로 승인한 뒤에도 같다.
- 시험용 초대뿐 아니라 이 계정에 원래 있던, 남이 주최한 예전 일정 두 개의 날짜에서도 같았다.
- 쪽을 나누면 남의 일정이 없는 쪽은 온다(`pageSize: 1`로 내 일정이 먼저 오고, 다음 쪽이 실패한다). 실패한 쪽 뒤로는 `nextPageToken`이 없어서 넘어갈 수 없다. 시간 범위를 좁혀 그 일정을 피하면 나머지는 읽힌다.
- `list_calendars`도 같다. 캘린더 6개 중 읽기 전용으로 구독한 것 하나가 걸려서, 5개까지는 오고 전체를 읽으면 "one or more calendars are restricted ..."로 실패한다. 12월 5일에 성공한 것은 5개만 읽었기 때문이다.
- 같은 일정을 `get_event`(id로)와 `search_events`(검색어로)는 승인을 묻고, 허용하면 돌려준다. `search_events`는 검색어가 꼭 있어야 하고 시간 범위가 없으며 primary 캘린더만 보고 50개까지라서 목록을 대신하지 못한다.
- 내가 주최하고 남을 초대한 일정, 읽기 전용 캘린더(공휴일)의 일정은 승인 없이 목록에 온다.
- 실패한 호출도 하루 5,000회 한도에 센다([Calendar 쿼터 문서](https://developers.google.com/workspace/calendar/api/guides/quotas)).

Google의 [승인 가이드](https://developers.google.com/workspace/guides/mcp-elicitation)는 읽기도 승인을 물을 수 있다고만 하고 이 오류는 다루지 않는다. GA 2주째의 미완성이거나 버그일 수 있다. Picky에서는 `google_calendar_list_events`, `google_calendar_list_calendars`, Hub 캘린더, 회의 동기화, 회의 요약이 모두 `list_events`에 기대고 있고, 회의 기록은 초대받은 회의가 대부분이다. **이 상태로는 캘린더 읽기를 MCP로 옮길 수 없다**(6.3의 D6).

**그 밖의 결과.** 모두 실계정에서 부르고 REST로 결과를 다시 읽어 확인했다.

| 6.2의 항목 | 결과 |
|---|---|
| 2. 취소와 반복 | 반복 일정은 회차별로 온다(`recurringEventId`가 있다). 취소된 일정과 취소된 회차는 오지 않는다. 받을 방법(`showDeleted`에 해당하는 입력)이 없다. `orderBy: startTime`, `fullText`, `calendarId`, 쪽 넘기기는 된다. `pageSize`는 250까지고 251은 오류다 |
| 3. 일정 쓰기 | offset 있는 시각(`+09:00`)과 `Z` 시각 모두 그 시각으로 만들어진다. 종일 일정은 날짜와 `allDay: true`를 함께 줘야 한다(`allDay` 없이 날짜만 주면 자정에 시작하는 시간 일정이 된다). `notificationLevel: NONE`이면 참석자에게 메일이 가지 않고, 주지 않으면 간다(참석자의 메일함에서 확인). `update_event`는 준 필드만 바꾸고 시작만 바꾸면 길이를 유지한다. 빈 문자열을 주면 그 필드가 비워진다. 만든 직후 바로 고치면 "modified by another request"로 한 번 실패했다(5초 뒤에는 됐다) |
| 4. Sheets 쓰기 | 항상 사용자가 입력한 것처럼 해석한다(`=1+1`은 수식, `007`은 7, `2026-12-05`는 날짜). `RAW`로 쓸 방법이 없다(`valueInputOption`을 보내면 오류). 글자 그대로 넣으려면 앞에 `'`를 붙인다. `get_values`는 보이는 값(문자열)을 준다 |
| 5. Docs 읽기 | `content`는 REST의 문서 구조와 같은 모양이고 탭별(`tabs[].documentTab.body.content`)이다. 지금 코드와 같은 방식으로 같은 글이 나온다. 작은 문서도 응답이 65KB라 Picky가 글만 뽑아야 한다. `documentId`는 id여야 하고 링크는 안 된다(Picky가 이미 id를 뽑는다). Drive의 `read_file_content`는 같은 문서를 Markdown으로 준다 |
| 6. Gmail 답장 초안 | `threadId`를 보내면 오류다. `replyToMessageId`(메시지 id)를 주면 같은 스레드에 붙고, 받는 사람과 제목(`Re: ...`)이 채워지고, 본문은 준 글 뒤에 원문 인용이 붙은 HTML이 된다. 지금은 인용 없는 일반 글이다. 새 초안의 한글 제목, 줄바꿈, 참조는 그대로 들어간다. MCP의 스레드 id와 메시지 id는 REST의 것과 같다. `search_threads`는 스레드마다 메시지 요약(`sender`, `subject`, `date`, `snippet`)을 주고 50개까지다 |
| 7. Drive 파일 만들기 | 기본은 변환이다: `text/plain`, `text/markdown`, `text/html`은 Google 문서, `text/csv`는 스프레드시트가 된다. `disableConversionToGoogleType: true`면 준 형식 그대로다. 내용 없이 `contentMimeType`만 Google 형식으로 주면 빈 문서나 스프레드시트가 만들어진다. 검색은 `title contains`, `fullText contains`, `mimeType =`이 되고 REST의 `name contains`도 받는다. 만든 지 4초 뒤에는 검색에 잡혔다 |
| 8. 거절과 취소 | "허용 안함", 취소, 거부 모두 `isError: true`와 "Action canceled. The user declined the confirmation request."가 온다. `_meta`의 구조화된 오류는 오지 않아서 이 문장으로 알아봐야 한다. 다시 보낼 때 인자를 바꾸거나, `requestState`를 지어내거나 빼면 실행하지 않고 승인을 다시 묻는다. **서버가 내놓지 않은 허용 값(`ALLOW_AUDIENCE_ALWAYS`)을 보내도 실행됐다.** Picky는 서버가 준 선택지에 있는 값만 보내야 한다 |
| 9. 요청 배수 | 문서 기준으로 Calendar, Docs, Sheets, Drive는 호출 하나가 1회다. Gmail은 `search_threads`와 `list_drafts`가 10회다([Gmail 쿼터 문서](https://developers.google.com/workspace/gmail/api/guides/quotas)). Gmail은 사용자 자신의 프로젝트 한도를 쓴다. 콘솔의 Calendar MCP 쿼터 화면은 이날의 호출을 78회(1.56%)로 보여 줬고, 호출 수보다 많이 세지 않았다 |
| 10. 한도 초과 | 분당 한도는 HTTP 429이고 지수 백오프로 다시 시도한다. 하루 한도는 태평양 시간 자정에 풀린다. `isError`로 실패한 호출은 다시 시도하지 말라고 한다(한도만 쓴다). 실측하지 않았다 |

그 밖에 본 것:

- 남이 가진 파일은 Drive의 `read_file_content`, `get_file_metadata`와 Sheets의 `get_values`에서도 선언 없이는 막히고, 선언하면 승인을 묻는다(Docs의 `read_doc`과 같다).
- 승인 요청에는 `_meta`(`title`, `icons`, `isConfirmation`)가 실려 온다. Google 가이드는 아직 오지 않는다고 적었다. 있으면 쓰고 없어도 되게 만든다.
- 없는 도구는 JSON-RPC 오류 `-32602`, 잘못된 인자는 HTTP 400에 `isError`, 없는 일정은 HTTP 200에 `isError`다. 오류가 세 가지 모양으로 온다.
- "이 소유자 항상 허용"을 한 뒤 같은 일정의 `get_event`가 선언 없이는 됐고 선언하면 다시 물었다. 4.4의 Gmail(선언해야 저장된 승인이 적용된다)과 반대다. 승인 직후라 반영이 덜 됐을 수 있다. 저장된 승인의 동작은 구현 때 다시 확인한다.

**이 확인으로 계정에 남은 것:** 두 번째 계정을 주최자로 한 "이 소유자 항상 허용"(Calendar, 90일). 4.4의 Gmail `search_threads` 항상 허용. 시험용 일정과 파일, 초안은 지웠다.

**끝내 확인하지 못한 것:** Workspace 조직 계정과 관리자 정책(조직 계정이 없다). 승인이 7일 뒤 만료되는 것과 저장된 승인이 90일 뒤 만료되는 것(기다려야 한다). 하루 한도를 넘겼을 때의 실제 응답(공용 프로젝트를 막을 수 있어 하지 않았다).

## 5. 옮기는 방향

### 5.1 도구는 그대로 두고 전송만 바꾼다

`google-tools.ts`의 도구 이름, 설명, 입력 형식은 유지하고, `google-api.ts`의 REST 호출만 Google MCP 서버(streamable HTTP)를 부르는 클라이언트로 바꾼다. 토큰은 지금처럼 `ConnectorsAccess`에서 받는다.

이 방식을 고르는 이유:

- 도구 이름과 정의가 그대로라 프롬프트 캐시가 깨지지 않는다.
- Gmail 실행 전 확인, `<untrusted_google_content>` 래핑, Task worker의 읽기 전용 목록(`worker-google.ts`), 401 재시도와 refresh 규칙을 그대로 쓴다.
- elicitation을 Picky가 받아 `askUserQuestion`으로 보여 줄 수 있다. 4.2가 막히는 Pi MCP 경로와 달리 이 문제를 Picky 안에서 푼다.
- MCP 도구가 Picky 도구보다 많아도 모델에는 지금 범위만 보인다. 새 도구는 필요할 때 하나씩 더한다.

4.4의 실측 뒤에도 이 방향은 그대로다. 다만 "전송만"은 아니다. 입력과 결과의 모양이 도구마다 달라서 변환이 필요하고(6.4 단계 3의 표), Drive는 범위가 달라진다(5.5).

Pi 내장 MCP에 Google 서버를 등록하는 방식은 고르지 않는다. elicitation 처리가 없고, Google은 동적 client 등록을 지원하지 않아 Pi의 MCP 로그인을 쓸 수 없으며, 토큰 refresh와 Gmail 확인을 Picky가 잃는다.

### 5.2 쿼터: 공용 client와 사용자 자신의 client

| 선택지 | 장점 | 단점 |
|---|---|---|
| A. 공용 client 유지, Standard | 설정이 지금과 같다 | 모든 사용자가 하루 5,000회를 나눈다 |
| B. 공용 client, Scaled | 한도를 늘릴 수 있다 | 모든 호출 비용을 Picky가 낸다. 가격 미공개 |
| C. 사용자 자신의 client | 사용자마다 하루 5,000회. 과금 없음. local-first 원칙과 맞다 | 설정이 번거롭다. 심사받은 공용 앱의 장점을 잃는다 |

C는 Google이 새로 낸 "Personal mode onboarding"으로 부담이 줄었다. 본인 계정 전용 client를 앱 심사나 동의 화면 설정 없이 한 화면에서 만들고, API와 MCP 서비스도 함께 켠다. 지금 Gmail 설정 흐름(Desktop client를 손으로 만들고 "확인되지 않은 앱" 경고를 넘김)보다 단계가 적다.

Gmail은 이미 사용자 client를 쓴다. 4.4에서 기존 client가 그대로 받아들여졌으므로 client를 다시 만들 필요는 없고, 프로젝트에 Gmail MCP 서비스만 켜면 된다(6.4 단계 7). 공용 client는 A로 시작하되, 한도가 사용자 수에 묶여 있으므로(6.3의 D1) 호출을 줄이고 C를 선택 사항으로 준비한다.

### 5.3 비에이전트 읽기

Hub 캘린더 표시는 MCP로 함께 옮기는 쪽을 권한다. 단, 지금은 초대받은 일정이 있으면 MCP의 일정 목록이 실패한다(4.5). 고쳐지지 않으면 표시만 별도 client로 REST에 남기는 것이 대안이다(6.3의 D6). 비에이전트 client를 따로 두면 사용자가 Google 로그인을 두 번 해야 하고, 회의 요약처럼 같은 일정을 모델에 넘기는 경로와 경계가 흐려진다. 4.3에서 Hub 캘린더가 쿼터의 대부분을 쓴다고 나오면 그때 client 분리를 다시 본다.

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

## 6. 실행 계획

_2026-12-05 갱신. 4.4의 실측과 5.5의 결정을 반영했다. 아직 아무것도 구현하지 않았다._

### 6.1 목표와 기한

2027-02-01에 Picky의 모든 에이전트 경로가 Google MCP를 거쳐야 한다. Picky는 사용자가 업데이트해야 바뀌므로, 2월 1일에 맞춰 내면 늦다. **stable 릴리즈를 1월 18일 주에 내고**, 남는 2주를 자동 업데이트가 퍼지는 시간과 예비로 쓴다.

옮길 경로는 세 가지다(3.4).

| 경로 | 코드 | 사용자가 앞에 있나 |
|---|---|---|
| 도구 13개 (main agent, Pickle) | `google-tools.ts`, `picky-connectors-extension.ts` | 있다 |
| 같은 도구의 읽기 전용 부분 (Task worker, 예약 작업) | `runtime/task/worker-google.ts` | 없다 |
| 캘린더 읽기 (Hub 캘린더, 회의 동기화, 회의 요약) | `google-calendar-events.ts`의 `createMeetingCalendarReader` | 없다 |

### 6.2 구현 전에 확인할 것

2026-12-06에 모두 확인했다. 결과는 4.5에 있다. 하나가 계획을 바꿨다: **Calendar의 목록 도구가 남이 만든 일정이나 캘린더를 만나면 통째로 실패한다**(D6).

구현을 시작한 뒤 다시 볼 것:

- 위 Calendar 실패가 고쳐졌는지. 단계 1을 시작할 때와 단계 5 직전에 `tools/google-mcp-spike/`의 `invite`, `cals`를 다시 돌린다.
- 저장된 승인("항상 허용")이 선언한 호출과 선언하지 않은 호출에 각각 어떻게 적용되는지(4.5에서 Gmail과 Calendar가 달랐다).

### 6.3 결정이 필요한 것

| # | 결정 | 선택지와 권고 | 언제까지 |
|---|---|---|---|
| D1 | **공용 프로젝트의 쿼터** | 캘린더 동기화를 켠 Mac은 15분마다 일정을 읽는다(`CALENDAR_SYNC_INTERVAL_MS`). 하루 종일 켜 두면 Mac 한 대가 96회다. Calendar MCP는 프로젝트 전체가 하루 5,000회이므로 **그런 Mac 약 50대에서 찬다**(Hub 캘린더와 도구 호출을 빼고도). 선택지: (a) 동기화를 줄인다(간격을 늘리고, 회의가 없는 시간에는 쉬고, Hub 캘린더는 잠깐 캐시) (b) 사용자가 자기 client를 쓰게 한다(5.2 C, Personal mode) (c) Scaled로 올려 Picky가 낸다. 권고: 지금은 (a), 사용자가 늘면 (b)를 선택 사항으로 연다 | 단계 5 전 |
| D2 | **Gmail 실행 전 확인(Hub 설정)** | Google이 읽기마다 승인을 묻게 되므로 Picky의 확인과 겹친다. 선택지: (a) Picky의 확인을 없앤다 (b) 초안 만들기처럼 Google이 묻지 않는 호출에만 남긴다 (c) 그대로 둔다(두 번 묻는다). 권고: (b) | 단계 3 전 |
| D3 | **Drive 도구의 모양** (5.5 B의 세부) | (a) `google_drive_list_app_files`를 검색 도구로 바꾸고 읽기 도구를 더한다 (b) 기존 도구는 두고 검색·읽기 도구 둘을 더한다. 권고: (a). 이름과 설명이 실제와 맞아야 한다. Drive의 쓰기(고치기, 휴지통, 공유)는 내놓지 않는다 | 단계 6 전 |
| D4 | **"항상 허용"** | Google의 선택지를 그대로 보여 준다(가이드의 요구다). 정할 것은 Picky가 권하는지다. 예약 작업이 Gmail을 읽으려면 사용자가 한 번은 "이 도구 항상 허용"을 골라야 한다. 권고: 평소에는 권하지 않고, 예약 작업이 승인 때문에 막혔을 때만 수신함에서 방법을 안내한다 | 단계 4 전 |
| D5 | **업데이트하지 않은 사용자** | 2월 1일 뒤에도 옛 버전은 REST를 부른다. 공용 client가 제한되면 모든 사용자가 영향을 받는다. 선택지: (a) 릴리즈 노트와 Hub 안내만 (b) 옛 버전의 Google 연결을 끊는 방법을 만든다(지금은 그런 장치가 없다). 권고: (a)로 시작하고, stable 뒤 2주 동안 업데이트 비율을 본다 | stable 전 |
| D6 | **캘린더 읽기** (가장 급하다) | 4.5대로 `list_events`와 `list_calendars`는 남이 만든 항목이 있으면 실패하고, Picky 쪽에서 풀 방법이 없다. 선택지: (a) Google에 알리고(Workspace 개발자 지원, 이슈 트래커) 1월 4일까지 고쳐지는지 본다 (b) 고쳐지지 않으면 시간 범위를 쪼개 읽을 수 있는 일정만 모으고, 못 읽은 구간은 "Google 정책 때문에 읽지 못한 일정이 있어요"로 보인다. 초대받은 회의는 여전히 안 보이고 호출 수가 는다 (c) Hub 캘린더 표시만 에이전트가 아닌 별도 client로 REST에 남긴다(로그인이 두 번이 된다. 5.3). 회의 브리핑과 요약, `google_calendar_list_events` 도구는 에이전트 경로라 이 방법을 쓸 수 없다. 권고: 지금 (a)를 하고, 나머지 단계를 먼저 진행한다. 1월 4일에도 그대로면 (b)와 (c)를 함께 하고, 초대받은 회의의 브리핑이 줄어드는 것을 릴리즈 노트에 적는다 | 지금 신고, 1월 4일에 결정 |

### 6.4 단계

각 단계는 따로 커밋하고, 앞 단계의 검증이 끝나야 다음으로 간다. 3~7단계 동안은 core 설정 하나(`connectors.googleTransport`: `rest`/`mcp`)로 전송을 고르게 해서, beta에서 켜 보고 문제가 있으면 되돌릴 수 있게 한다. 이 설정은 2월 1일 뒤 REST와 함께 지운다.

**단계 0. 남은 확인과 결정** (12월 6일~12일)

- 확인은 12월 6일에 끝났다(4.5). 남은 것은 D1~D5의 결정과 D6의 신고다.
- 끝: D1~D5가 정해지고, Google에 Calendar 실패를 알렸다.

**단계 1. MCP 클라이언트** (12월 13일~17일)

- `agentd/src/features/connectors/google-mcp.ts`를 새로 만든다. `GoogleApi`와 같은 방식으로 토큰을 콜백에서 받는다.
- 4.2의 전송 규칙: 요청마다 `params._meta`(프로토콜 버전, `clientInfo`, 기능 선언), 헤더 `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, 응답은 JSON과 SSE 둘 다 읽는다. 세션은 없다.
- `Accept-Language`는 사용자의 Picky 언어로 보낸다. agentd에는 지금 이 값을 쓰는 곳이 없으므로, 앱이 도구 호출에 실어 보내는 경로를 정한다.
- 오류를 나눠서 돌려준다: 401(지금처럼 토큰을 새로 받아 한 번 더), 프로젝트의 서비스가 꺼짐(403 + "has not been used ... or it is disabled"), 승인 필요(`input_required`), 승인을 받을 수 없음(`-32021`), 사용자가 거절, 관리자가 차단, 한도 초과, 도구 오류(`result.isError`).
- 검증: 4.4에서 본 응답을 `contracts/google-mcp/`에 fixture로 두고(내용은 지어낸 값), 가짜 `fetch`로 각 경우를 지나는 테스트. 실계정은 `tools/google-mcp-spike/`로 한 번.

**단계 2. 승인 왕복** (12월 17일~22일)

- `input_required`가 오면 서버가 준 질문(`title`), 미리보기(`message`, Markdown), 선택지(`enum`과 `enumNames`)를 그대로 `askUserQuestion`에 올리고, 답을 `requestState`와 함께 같은 인자로 다시 보낸다. 최대 3번.
- 지금의 Gmail 확인(`askUserToAllow`)과 같은 규칙을 따른다: 질문을 띄울 화면이 없거나, 닫히거나, 오류가 나면 허용하지 않는다.
- 서버가 준 선택지에 없는 값은 보내지 않는다. 서버는 내놓지 않은 허용 값도 받아 실행한다(4.5).
- 거절은 구조화된 표시 없이 "Action canceled. The user declined the confirmation request."라는 문장으로만 온다. 승인 왕복에서 거절로 답한 경우는 Picky가 이미 알고 있으므로 문장에 기대지 않는다.
- 거절하면 도구 결과로 "사용자가 허용하지 않았다. 같은 일을 다른 도구로 다시 시도하지 말라"를 돌려준다. Google 가이드는 이 문장을 시스템 프롬프트에 넣으라고 하지만, 프롬프트를 바꾸지 않으려고 도구 결과에 둔다.
- 화면: 질문 카드가 Markdown 미리보기와 선택지 네 개까지를 제대로 그리는지 Mac과 휴대폰에서 본다. 제목 줄에는 어느 Google 서비스의 어느 도구인지 보여 준다(새 `presentation` 코드. `connectorGmailSearch`와 같은 자리).
- 검증: 승인, 거절, 닫기, 화면 없음, 턴 중단을 지나는 테스트. 테스트 일정 만들기를 실제 앱에서 한 번(사용자가 직접).

**단계 3. 도구 옮기기** (12월 22일~1월 2일)

도구의 이름, 설명, 입력은 그대로 두고 `run`만 바꾼다. 읽기부터 옮긴다.

| 순서 | Picky 도구 | MCP 호출 | 맞춰야 할 차이 |
|---|---|---|---|
| 1 | `google_docs_read` | Docs `read_doc` | `tabs[].documentTab.body.content`에서 지금 코드로 같은 글을 뽑는다. 탭이 여럿이면 모두 읽는다 |
| 1 | `google_sheets_read_range` | Sheets `get_values` | 결과가 `range`, `values`로 같다 |
| 2 | `google_calendar_list_calendars` | Calendar `list_calendars` | 구독한 캘린더가 있으면 실패할 수 있다(4.5, D6) |
| 2 | `google_calendar_list_events` | Calendar `list_events` | `timeMin`/`timeMax`를 `startTime`/`endTime`으로, `query`를 `fullText`로, 정렬은 `orderBy: startTime`. 반복 일정은 회차별로 온다. 한 번에 250개까지. 초대받은 일정이 있으면 실패한다(4.5, D6) |
| 3 | `google_docs_append_text` | Docs `update_doc` | `insertText` + `endOfSegmentLocation`. 4.4에서 됐다 |
| 3 | `google_sheets_update_range` | Sheets `update_values` | 항상 `USER_ENTERED`처럼 해석한다. `valueInputOption` 입력을 없앤다(정의가 바뀐다). 글자 그대로 넣으려면 앞에 `'`를 붙이라고 설명에 적는다 |
| 4 | `google_calendar_create_event`, `_update_event` | Calendar `create_event`, `update_event` | `notificationLevel: NONE`을 꼭 보낸다. 시각은 지금 형식 그대로 보내도 된다. 날짜만 온 입력은 `allDay: true`를 붙인다. 참석자는 `[{ email }]`. Google이 승인을 묻는다. "modified by another request"는 한 번 다시 시도한다 |
| 5 | `google_drive_create_file` | Drive `create_file` | `mimeType`을 `contentMimeType`으로. `asGoogleDoc`이 아니면 `disableConversionToGoogleType: true`를 보낸다 |
| 5 | `google_drive_list_app_files` | 단계 6에서 바꾼다 | |
| 6 | `google_gmail_search` | Gmail `search_threads` | 메시지 단위 목록이 스레드 단위가 된다. 최대 50개. 승인 없이 빠진 결과(`omittedContent`)는 "N개가 Google 승인이 없어 빠졌다"로 모델에 알린다 |
| 6 | `google_gmail_read_thread` | Gmail `get_thread` | `PLAIN_TEXT` 형식. HTML을 직접 벗기는 코드가 필요 없어진다 |
| 6 | `google_gmail_create_draft` | Gmail `create_draft` | 답장 입력을 `threadId`에서 답할 메시지의 id로 바꾼다(정의가 바뀐다. 검색 결과에 메시지 id가 있다). 답장 초안은 원문 인용이 붙고 받는 사람이 채워진다고 설명에 적는다 |

- 결과는 지금처럼 `<untrusted_google_content>`, `<untrusted_email_content>`로 감싼다.
- 도구 정의가 바뀌는 것(위의 "설명에서 뺀다", "입력이 바뀐다", 단계 6의 Drive)은 **한 릴리즈에 모은다.** 정의가 바뀌면 실행 중인 세션이 프롬프트 캐시를 다시 쓴다.
- 검증: 도구마다 fixture로 입력 변환과 결과 모양을 보는 테스트(지금의 `google-tools` 테스트 자리). 실계정에서 13개를 한 번씩.

**단계 4. 사용자가 앞에 없는 실행** (1월 2일~8일)

- Task worker와 예약 작업도 기능을 선언하고 부른다. 사용자가 "항상 허용"해 둔 호출은 그대로 돈다(4.4).
- 승인이 필요하다고 돌아오면:
  - main agent의 Task: 그 질문을 대화로 올린다. Vault가 쓰는 `main-question-queue`와 같은 길이다(`runtime/task/vault-calls.ts`, `features/task-vault/`가 본보기).
  - 예약 작업: 실행을 "Google 승인이 필요해서 못 했다"로 끝내고 수신함에 남긴다. 무엇을 허용해야 하는지와, 대화에서 같은 일을 한 번 시키고 "항상 허용"을 고르면 된다는 안내를 적는다(D4).
  - 회의 자료 Task: 그 자료를 "승인 필요"로 표시하고, 회의 화면에서 사용자가 눌러 다시 읽게 한다. 첫 릴리즈에서는 오류 문구만 내고 이 화면은 뒤로 미룰 수 있다.
- `isUnattendedGoogleTool`, `isScheduledJobGoogleTool`의 규칙(읽기만, Gmail은 예약 작업만)은 그대로 둔다.
- 검증: 승인이 저장된 경우와 아닌 경우를 worker에서 지나는 테스트. 예약 작업 하나를 실제로 돌려 수신함 글을 본다.

**단계 5. 캘린더 읽기** (1월 5일~10일, D6에 따라)

- 시작 전에 Calendar 실패(4.5)를 다시 확인한다. 고쳐졌으면 아래대로, 아니면 D6의 (b)와 (c)로 간다.
- `createMeetingCalendarReader`를 MCP로 옮긴다. 한 번에 250개, 4쪽까지인 지금 한도를 지킨다.
- MCP는 취소된 일정을 주지 않는다(4.5). 회의 동기화가 "읽은 범위 안에서 목록에 없어진 일정"을 취소로 보도록 바꾼다. 읽기가 실패했거나 일부만 읽은 때에는 없어졌다고 보면 안 된다. 상태 규칙이 바뀌므로 `contracts/meetings/`의 시나리오를 먼저 더한다.
- Google 승인이 필요해 일정이 빠진 경우를 `notConnected`와 다른 상태로 Host에 알리고, Hub 캘린더가 그 상태를 보여 준다(프로토콜에 값이 하나 는다: Swift와 TypeScript, fixture를 함께).
- D1에 따라 호출을 줄인다. 줄인 뒤 Mac 한 대의 하루 호출 수를 세어 4.3에 적는다.
- 검증: 동기화 시나리오 테스트, 실계정에서 Hub 캘린더와 브리핑 한 번.

**단계 6. Drive 범위 넓히기** (1월 5일~12일, D3에 따라)

- 검색 도구(`search_files`)와 읽기 도구(`read_file_content`)를 낸다. 검색식은 모델이 Drive MCP 문법으로 쓰게 하지 않고, 도구 입력(이름에 들어간 말, 본문에 들어간 말, 종류, 최근 순)을 Picky가 검색식으로 바꾼다. 문법이 REST와 다르고, 틀리면 HTTP 200에 오류로 온다(4.4).
- 문구를 실제 범위에 맞춘다(`picky-ux-writing` 스킬로, 한국어와 영어 함께):
  - 도구 설명의 "The tool can later see only files it created or the user chose", "Other Drive files are not visible"
  - Hub 통합 화면의 Drive 항목 설명(`hub.connectors.google.service.drive.detail` 등)과 연결 확인 문구
  - `docs/connectors.md`, `docs/user-manual.md`
  - 개인정보처리방침 `picky-day/src/content/docs/privacy.md`와 `ko/privacy.md`의 "Drive(Picky에서 고르거나 만든 파일만)". 방침의 링크는 그대로이므로 Google 재심사 대상이 아니다. picky.day를 다시 배포한다
- 이미 연결한 사용자는 다시 로그인하지 않아도 범위가 넓어진다. 업데이트 뒤 처음 한 번, Drive에서 Picky가 볼 수 있는 범위가 바뀌었다고 알린다(Hub 통합 화면의 안내 한 줄).
- 검증: 검색식 변환 테스트, 실계정에서 내 파일 찾기와 읽기, 남의 파일 읽기(승인 질문).

**단계 7. Gmail 설정 안내** (1월 8일~14일)

- 새 사용자: `PickyGmailSetup`의 단계와 `pickleInstruction`에 Gmail MCP 서비스 켜기와 "Use this client for an AI-powered agent" 선택을 넣는다. Google의 Personal mode 설정 화면(한 화면에서 API, MCP 서비스, client를 만든다)으로 단계를 줄일 수 있는지 본다. 이 계정처럼 프로젝트를 더 만들 수 없는 경우에도 되는지 확인한다.
- 이미 연결한 사용자: 다시 로그인할 필요는 없다. 프로젝트에서 서비스 하나만 켜면 된다. Gmail 호출이 "서비스가 꺼져 있다"로 실패하면 Gmail 카드에 "Google Cloud에서 Gmail MCP를 켜야 해요"와 그 프로젝트의 링크를 보인다(`GmailClientRecord.projectId`가 있다). 카드 상태가 하나 늘므로 프로토콜과 fixture를 함께 고친다. `needsReauthReason`은 쓰지 않는다. 로그인을 다시 시키는 사유가 아니다.
- 검증: 서비스가 꺼진 응답 fixture로 카드 상태 테스트. 화면은 render gallery로.

**단계 8. 연결 해제 뒤 데이터** (1월 10일~16일, 5.4)

- 연결 해제 때 지울 것을 정하고 만든다: 세션 파일의 Google 도구 결과, 회의 자료 요약 중 Google 링크에서 온 것, Task 세션.
- Drive 범위가 넓어져서(5.5) 남는 내용도 늘었다. 개인정보처리방침의 "연결 해제와 삭제"를 실제 동작에 맞춘다.
- memory에 대한 2b의 해석은 이 단계에서 정하지 못하면 "Google 도구 결과는 기억의 원천으로 쓰지 않는다"를 먼저 적용한다.

**단계 9. 내보내기** (1월 12일~2월 1일)

- beta: 단계 3이 끝나면 `mcp`를 고를 수 있는 beta, 단계 7까지 끝나면 `mcp`가 기본인 beta.
- stable: 1월 18일 주. 릴리즈 노트에 일정 만들기에 Google의 승인 질문이 생긴 것, Drive 범위, Gmail 사용자가 할 일을 적는다.
- 2월 1일 뒤: `connectors.googleTransport`와 `google-api.ts`의 REST 경로를 지운다. `docs/connectors.md`의 "Google을 MCP로 쓰지 않은 이유"를 고친다.
- `third-party/watchlist.json`에 MCP 프로토콜 버전(2026-07-28)과 Google의 승인 가이드를 지켜볼 항목으로 넣는다.

**단계 10. 쿼터 등급** (3월 말까지)

- 콘솔의 Dashboard에서 MCP 사용량을 보고 Standard로 버틸지 정한다. 4월 1일부터 한도가 강제되고 Scaled는 첫 요청부터 과금된다.

### 6.5 일정

| 주 | 할 일 |
|---|---|
| 12월 6일~12일 | 단계 0: 확인은 끝났다. 결정(D1~D5), Google에 Calendar 실패 알리기 |
| 12월 13일~26일 | 단계 1~3: 클라이언트, 승인 왕복, 읽기 도구. 고를 수 있는 beta |
| 12월 27일~1월 9일 | 단계 3(쓰기, Gmail), 4, 5, 6 |
| 1월 4일 | D6: Calendar 실패를 다시 확인하고 대안으로 갈지 정한다 |
| 1월 10일~16일 | 단계 7, 8. `mcp`가 기본인 beta |
| 1월 18일 주 | stable |
| 2월 1일 | Addendum 발효. 그 뒤 REST 제거 |
| 3월 말 | 단계 10 |

### 6.6 위험

| 위험 | 대비 |
|---|---|
| Calendar 목록이 초대받은 일정에서 실패한다(4.5). 기한까지 고쳐지지 않을 수 있다 | D6. 지금 Google에 알리고, 1월 4일에 대안으로 갈지 정한다. 캘린더가 아닌 도구는 영향이 없으므로 먼저 옮긴다 |
| 사용자가 늘면 Calendar 한도가 찬다 | D1. 단계 5에서 호출을 줄이고 센다 |
| 승인 질문이 많아져 쓰기 불편하다 | Google의 "항상 허용" 선택지를 그대로 보여 준다. Gmail은 D2로 이중 질문을 없앤다 |
| 저장된 승인이 90일 뒤 만료되어 예약 작업이 멈춘다 | 단계 4: 수신함에 이유와 방법을 남긴다 |
| Google이 MCP 도구나 승인 규칙을 바꾼다(GA 2주째다) | 응답을 fixture로 두고, 스파이크 스크립트로 다시 확인한다. watchlist에 넣는다 |
| 조직 계정의 관리자 정책을 본 적이 없다 | 관리자 차단 오류를 문구로만 대비한다. 조직 계정 사용자의 제보를 받는다 |
| 업데이트하지 않은 사용자가 REST를 계속 부른다 | D5 |

## 7. Picky 밖의 영향

커뮤니티 `gws` CLI(`~/.config/gws/client_secret.json`을 쓰는 개인 스킬)도 REST를 부르므로 에이전트가 쓰면 같은 규정 대상이다. `gws` README도 에이전트 용도로는 공식 [`gwscli`](https://developers.google.com/workspace/guides/workspace-cli)를 쓰라고 안내한다. Picky 코드와는 무관하다.

## 출처

- [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools)
- [Rollout roadmap and key dates](https://developers.google.com/workspace/tools-safety)
- [Configure the Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers)
- [Calendar MCP 설정](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server), [Docs MCP 설정](https://developers.google.com/workspace/docs/api/guides/configure-mcp-server), [Drive MCP 설정](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server)
- [Google Workspace makes MCP mandatory for AI agents (techstackups)](https://techstackups.com/articles/google-workspace-ai-agents-mcp/)
