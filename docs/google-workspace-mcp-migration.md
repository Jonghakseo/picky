# Google Workspace MCP 의무화 대응

_작성: 2026-11-27. 상태: 분석. 구현은 아직 시작하지 않았다._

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
| Gmail | 검색, 스레드 읽기, 초안 만들기와 목록, 라벨, 휴지통 | 발송, 답장, 전달, 초안 수정(partner 전용), 첨부 다운로드, 첨부 있는 초안 |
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
| Gmail용 사용자 자신의 client | `PickyGmailSetup.pickleInstruction`과 Hub 직접 설정 안내에 지정 단계가 없다 | MCP가 `invalid token`으로 거절한다. 이미 연결한 사용자는 client에 지정을 붙이거나, 붙일 수 없으면 새 client를 만들어야 한다 |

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

**2026-12-05 Docs·Drive 실측:** 번들 client로 `docs`, `drive` 그룹만 요청하고 실제 승인 범위에 추가 scope가 없음을 확인했다. 같은 client로 빈 Google 문서를 만들고 REST로 다시 찾았다. Docs·Drive MCP의 `tools/list`는 인증 없이도 성공했지만, 같은 권한의 토큰으로 실행한 `read_doc`와 `search_files`는 각각 HTTP 403과 `result.isError: true`를 반환했다. 두 오류 모두 `czcz-init`의 해당 MCP API가 사용된 적이 없거나 비활성 상태이니 활성화하라는 내용이었다. **scope 부족을 확인한 결과가 아니다.** 공용 프로젝트에서 두 서비스를 활성화한 뒤 같은 문서와 권한으로 다시 호출했다. Docs `read_doc`와 Drive `search_files` 모두 HTTP 200, 도구 오류 없음, 대상 문서 일치를 확인했다. Drive는 제목만 보내면 HTTP 200이라도 `result.isError`로 실패한다. [공식 검색 문법](https://developers.google.com/workspace/drive/api/reference/mcp/tools_list/search_files)에 따라 `title = '<테스트 문서 제목>'`을 썼다. 앱이 만든 문서를 읽고 찾는 이 두 호출에는 `drive.readonly` 추가나 그에 따른 재심사가 필요하지 않다. Docs·Drive 쓰기, 다른 서비스, 사용자 확인 요청 및 쿼터는 이번 실측에 포함하지 않았다.

### 4.2 elicitation

Google MCP는 민감한 호출에 form elicitation을 보낸다. Pi 내장 MCP 클라이언트(`@earendil-works/pi-coding-agent` 1.6.0의 `dist/extensions/mcp`)에는 elicitation 처리가 없다. Notion처럼 Pi MCP에 얹으면 확인 요청이 사용자에게 보이지 않고 호출이 실패하거나 멈출 가능성이 크다.

확인 방법: `google_calendar_create_event`, `google_docs_append_text`, `google_gmail_create_draft`에 대응하는 MCP 호출이 elicitation을 보내는지, elicitation을 지원하지 않는다고 선언한 클라이언트에는 어떻게 답하는지 본다.

### 4.3 호출 수

Hub 캘린더 한 번 열기, 회의 브리핑 한 번, 일반적인 Pickle 작업 하나가 MCP 요청을 몇 회 쓰는지 센다. Gmail 검색처럼 한 번에 여러 회로 세는 도구가 있으므로 실제 대시보드([API quotas dashboard](https://developers.google.com/workspace/guides/quota-dashboard)) 숫자로 확인한다.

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

## 6. 할 일

| 순서 | 일 | 기한 |
|---|---|---|
| 1 | 4.1~4.3 실측 스파이크 | 12월 초 |
| 2 | scope 결과에 따라 방향 확정(재심사 필요 여부) | 실측 직후 |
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
