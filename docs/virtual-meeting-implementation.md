# 가상 회의 구현 계획

- 작성일: 2026-11-22 (KST)
- 상태: 구현하고 `main`에 병합했다(2026-11-22). 자동 검증은 통과했고, 실제 앱에서 마이크·받아쓰기·TTS·모델로 대화해 본 적은 없다(9절). 이 문서는 구현의 정본이다.
- 기획: [virtual-meeting-plan.md](./virtual-meeting-plan.md) (결정 2절, 설계 3절, 스파이크 7절)
- 시안: `.agents/skills/picky-swift-ui-mockup/references/virtual-meeting/` (README와 `VirtualMeetingMockup.swift`). 화면과 문구의 기준이다.
- 계약 코드: `agentd/src/domain/meeting.ts`의 "Virtual meetings" 절, `agentd/src/host/meeting-protocol.ts`의 새 명령과 이벤트. 이 둘은 단위들이 함께 쓰는 정본이고, 바꿔야 하면 보고에 적는다(직접 바꾸지 않는다).
- 상태 규칙의 모델: `tools/virtual-meeting/tla/VirtualTalk.tla` (`run.sh`로 검사)

## 1. 범위

넣는 것: 눌러서 말하기와 핸즈프리, 페르소나(처음 여섯 개를 한 번 넣고 그 뒤로는 모두 사용자의 것), 상대 없이 Picky와 대화, 사전 맥락과 자료, 글 입력, 두 목소리 녹음, 일시정지(사용자, 5분 무음), 끝내기, 끝난 회의 이어서 대화, 정리(상대가 무엇을 볼지 적어 둔 경우에만 피드백이 붙는다), Hub 화면(시작 시트, 상대 관리, 목록 행, 상세), 도크 행과 회의 카드, `picky meeting-virtual-*`와 `picky meeting-persona-*`, 메인 에이전트 규칙.

넣지 않는 것: 페르소나별 목소리, 다자 회의, 폰(PWA) 화면, 대화 중 도구 사용, 도크 "새로 만들기"의 항목(2026-11-22 결정).

기획과 달라진 것:

- 상태 `conversing`을 새로 두지 않는다. 가상 회의는 녹음하는 회의이므로 `recording`과 `paused`를 그대로 쓰고, `source: "virtual"`로 구분한다. "마이크를 쓰는 회의는 하나"라는 규칙과 일시정지·끝내기 명령이 그대로 적용된다.
- 앱이 죽으면 `paused`가 되지 않는다. 녹음한 회의와 같은 복구를 탄다: 앱이 다시 뜨면 남은 트랙을 살려 `finished`(`interrupted`)를 보고하고 회의는 정리로 간다. 사용자는 "이어서 대화"로 다시 연다.
- 상대가 말한 것은 답 하나가 끝난 뒤가 아니라 문장마다 전사에 쓴다(`reportMeetingSpoken`). 죽어도 들은 데까지 남는다.
- 상대를 고르지 않으면 페르소나 없이 Picky가 제 말투로 대화하고, 그때 상대의 이름은 `Picky`다(`MEETING_NO_PERSONA_NAME`). 시작 시트 맨 앞에 지울 수 없는 "Picky" 칩을 둔다(기획 6절의 추천안).

## 2. 구조

```mermaid
flowchart LR
  subgraph App[Picky.app]
    ENG[대화 엔진 S1<br/>말 기계, 오디오, 받아쓰기, TTS, 녹음]
    CO[PickyMeetingCoordinator S4]
    ST[PickyMeetingStore S2] --> HUB[Hub 화면 S2]
    ST --> HUD[도크 행, 회의 카드 S3]
    CO --- ENG
    CO --- ST
  end
  subgraph Host
    MS[회의 서비스 + meeting-virtual T1] --> DB[(picky.db)]
  end
  CLI[picky meeting-virtual-* T2] --> MS
  CO <-->|meetingWorker| MS
  ST <-->|meetings| MS
  MS -->|MeetingReplier| P[primary: features/virtual-meeting T2]
  MS -->|MeetingSummarizer| P
```

- Host가 회의, 전사, 페르소나의 유일한 writer다.
- 턴 번호는 앱이 센다. 사용자의 발화 하나가 턴 하나이고(1부터, 일시정지와 이어서 대화를 건너 이어진다), 그 발화에 대한 상대의 답이 같은 번호를 가진다. 상대가 여는 첫 말은 턴 0이다.
- 흐름: 앱이 `submitMeetingUtterance(turn)` → Host가 전사에 쓰고 primary에 답을 청함 → primary가 문장 단위로 흘려보냄 → Host가 `meetingReplyChunk(turn, index, text)`로 앱에 전달 → 앱이 재생하고 문장이 끝날 때마다 `reportMeetingSpoken` → Host가 전사에 씀.

## 3. 상태 규칙 (TLA+ 모델의 불변식)

`tools/virtual-meeting/tla/VirtualTalk.tla`를 `draft`(첫 설계), `tagged`, `settled`(멈추기 전에 듣던 말을 마무리하되 다시 시작의 턴은 옛 규칙), `turned`(다시 시작에서 앱이 자기 턴을 지킴), `full`(지금 규칙) 다섯 모드로 검사했다(상한: 턴 2, 문장 2, 일시정지 1, 다시 시작 1, 이어서 대화 1, 앱 죽음 1, 큐 4). `full`은 여섯 불변식을 모두 지킨다. `turned`는 `NoStuckWaiting`이 깨진다: 멈추기 요청이 앱에 닿기 전에 다시 시작하고 끼어들면, 끼어들기의 `cancel`이 다시 시작한 답을 멈춘다(아래 표, 셀프힐링 2사이클에서 고침). 다시 시작 버튼은 Host 상태를 보고 켜지므로 모델은 Host가 `paused`이면 앱이 아직 멈추는 중이어도 다시 시작을 누를 수 있게 둔다. 규칙을 바꾸면 모델을 같이 바꾸고 다시 돌린다. 모드별 결과와 반례는 `tools/virtual-meeting/tla/README.md`에 있다.

| 불변식 | 뜻 | 지키는 규칙 | `draft`에서 깨진 시나리오 |
| --- | --- | --- | --- |
| `NoStaleSpeech` | 방금 한 말의 답으로 예전 말의 답을 듣지 않는다 | 답의 문장은 턴 번호를 달고, 앱은 지금 턴이 아닌 문장을 버린다. Host는 새 발화나 `cancelMeetingReply`를 받으면 쓰던 답을 멈춘다 | 말하고, 답이 오기 전에 다시 말하면 첫 말의 답이 둘째 말의 답으로 재생됨 |
| `NoUnanswered` | 녹음 중이고 앱이 듣는 중이면, 사용자의 마지막 발화는 답을 받았거나 답이 실패했다고 알렸다. 상대가 여는 회의면 전사가 비어 있지 않거나 여는 말이 실패했다고 알렸다 | 다시 시작(`resume`)과 이어서 대화(`continue`)는 전사가 사용자의 말로 끝나 있으면 그 턴의 답을, 상대가 여는 회의에서 전사가 비어 있으면 턴 0의 여는 말을 시작하고 앱에 `replyPending`으로 알린다 | 말하고, 답이 오기 전에 앱이 죽고, 이어서 대화하면 질문이 답 없이 남음. 답을 기다리다 일시정지해도 같음. 상대가 여는 회의에서 첫 말 전에 멈추거나 앱이 죽어도 같음(셀프힐링 1사이클) |
| `HeardIsWritten` | 정리를 쓸 때 전사에는 사용자가 들은 문장이 모두 있다 | 문장마다 보고한다. Host는 끝내기를 받은 뒤에도 `reportMeetingCapture finished`가 올 때까지 발화와 들은 문장을 받는다 | 상대가 말하는 중에 끝내면, 잘린 문장의 보고가 버려짐 |
| `NoStuckWaiting` | 오지 않을 메시지를 기다리는 쪽이 없다 | 답은 `done`이나 `error`로 반드시 끝난다. 일시정지와 끝내기는 쓰던 답을 멈춘다. 앱은 다시 시작(`resume`)과 이어서 대화(`start`)를 받을 때 자기 턴이 Host가 준 `turn`보다 크면(멈추며 마무리해 보낸 발화가 Host에 늦게 닿음) 자기 턴을 지키고 `thinking`으로 간다. 그 밖에는 Host의 `turn`과 `replyPending`을 따른다(셀프힐링 2사이클). Host는 `replyPending: true`인 캡처 요청(`resume`, 상대가 여는 회의나 이어서 대화의 `start`)을 보낸 뒤 앱이 그 요청을 처리했다고 보고할 때(`reportMeetingCapture`의 `resumed`, `started`)까지 온 `cancelMeetingReply`를 버린다. 한 연결은 순서를 지키므로 그 취소는 앱이 요청을 처리하기 전에, 그 전의 답을 두고 보낸 것이다. 보고는 종류별로 센다: 앞선 다시 시작의 `resumed`가 늦게 닿아도 뒤의 다시 시작을 기다리는 것은 끝나지 않는다. 그 사이의 발화는 평소처럼 쓰던 답을 멈추고 새 턴의 답을 시작한다. 일시정지, 끝내기, 워커 교체, 캡처의 끝은 기다림을 푼다(셀프힐링 2사이클) | (`settled`) 듣는 중에 멈추기, 앱이 멈추기를 받기 전에 다시 시작: 앱이 마무리한 발화 N+1이 Host에 닿기 전에 Host가 `turn: N`으로 다시 시작을 보내고, 앱이 N으로 돌아가 N+1의 답을 버림(`NoUnanswered`, 다음 발화가 다시 N+1이라 `TranscriptInOrder`도). (`full`, 남음) 말하는 중에 멈추기, 곧바로 다시 시작, 앱이 멈추기를 받기 전에 끼어듦: 끼어들기의 턴 N `cancel`이 Host가 다시 시작한 턴 N의 답을 멈추고 앱은 `thinking`에 남음. `cancel`이 턴만 달아 생긴다(`turned`. `full`은 보고 전의 취소를 버려 지킨다) |
| `TranscriptInOrder` | 전사는 말한 순서대로다 | 앱은 잘린 문장의 보고, 취소, 새 발화를 이 순서로 보낸다. Host는 가상 회의의 줄을 쓸 때 `startMs`를 그 run에서 마지막으로 쓴 줄의 `startMs` 이상으로 올린다(`endMs`도 그 이상). 끼어든 발화의 시작은 인식기가 잡은 말 시작이라 잘린 문장보다 앞설 수 있고, 전사는 `startMs`로 읽기 때문이다 | (모델 밖, 셀프힐링 1사이클) A 보고, 잘린 B 보고, 취소, B보다 앞선 `startMs`의 발화: 전사와 답의 history가 B로 끝나 방금 한 말이 답을 받지 못함 |
| `AgreeAtRest` | 오가는 메시지가 없으면 Host와 앱이 일시정지와 종료에 대해 같은 상태다 | 상태를 바꾸는 것은 Host뿐이다. 앱의 무음 타이머도 `pauseMeetingRecording`을 보낼 뿐 스스로 멈추지 않는다 | |

모델에 넣지 않은 것: 회의 삭제, 여러 회의, 자료가 대화 중에 도착하는 것, primary 연결이 끊기는 것(답의 `error`로 본다), 메시지 유실(WebSocket은 순서대로 전달하거나 끊긴다. 끊기면 앱 죽음과 같다).

앱과 Host의 연결이 끊기면 앱은 그 사실을 아는 즉시 대화를 멈추고(마이크를 닫고) 트랙을 보관한다. 다시 붙은 Host가 그 회의의 복구를 요청하면 보관한 결과를 `finished`(`interrupted`)로 보고하고, 회의는 정리로 간다. 사용자는 "이어서 대화"로 다시 연다. 멈출 때 엔진이 낸 보고(마무리한 마지막 발화, 잘린 문장, 취소)와 끊긴 뒤 보내지 못한 보고는 회의별로 순서대로 쌓아 두었다가, 복구 요청이 오면 `finished` 앞에 그 순서대로 보낸다. Host는 그때 회의가 아직 `recording`이나 `paused`라 받는다. 끊김을 앱이 알기 전에 보내다 실패한 보고만은 버려진다(로그에 남는다). 트랙은 보관했는데 `finished`만 보내지 못한 때도 회의를 `failed`로 만들지 않고 같은 방식으로 두었다가 다음 복구 요청(또는 같은 generation의 끝내기)에서 보고한다. 끊김을 앱이 알아채기 전에 복구 요청이 먼저 오면(같은 generation) 그때 같은 방식으로 멈춘다.

멈추는 동안 마무리한 발화가 Host에 다시 시작 요청보다 늦게 닿는 경우(멈추기 직후 다시 시작): 앱의 턴이 `resume`의 `turn`보다 크면 앱은 자기 턴을 지키고 그 답을 기다린다(`thinking`). Host는 늦게 닿은 발화를 `recording`에서 평소처럼 받아 답을 시작한다. 그렇지 않으면 `resume`의 `turn`과 `replyPending`을 따른다. 이어서 대화의 `start`는 새 말 기계로 시작하고, 앞 대화의 발화는 `finished`보다 먼저 Host에 닿아 있으므로 이 경우가 생기지 않는다.

## 4. 계약 요약

코드가 정본이다. 여기는 길잡이다.

- `MeetingSummary.source`: `virtual`이 더해졌다. `MeetingSummary.virtual`(`personaName`, `mode`, `pausedBySilence`), `MeetingDetail.persona`(`id`, `description`, `opens`, `feedback`: 회의가 시작될 때 복사한 것), `MeetingNotes.feedback`.
- 전사: 사용자의 줄은 `speaker: "me"`, 상대의 줄은 `voice: 1`(`MEETING_PERSONA_VOICE`)이고 run의 `voiceNames`가 그 목소리를 상대의 이름으로 부른다. run의 `transcriber`는 `"virtual"`이다. 시각은 회의 녹음의 위치(ms)다.
- 사용자 명령: `startVirtualMeeting`, `continueVirtualMeeting`, `listMeetingPersonas`, `saveMeetingPersona`, `deleteMeetingPersona`, `seedMeetingPersonas`. 일시정지·다시 시작·끝내기는 `pauseMeetingRecording`(무음이면 `reason: "silence"`), `resumeMeetingRecording`, `stopMeetingRecording`.
- 필드 이름: 명령 envelope가 이미 쓰는 키는 피한다. 페르소나의 id는 `personaId`다(`saveMeetingPersona`는 선택이고 없는 id면 `meetingPersonaNotFound`로 거절, `deleteMeetingPersona`는 필수). `id`는 명령 자신의 id이고 결과의 `commandId`가 된다. `startVirtualMeeting`의 사전 맥락은 `contextText`다(`context`는 앱 envelope의 컨텍스트 패킷 키). 이름 없는 일회용 상대(`persona`에 `name`이 없음)는 `Picky`로 불리므로, CLI는 `--persona-name`을 받고 메인 에이전트 규칙은 이름을 붙이라고 한다.
- 워커 명령: `submitMeetingUtterance`, `reportMeetingSpoken`, `cancelMeetingReply`, 그리고 기존 `reportMeetingCapture`.
- Host → 워커: `meetingCaptureRequested`에 `conversation`(`mode`, `personaName`, `turn`, `replyPending`, `offsetMs`)이 붙으면 가상 회의다. `meetingReplyChunk`(`turn`, `index`, `kind: text | done | error`).
- 스냅샷: `meetingsSnapshot.personas`.
- Host → primary: `MeetingReplier.reply(request, onSentence, signal)`(`MeetingReplyRequest`), `MeetingSummaryRequest.virtual`과 `MeetingSummaryResult.feedback`.
- 원격(폰)에서 시작된 요청은 `startVirtualMeeting`과 `continueVirtualMeeting`을 거절한다(`meetingRemoteRefused`).

## 5. 작업 단위와 파일 소유

각 단위는 자기 git worktree(`~/.worktrees/picky/vm-<단위>`)와 브랜치(`vm/<단위>`)에서 일한다. `/Users/orbitlab/Documents/picky`(main)는 건드리지 않는다. 소유하지 않은 파일은 고치지 않고, 고쳐야 하면 보고에 적는다.

| 단위 | 내용 | 소유 파일 |
| --- | --- | --- |
| T1 Host | 6.1 | `agentd/src/host/meeting-virtual*.ts`, `meeting-personas*.ts`(새 파일), `meeting-service.ts`, `meeting-store.ts`, `meeting-mappers.ts`, `meeting-policy.ts`, `picky-db.ts`, `session-relay-meetings.ts`와 스냅샷·워커 이벤트 연결에 필요한 Host 파일, `contracts/meetings/`의 새 픽스처, 자기 테스트 |
| T2 primary와 CLI | 6.2 | `agentd/src/features/virtual-meeting/**`(새 슬라이스), `agentd/src/features/meeting-notes/**`(피드백), `agentd/src/runtime/`의 스트리밍 추가분, `agentd/src/host/primary-client-link.ts`, `agentd/src/host/meeting-reply-link.ts`(새 파일), 슬라이스 등록에 필요한 `protocol.ts`·`server.ts`·`bootstrap.ts` 부분, core 설정 키, `agentd/src/cli/meeting-cli.ts`와 `cli.ts`, `agentd/src/domain/picky-runtime-contract.ts`, 자기 테스트 |
| S1 대화 엔진 | 6.3 | `Picky/Meetings/Conversation/**`(새 폴더), TTS 소리를 PCM으로 얻는 데 필요한 `Picky/Companion/Speech/`와 제공자 파일의 추가분, `PickyTests/PickyConversation*Tests.swift` |
| S2 프로토콜, 저장소, Hub | 6.4 | `Picky/Protocol/PickyMeetingProtocol.swift`, `Picky/Meetings/Store/**`, `Picky/Hub/Meetings/**`, 페이지 연결에 필요한 Hub 파일, `PickyTests/PickyMeeting{Protocol,Store}*Tests.swift`와 Hub 회의 테스트 |
| S3 HUD | 6.5 | `Picky/HUD/Meetings/**`, `Picky/HUD/Dock/PickyHUDDockMeetingViews.swift`, `PickyTests/PickyMeetingHUD*Tests.swift` |
| S4 통합 (병합 뒤) | 6.6 | `Picky/Meetings/PickyMeetingCoordinator.swift`, `PickyMeetingPresentationBuilder.swift`, `PickyMeetingHUDController.swift`, 음성 단축키 연결(`Picky/Companion/`), `agentd/src/host/main.ts`의 한 줄 연결 |

문구: Swift 단위는 `Picky/Resources/Localizable.xcstrings`를 고치지 않는다. 쓰는 키를 `tools/virtual-meeting/strings/<단위>.json`에 `{"키": {"ko": "…", "en": "…"}}` 형식으로 적어 커밋하면 통합 때 카탈로그에 합친다. 키는 `meeting.virtual.`(HUD)와 `hub.meetings.virtual.`(Hub)로 시작한다. 문구는 시안과 `design/UX_WRITING.md`를 따른다: 눌러서 말하기, 핸즈프리, 상대, 잠시 멈추기, 이어서 대화, 대화 끝내기. 영어 이름은 "Meeting with Picky"다.

## 6. 단위별 내용

### 6.1 T1 Host

- `picky.db` 마이그레이션 하나: `meetings`에 가상 회의 열(말하는 방식, 페르소나의 id·이름·설명·여는 쪽·피드백, 무음으로 멈춤, 마지막 턴), `meeting_notes.feedback`, `meeting_personas` 표, 씨앗을 넣었는지의 표시. `meetings.source`에는 CHECK가 있어 `'virtual'`을 넣으려면 표를 다시 만들어야 한다. 그러지 말고 DB에는 `'recorded'`로 두고 가상 회의 열이 있으면 mapper가 `source: "virtual"`로 내보낸다.
- 새 파일에 둔다(`meeting-service.ts`는 줄 수 한도에 가깝다): 페르소나(목록, 저장, 삭제, 한 번만 받는 씨앗), 시작과 이어서 대화, 발화·들은 문장·취소, 답 중계.
- `startVirtualMeeting`: 원격 거절(폰의 연결, 그리고 폰에서 시작된 턴의 `picky meeting-virtual-*`: relay가 `callerContext`를 확인한다), 워커 없음 거절, 다른 회의가 `recording`/`paused`면 `meetingRecordingBusy`. 페르소나를 풀어 회의에 복사한다(없으면 `Picky`, 설명은 빈 글, 여는 쪽은 `me`). `savePersona`면 목록에도 넣는다. 제목은 아젠다이고 정리의 `suggestedTitle`로 바꾸지 않는다. `contextText`는 `setMeetingContext`와 같은 길로(링크는 자료가 된다), `materials`는 `addMeetingMaterial`과 같은 길로 넣는다. run을 `transcriber: "virtual"`로 만들어 보이는 run으로 삼고 `voiceNames`에 상대의 이름을 넣는다. 맥락이나 자료가 거절되면(빈 자료, 링크와 자료가 20개를 넘음) 만든 회의를 지우고 실패한다. 워커에 `meetingCaptureRequested`(`start`, `conversation`)를 보낸다. 상대가 여는 회의면 턴 0의 답을 바로 시작하고 `replyPending: true`다.
- `submitMeetingUtterance`, `reportMeetingSpoken`: `generation`이 맞고 회의가 `recording`, `paused`, 또는 끝내기를 받고 `finished`를 기다리는 중이면 전사에 쓴다(검색 색인 포함). 쓸 때 `startMs`를 그 run의 마지막 줄의 `startMs` 이상으로 올린다(3절 `TranscriptInOrder`). 그 밖에는 버린다. 발화는 `recording`일 때만 쓰던 답을 멈추고 그 턴의 답을 시작한다.
- 답 중계: `MeetingReplier.reply`를 `AbortController`와 함께 부른다. 요청은 전사에서 만든다(같은 쪽의 이어진 줄은 합친다). history는 primary 스키마의 상한 안으로 자른다: 한 줄은 끝의 40,000자, 줄은 마지막 5,000개. 문장은 `meetingReplyChunk`로 워커에 보내고, 끝나면 `done`, 실패하면 `error`를 보낸다. 멈춘 답의 문장은 보내지 않는다. 한 회의에 쓰는 답은 하나다.
- 멈추는 때: 새 발화, `cancelMeetingReply`, 일시정지, 끝내기, 워커 연결이 끊김, 회의 삭제. 단 `replyPending: true`인 `resume`이나 `start`를 보낸 뒤 워커가 `resumed`/`started`를 보고하기 전에 온 `cancelMeetingReply`는 버린다(3절 `NoStuckWaiting`).
- 다시 시작과 이어서 대화: 전사가 사용자의 말로 끝나 있으면 그 턴의 답을, 상대가 여는 회의에서 전사가 비어 있으면 턴 0의 여는 말을 시작하고 `conversation.replyPending: true`로 알린다. `continueVirtualMeeting`은 `ready`나 `failed`인 가상 회의만 받고(`latest`는 가장 최근의 가상 회의다. 다른 명령의 `latest`는 녹음하거나 가져온 회의 그대로), `generation`을 올리고, `offsetMs`에 지금까지의 길이를 준다.
- `pauseMeetingRecording`의 `reason: "silence"`는 `virtual.pausedBySilence`를 켠다. 다시 시작하거나 끝내면 꺼진다.
- `reportMeetingCapture finished`: 가상 회의는 받아쓰기를 청하지 않는다. 파일을 기록하고 run을 `done`으로 하고 정리로 간다(사용자의 줄이 하나도 없으면 정리 없이 `ready`). 정리 요청에 `virtual`을 싣고 결과의 `feedback`을 `meeting_notes`에 둔다. `interrupted`도 같은 길이다.
- 가상 회의에는 `retranscribeMeeting`을 `meetingWrongState`로 거절한다. `meetingRecoveryRequested`는 가상 회의도 포함한다.
- 스냅샷에 `personas`를 싣고, 페르소나가 바뀌면 스냅샷을 다시 보낸다. 목록은 50개까지다(넘는 새 상대는 `meetingInvalid`, 있는 상대를 고치는 것은 된다).
- 가상 회의는 연습 대화다. 브리핑이 읽는 "지난 회의"에 들지 않는다.
- 테스트 이름에 3절의 불변식 이름을 드러낸다. 모델의 반례 넷(3절 표의 시나리오)은 그 순서 그대로 테스트로 둔다. `turned`의 반례(다시 시작 직후의 낡은 취소)도 같다.

### 6.2 T2 primary와 CLI

- `features/virtual-meeting/`: Host의 `replyVirtualMeeting` 명령을 받아 문장을 이벤트로 흘려보내고 끝이나 실패를 알린다. 취소 명령을 받으면 모델 호출을 멈춘다. 이름과 모양은 `features/meeting-notes/`의 관례를 따른다.
- 스트리밍: `runtime/`에 `modelRuntime.streamSimple`을 쓰는 스트리머를 더하고 `runtime/types.ts`에 그 인터페이스를 둔다(`@earendil-works/*`는 `runtime/`와 `bootstrap.ts`만 import한다). 글 조각을 문장으로 끊는 일은 순수 함수로 두고 테스트한다(한국어와 영어의 문장 끝, 너무 짧은 조각은 다음과 합침, 끝에서 남은 것을 내보냄).
- 모델: core 설정 `virtualMeeting.model`, 없으면 Task의 빠른 등급(`features/meeting-notes/model.ts`를 본다). thinking은 어느 쪽이든 끈다(`off`, 묶음의 메인 에이전트와 같다, 셀프힐링 2사이클). `minimal`은 가장 적은 생각이 아니다: 제공자가 실제 단계(`low` 등)로 옮기거나 모델의 가장 낮은 단계로 올린다. 끌 수 없는 모델(`thinkingLevelMap.off === null`)만 `PiTextStreamer`가 `minimal`을 보내 그 모델의 가장 낮은 단계를 받는다. reasoning을 빼면 그런 모델은 제공자 기본값이 되기 때문이다. 묶음의 빠른 등급은 `high`라 첫 문장이 늦고, reasoning을 출력 상한(800)에 세는 모델은 글 없이 끝날 수 있다. 설정은 모델만 담으므로 따를 사용자 thinking이 없다. 설정 키와 데몬 명령을 더할 때 걸리는 가드와 픽스처 규칙을 확인한다(`scripts/check-architecture-rules.js`, `contracts/`).
- 프롬프트: 시스템 프롬프트는 회의 하나에서 바뀌지 않게 한다(페르소나, 아젠다, 맥락, 메모, 자료, 메모리). 대화는 메시지로 쌓는다. 말투 규칙: 사용자의 언어로, 한 번에 두세 문장, 목록과 마크다운 금지, 질문은 한 번에 하나, 소리 내어 읽을 글. 페르소나의 설명이 비면 Picky 자신으로 말한다. `opening`이면 아젠다를 받아 먼저 말을 연다. 메모리는 정리가 찾는 방식(`summary-service.ts`)을 따른다.
- Host 쪽: `PrimaryClientLink`에 답을 청하고 문장 이벤트를 받아 넘기는 메서드, `host/meeting-reply-link.ts`의 `createMeetingReplier(link)`. `signal`이 멈추면 primary에 취소를 보낸다. 60초 동안 아무것도 오지 않아 포기할 때도 취소를 보내고, primary가 요청을 거절하면(`commandId`가 맞는 `error` 프레임) 기다리지 않고 바로 실패한다.
- 정리: 요청의 `virtual`을 받아 프롬프트에 상대를 넣는다. 피드백은 상대에 피드백 지침이 있을 때만 청하고 받는다(`asksForFeedback`). 지침이 없으면 도구에도 프롬프트에도 피드백이 없고, 모델이 덧붙여도 버린다. 가상 회의가 아니면 달라지지 않는다. 받은 피드백 앞뒤의 `<feedback>` 태그는 지운다.
- CLI: `picky meeting-virtual-start "<아젠다>" [--persona <이름|id>] [--persona-prompt "<글>"] [--save-persona "<이름>"] [--context "<글>"] [--material <링크|글>]… [--mode ptt|handsfree]`, `picky meeting-virtual-continue <id|latest>`, `picky meeting-personas`, `picky meeting-persona-save "<이름>" --description "<글>" [--opens persona|me] [--feedback "<글>"] [--id <id>]`, `picky meeting-persona-remove <이름|id>`. 일시정지와 끝내기는 기존 녹음 명령이다. `meeting-list`와 `meeting-show`는 가상 회의의 상대와 피드백을 보여 준다. 메인 에이전트 규칙에 한 단락을 더한다: 사용자가 가상 회의를 하자고 하면 지금까지의 대화에서 필요한 맥락을 `--context`로 옮겨 적고 시작한다(별도 세션에는 메인 대화가 보이지 않는다).
- mock 런타임에서도 답이 흘러나오게 한다(테스트와 스모크).

### 6.3 S1 대화 엔진

`Picky/Meetings/Conversation/`. 앱의 다른 곳은 아래 파사드만 쓴다.

```swift
@MainActor protocol PickyMeetingConversing: AnyObject {
    var activeMeetingID: String? { get }
    var live: PickyConversationLive { get }              // @Observable: lines, floor, elapsed, isMicOpen, failure
    var onUtterance: ((PickyConversationUtterance) -> Void)? { get set }   // turn, text, startMs, endMs, typed
    var onSpoken: ((PickyConversationSpoken) -> Void)? { get set }         // turn, text, startMs, endMs, interrupted
    var onCancelReply: ((Int) -> Void)? { get set }                        // turn
    var onSilence: (() -> Void)? { get set }                               // hands-free: nobody spoke for 5 minutes
    func start(_ request: PickyConversationStart) async throws             // meetingID, folder, mode, personaName, turn, replyPending, offsetMs
    func pause() async
    func resume(turn: Int, replyPending: Bool) async throws
    func stop() async throws -> PickyMeetingCaptureResult                   // the archived tracks, as the recording engine returns them
    func receive(_ chunk: PickyConversationReplyChunk)                      // turn, index, kind, text
    func submitTyped(_ text: String)
    func pushToTalk(_ isDown: Bool)                                         // the voice shortcut, while a push-to-talk meeting runs
}
```

- 말 기계(`PickyTalkMachine`): 상태와 사건에서 다음 상태와 효과를 내는 순수한 reducer. `VirtualTalk.tla`의 앱 쪽 동작(`AStart`, `APauseReq`, `AResumeReq`, `AStopReq`, `AText`, `ADone`, `AErr`, `ASentenceEnds`, `USpeak`, `UCutIn`)과 한 대 한으로 맞춘다. 잘린 문장의 보고, 취소, 새 발화의 순서를 지킨다. 테스트 이름에 3절의 불변식 이름을 드러낸다.
- 오디오: 회의 하나에 `AVAudioEngine` 하나. 받아쓰기의 엔진과 따로 둔다. 핸즈프리에서는 음성 처리를 켠다(`setVoiceProcessingEnabled`). 기획 7.1의 셋을 지킨다: 음성 처리를 켜면 믹서에서 출력으로 가는 연결을 모노로 주고, 표본율은 마이크 쪽에서 읽고, 마이크는 0번 채널만 쓴다. 눌러서 말하기에서는 음성 처리를 켜지 않고 키를 누른 동안만 마이크를 받는다.
- 녹음: 두 트랙을 회의 폴더의 `recording/`에 쓴다. 회의 기록의 트랙 쓰기와 보관(`PickyMeetingTrackWriter`, `PickyMeetingCaptureArchive`, `PickyMeetingCaptureRecovery`)을 그대로 쓴다. 마이크 트랙에는 내 목소리, 시스템 트랙 자리에는 상대의 목소리가 실제로 재생된 만큼, 같은 시간축으로 들어간다(말이 없는 구간은 무음). 일시정지한 시간은 두 트랙에서 뺀다. `offsetMs`가 있으면(이어서 대화) 보관된 트랙 뒤에 이어 붙이고 시각도 거기서부터 센다.
- 받아쓰기: 눌러서 말하기는 사용자가 고른 받아쓰기 제공자(`BuddyTranscriptionProvider`)를 쓴다. 핸즈프리는 macOS 26의 `SpeechAnalyzer`를 쓰고(회의의 실시간 전사 `PickyMeetingLiveSpeech`를 본다), 확정 결과 뒤 무음 1.2초로 말의 끝을 정한다. macOS 27부터는 인식기 앞에 음성 감지기(`SpeechDetector`, 민감도 `medium`)를 두어 말이 아닌 소리를 인식기에 넘기지 않는다(10절). 글자나 숫자가 없는 결과(".", "?")는 말이 아니다: 발화를 시작하지도(끼어들기도 아니다) 보태지도 않는다. 눌러서 말하기도 같다. 발화의 시작 시각은 첫 확정 결과의 시작이다. 확정 전 결과의 구간은 앞 확정 결과가 끝난 곳에서 시작하므로 쓰지 않고, 확정된 말 없이 끝난 발화만 첫 결과가 온 때의 1.5초 전으로 잡는다. macOS 26 미만에서는 핸즈프리를 시작하지 않고 실패로 알린다.
- 끼어들기: 핸즈프리에서는 상대가 말하는 중에 내 말이 시작되면 재생을 멈춘다. 눌러서 말하기에서는 키를 누르면 멈춘다.
- TTS: 설정의 제공자와 음성으로 문장을 PCM으로 얻어 엔진의 플레이어 노드로 내보낸다. ElevenLabs, OpenAI, Azure는 이미 PCM 스트림을 받는다. Edge는 받은 오디오를 PCM으로 푼다. 시스템 음성은 파일로 합성한 뒤 읽는다. TTS가 꺼져 있어도 가상 회의에서는 시스템 음성으로 말한다. 다음 문장은 지금 문장이 나오는 동안 미리 받는다.
- 무음: 핸즈프리에서 5분 동안 누구도 말하지 않으면 `onSilence`를 부른다. 스스로 멈추지 않는다.
- `live.lines`: 지금까지의 대화(누가, 글, 확정 여부). 받아쓰는 중인 내 말은 확정 전 줄이다.
- 오디오, 받아쓰기, TTS 어댑터는 단위 테스트로 증명할 수 없다. 프로토콜 뒤에 두어 말 기계와 시간축 계산을 가짜로 테스트하고, 어댑터는 컴파일과 코드 검토로 남긴다는 사실을 보고에 적는다.

### 6.4 S2 프로토콜, 저장소, Hub

- Swift 전송 모델을 계약과 같은 이름으로 더한다(`PickyMeetingProtocol.swift`): `virtual` source, `PickyMeetingVirtual`, `PickyMeetingVirtualPersona`, `PickyMeetingPersona`, 새 명령과 이벤트, `feedback`. `contracts/meetings/`의 픽스처(T1이 만든다. 없으면 계약 코드에서 직접 만든 JSON)로 디코딩 테스트를 둔다. 모르는 필드는 무시하고 없는 필드는 기본값으로 읽는다.
- `PickyMeetingStore`: 페르소나 목록(스냅샷), 명령 함수(시작, 이어서 대화, 페르소나 저장·삭제·씨앗, 발화·들은 문장·취소), 워커 이벤트 `meetingReplyChunk`와 `conversation`이 붙은 캡처 요청을 넘길 콜백.
- 씨앗: 시안의 여섯 상대(이름과 설명, 한국어와 영어)를 문구로 두고, 저장소가 연결될 때 `seedMeetingPersonas`를 보낸다(Host가 처음 한 번만 받는다).
- Hub: 시안의 `01`, `10`~`12`, `40`~`44`, `50`~`52`를 구현한다.
  - 회의 페이지 머리의 "가상 회의" 버튼, 시작 시트(아젠다, 상대 칩과 그 아래 한 줄, "직접 만들기"와 "다음에도 쓰게 저장", 미리 알려 줄 것, 말하는 방식, 취소와 "대화 시작"). 칩 맨 앞은 지울 수 없는 "Picky"다. 상대와 말하는 방식은 마지막에 쓴 것으로 연다(앱 설정에 둔다. `@AppStorage`는 쓰지 않는다). macOS 26 미만에서는 핸즈프리를 고를 수 없고 이유를 한 줄로 말한다.
  - 상대 관리(목록 하나, 모든 행에 고치기와 삭제, "새 상대"), 상대 고치기(이름, 설명, 대화를 여는 쪽, 끝난 뒤 피드백), 삭제 확인.
  - 목록 행: 가상 회의는 말풍선 표시와 상대 이름(대화 중이면 빨간 말풍선).
  - 상세: 머리에 "이어서 대화"(가장 좁은 창에서는 ⋯ 메뉴의 첫 항목), 정리 탭의 피드백(정리와 할 일 사이), 전사 탭은 가상 회의면 어느 폭에서나 시각과 화자를 말 위 한 줄에 두는 배치, 정보 탭은 상대·말하는 방식·시간·받아쓰기·녹음. 가상 회의에는 다시 받아쓰기, 화자 수, 일정 연결, 참석자를 보이지 않는다.
- 페이지 부제 같은 기존 문구가 가상 회의와 어긋나면 고친 안을 문구 파일에 적는다.

### 6.5 S3 HUD

표시만 하는 뷰다(입력은 presentation 값과 클로저). 시안의 `20`~`23`, `30`~`34`를 구현한다.

- 도크 행(`PickyHUDDockMeetingPhase`에 가상 회의의 단계를 더한다): 듣는 중, 상대가 말하는 중(마지막 말), 생각하는 중, 눌러서 말하기 대기, 잠시 멈춤, 말이 없어 멈춤. 색은 마이크를 따른다(열려 있으면 `recording` 톤, 아니면 `neutral`, 스스로 멈춤은 `caution`). 아이콘은 마이크, 파형, 점 세 개, 빈 마이크, 일시정지. 포인터를 올리면 "대화 끝내기"와 "잠시 멈추기"(멈춘 행은 "대화 끝내기"와 "이어서 대화", 뒤의 것이 주 버튼). 이 행은 "녹음 중인 행에는 버튼이 없다"는 규칙의 예외다. 가로 도크의 칸과 이름 줄도 같다. 정리하는 중과 정리됨은 기존 단계를 쓴다.
- 회의 카드: 대화 단계(머리의 아이콘·제목·"상대 · 말하는 방식"·시간, 자료 읽는 중과 스스로 멈춤 배너, 대화 줄, 상태 줄, 잠시 멈추기와 대화 끝내기, 글 입력 칸. 멈춘 동안에는 글 입력 칸을 숨기고 버튼은 대화 끝내기와 이어서 대화). 대화 줄에서 상대의 이름은 페르소나 이름이다. 답이 실패하면 상태 줄이 그 사실과 "다시 말해 보세요"를 말한다.
- 끝난 카드: 가상 회의면 정리와 할 일 사이에 "피드백", 그리고 "이어서 대화" 줄.
- VoiceOver 이름과 동작을 기존 회의 행처럼 둔다.
- `PickyMeetingHUDRenderGalleryTests`에 가상 회의 장면을 더한다(시안의 장면과 같은 상태). 통합 뒤 이 갤러리를 시안과 대조한다.

### 6.6 S4 통합

- `PickyMeetingCoordinator`: `conversation`이 붙은 캡처 요청을 대화 엔진으로 보낸다(시작, 일시정지, 다시 시작, 끝). `meetingReplyChunk`를 엔진에 넘기고, 엔진의 발화·들은 문장·취소·무음을 저장소 명령으로 보낸다. 캡처 보고(`started`, `paused`, `resumed`, `finished`, `failed`)는 녹음과 같다. 앱이 죽었다 뜨면 기존 복구가 가상 회의의 트랙도 살린다.
- `PickyMeetingPresentationBuilder`와 `PickyMeetingHUDController`: 가상 회의의 도크 단계와 카드, 버튼 명령(잠시 멈추기, 이어서 대화, 대화 끝내기, 글 입력, 끝난 회의 이어서 대화). 다음 회의 시각이 와도 가상 회의 행은 넘어갈지 묻지 않는다.
- 음성 단축키: 눌러서 말하기 가상 회의가 `recording`인 동안 단축키의 누름과 뗌은 엔진으로 가고 메인 Picky의 받아쓰기는 시작하지 않는다. 일시정지하면 원래대로 돌아간다. 핸즈프리 가상 회의 중의 단축키는 평소대로 메인 Picky로 간다(엔진은 그동안 듣기를 멈춘다).
- `agentd/src/host/main.ts`: 회의 서비스에 `createMeetingReplier(link)`를 넘긴다.
- 문구 파일을 `Localizable.xcstrings`에 합치고 `./scripts/check-localizations.sh`를 돌린다.

S4에서 정한 것 (2026-11-22):

- Host의 답 문장(`meetingReplyChunk`)은 캡처 요청과 같은 줄을 탄다. 상대가 여는 회의는 `start`와 함께 턴 0의 답이 시작되므로, 엔진이 준비(받아쓰기 권한, 언어 모델)를 마치기 전에 첫 문장이 올 수 있다. 줄을 따로 두면 그 문장과 `done`이 꺼진 엔진에 떨어져 엔진이 끝없이 기다린다(`NoStuckWaiting`).
- 엔진이 내는 발화, 들은 문장, 취소는 한 줄로 차례대로 보낸다. `paused`와 `finished` 보고는 그 줄이 빈 뒤에 보낸다(`TranscriptInOrder`, `HeardIsWritten`).
- 음성 단축키의 갈림은 `PickyVoiceShortcutRoutePolicy` 하나다. 누름이 길을 정하고 뗌은 그 길을 따른다(누른 사이 회의가 멈추거나 끝나도). 눌러서 말하기 회의로 간 누름은 메인 Picky의 음성 상태를 건드리지 않는다. 핸즈프리 회의 중의 누름은 메인 Picky로 가고, 그동안 엔진은 듣기를 멈춘다(듣던 말은 버리고, 그 말 때문에 기다리던 답은 재생한다). 녹음 트랙은 계속 받는다.
- 가상 회의가 시작될 때와 눌러서 말하기 회의로 가는 키 누름에서 메인 Picky는 말하던 답을 멈춘다(`PickyVoiceShortcutRoutePolicy`의 `stopMainSpeech`). 소리만 멈추고 메인의 턴, 음성 입력, 다른 음성 상태는 그대로다(턴을 취소하는 `interruptSpokenResponseForVoiceInput`은 쓰지 않는다). 메인의 답이 그 뒤에 새 문장을 더 말하면 그것은 막지 않는다.
- 엔진이 시작 전에 준비하는 동안(받아쓰기 권한, 핸즈프리를 처음 쓸 때 언어 모델 내려받기) `PickyConversationLive.isPreparing`이 `true`이고 `floor`는 `.off`다. 그동안 그 회의의 끝내기가 오거나 연결이 끊기면 준비를 그만둬다. 끝내기는 빈 `finished`를 보내 회의가 가진 것으로 끝난다. 잠시 멈추기는 준비가 끝날 때까지 기다린다.
- 일시정지 중에 소리 장치가 바뀌면 엔진은 그 사실을 기억했다가 다시 시작할 때 새 장치에 맞춰 다시 짠 뒤 시작한다.
- 끝내기 뒤 `finished`를 기다리는 동안의 `transcribing`은 도크, 카드, Hub 목록과 배너 모두 "정리하는 중"으로 보인다. 카드의 단계에는 받아쓰기 단계가 없다.
- 이어서 대화로 다시 연 회의의 카드는 대화가 시작된 위치(`offsetMs`)까지의 전사를 읽어 대화 줄 앞에 둔다.
- 답이 실패하거나(`replyFailed`) 목소리를 낼 수 없으면(`voiceFailed`) 카드의 상태 줄이 "다시 말해 보세요"를 말한다. 받아쓰기가 멈추면(`listeningFailed`) 카드 밖의 알림으로 한 번 알린다.
- "직접 만들기"를 저장하지 않고 쓰면 이름 "상대"(영어 "Counterpart")를 보낸다. 이름이 없으면 Host가 `Picky`라고 부르기 때문이다.
- Settings > Models의 "가상 회의" 모델 줄은 모델 묶음(bundle)에 들지 않는다. 비우면 작업 모델의 빠름 단계를 따른다.

## 7. 공통 규칙

- 시작 전에 이 문서, 기획서, 시안의 README, `AGENTS.md`를 읽는다. 실행 중인 Picky 앱을 띄우거나 끝내거나 다시 시작하지 않는다. push하지 않는다.
- 커밋은 자기 브랜치에, `.agents/skills/picky-commit/SKILL.md` 형식(영어, Origin 문단)으로 한다. worktree에는 `node_modules`와 `agentd/node_modules`가 main의 것으로 연결돼 있다. 커밋에 넣지 않는다.
- TS 검증: 자기 테스트를 `pnpm --dir agentd exec vitest run <파일>`로, 그리고 `pnpm --dir agentd exec tsc --noEmit`. 전체 suite는 병합 뒤에 돌린다.
- Swift 검증: 자기 worktree 전용 DerivedData(`mktemp -d /private/tmp/PickyVM<단위>DD.XXXXXX`, 단위가 끝날 때까지 같은 것을 쓴다)로 `xcodebuild build`와 자기 테스트(`-only-testing`). Xcode 27.1(`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`). 두 빌드가 동시에 돌지 않게 `/Users/orbitlab/Documents/picky/tools/meeting-spike/xcode-lock.sh <명령>`으로 감싼다. 끝나면 DerivedData 경로를 보고에 적는다(지우지 않는다. 통합 때 다시 쓰고 마지막에 정리한다).
- 행동 테스트만 쓴다(`AGENTS.md`의 "Behavior-focused validation"). 가드에 걸리는 것(`@AppStorage`, 시스템 스위치, `repeatForever`, 테마 색의 `static let`, 점선의 hit testing)을 피한다.
- 보고: 한 일, 커밋 해시, 돌린 검증과 결과, 돌리지 못한 검증과 이유, 계약이나 다른 단위에 바라는 것, 남은 위험.

## 8. 시안 대조

2026-11-22, S4. production 렌더 갤러리 두 개(`PickyMeetingHubRenderGalleryTests.writesVirtualMeetingHubGalleryWhenOutputDirectoryIsRequested`, `PickyMeetingHUDRenderGalleryTests.writesMeetingHUDGalleryWhenOutputDirectoryIsRequested`의 `virtual-*` 장면)를 시안 PNG(`build/render-gallery/virtual-meeting/`, main 체크아웃)와 장면마다 dark를 기준으로, 일부는 light까지 열어 대조했다. 렌더 결과는 `/private/tmp/vm-crosscheck/hub`와 `/private/tmp/vm-crosscheck/hud`에 있다. 갤러리는 presentation 값을 직접 만들어 그리므로, 저장소와 엔진에서 그 값을 만드는 길(`PickyMeetingPresentationBuilder`)은 `PickyMeetingPresentationBuilderVirtualTests`가 따로 본다.

| 장면 | 결과 | 다른 점 | 조치 |
| --- | --- | --- | --- |
| 01 페이지 머리 | 다름(의도, 일부 남음) | 시안의 부제는 넓은 창도 좁은 창도 "기록한 회의와 가져온 녹음이에요."다. production은 넓은 창이 "회의 기록, 가져온 녹음, 가상 회의를 모았어요.", 좁은 창이 "회의 기록과 가상 회의예요."로, 좁은 창에서 "가져온 녹음"이 빠졌다 | 가상 회의를 더한 것은 S2의 의도. 좁은 창에서 가져온 녹음이 빠진 것은 고치지 않았다(셀프힐링 1사이클, 2026-11-22): 좁은 창의 폭에 세 가지를 다 넣을지는 문구 결정으로 남긴다 |
| 10 시작 시트 기본 | 다름 → 고침 | ① 칩 맨 앞에 "Picky" ② "미리 알려 줄 것"의 안내 글이 입력한 글처럼 흰색 ③ "상대" 제목과 칩 사이가 8pt 넓음 ④ 아젠다 칸의 포커스 테두리 없음 | ① 의도(기획 6절, 시안보다 나중 결정) ② 안내 글에 3차 글자색을 따로 줌 ③ "상대 관리" 링크의 28pt 누름 영역이 제목 줄을 키움: 링크를 제목 위에 겹쳐 두고 누름 영역은 그대로 ④ 오프스크린 렌더에는 포커스가 없다 |
| 11 시작 시트 채움 | 다름 → 고침 | ①, ③과 같음 | 10과 같음 |
| 12 직접 만들기 | 다름 → 고침 | ① 설명 칸이 두 줄 높이이고 글의 윗부분이 잘림(시안은 세 줄) ② 설명 칸의 안내와 "다음에도 쓰게 저장" 줄 사이가 시안보다 좁음(`customPersona`의 간격이 field가 아니라 related) | ① 설명 칸을 세 줄부터로(`3...6`). 다시 렌더해 잘림이 없어진 것을 봤다 ② 간격을 field로 고치고 다시 렌더해 시안과 같은 것을 봤다(셀프힐링 1사이클) |
| 40 페이지와 정리 탭 | 같음 | 부제(01), 정리 탭 아래 "맥락 · 메모 · 자료" 줄(시안이 그리지 않은 production 부분), 시각 | 둔다 |
| 41 좁은 창 | 같음 | "이어서 대화"가 ⋯ 메뉴로 들어감은 시안대로 | 없음 |
| 42 전사 탭 | 다름(렌더 한계) | 재생 막대가 없음. "할 일 ·" 줄이 08:12 줄 아래에 있음 | 재생 막대는 오디오를 비동기로 연 뒤에 나타나 오프스크린 렌더에 잡히지 않는다(녹음한 회의와 같은 코드). 할 일 줄은 production 기능 |
| 43 정보 탭 | 다름(의도) | 표면 패널 안, "녹음 파일 지우기", 시간 줄의 길이, "회의 지우기" 버튼, 9.9MB(10진 표기) | S2 보고의 의도한 차이. 크기 표기는 production의 공용 함수 |
| 44 목록 상태 | 같음 | 대화 중 빨간 말풍선, 잠시 멈춤, 정리하는 중, 안읽음 점 모두 같음 | 없음 |
| 50 상대 관리 | 같음 | 긴 설명이 한 줄에서 잘림(픽스처가 시안보다 김) | 없음 |
| 51 상대 고치기 | 다름 → 고침 | 설명 칸이 두 줄 높이(시안은 세 줄) | `3...8`로 |
| 52 삭제 확인 | 다름(의도) | 제목 "'%@' 상대를 삭제할까요?", production 확인 대화상자의 여백 | S2 보고의 의도한 차이(이름에 따라 조사가 바뀌지 않게) |
| 20~22 도크 행 S·M·L | 같음 | 듣는 중의 빨간 점이 어두움 | S3의 깜박임이 렌더 순간에 잡힘 |
| 23 가로 도크 | 같음 | 칸이 더 큼, 빈 칸 자리 없음 | 갤러리가 L 크기로 칸 하나만 그림. 실제 레일(`virtual-rail-horizontal-large`)은 기존 회의 칸 그대로 |
| 30 듣는 중 카드 | 같음 | 없음 | 없음 |
| 31 말하는 중 카드 | 같음 | 없음 | 없음 |
| 32 시작 카드(자료 읽는 중) | 같음 | light도 같음 | 없음 |
| 33 스스로 멈춤 | 같음 | 없음 | 없음 |
| 34 끝난 카드 | 다름 → 고침(갤러리), 렌더 한계 남음 | ① 할 일과 "이어서 대화" 줄 사이에 약 170pt 빈 곳 ② 고친 뒤에도 PNG의 캔버스가 카드보다 길어 카드 아래에 빈 곳이 남고, 정리의 스크롤 안 글자가 조금 흐리다 | ① 정리의 스크롤 영역(최대 480pt)을 갤러리가 최대 높이로 쟀다. 카드 패널은 세로 `fixedSize`로 내용 높이만 쓴다: 갤러리 장면도 그렇게 고쳐 다시 렌더했다 ② 갤러리가 캔버스 크기를 스크롤 영역의 최대 높이로 잡고, 오프스크린 렌더가 스크롤 영역의 가장자리 효과를 그린다. 카드 자체는 같다. production 화면의 문제가 아니라 렌더의 한계로 둔다(Hub 상세의 스크롤 안 글자도 같다) |

시안에 없는 장면(Hub 13·14·51-new, HUD `virtual-card-long-name`, `virtual-card-reply-failed`)은 문구와 색만 봤다.

셀프힐링 1사이클(2026-11-22)에서 더한 장면은 `/private/tmp/vm-crosscheck2/`에 렌더해 직접 읽었다: Hub 15(한도를 넘은 칸 아래의 이유), 45(한마디도 하지 않고 끝낸 대화의 정리 탭), 52-busy(삭제 중), 53(상대 관리 안의 삭제 실패), 54(상대 고치기의 피드백 한도), 13(macOS 26 미만에서 핸즈프리 칸이 꺼진 모양), HUD `virtual-card-voice-failed`, `virtual-card-finished-no-notes`(빈 정리 문구와 처리 중인 "이어서 대화"). 같은 때 고친 것: `hub.meetings.empty.message`가 가상 회의도 말하고, "+ 직접 만들기" 칩의 VoiceOver 이름은 "직접 만들기"다. 시안의 글자 130% 두 장(11, 30)은 production 갤러리가 그리지 않아 대조하지 못했다.

셀프힐링 2사이클(2026-11-22)에서 더한 장면은 `/private/tmp/vm-crosscheck3/`(`hub/virtual/`, `hud/`)에 렌더해 직접 읽었다. 모두 시안에 없는 상태라 문구, 색, 꺼진 모양만 봤다.

| 장면 | 보이는 것 |
| --- | --- |
| Hub 16 `16-sheet-custom-full` | 상대가 50개일 때 "직접 만들기"의 "다음에도 쓰게 저장"과 이름 칸이 꺼지고, 그 아래 "상대는 50개까지 둘 수 있어요. 하나를 지운 뒤 만들어 주세요."가 빨간 한 줄로 나온다. "대화 시작"은 켜져 있다(저장하지 않고 이번 대화에만 쓴다) |
| Hub 17 `17-sheet-starting` | "대화 시작"이 진행 중이면 "상대 관리" 링크가 흐려지고 눌리지 않는다 |
| Hub 55 `55-persona-manager-full` | 상대 관리의 목록이 50개면 "새 상대"가 꺼지고 같은 이유 줄이 버튼 위에 나온다 |
| Hub 56 `56-persona-manager-save-failed` | 상대 고치기를 Esc로 나온 뒤 저장이 실패하면 상대 관리에 "상대를 저장하지 못했어요. 다시 시도해 주세요."가 나온다 |
| HUD `virtual-dock-rows-*`의 `preparing` | 엔진이 준비 중이면 회색 행에 시계, L에서 "12:41 · 준비하는 중이에요". 포인터를 올리면 "대화 끝내기"와 "잠시 멈추기" |
| HUD `virtual-dock-rows-*`의 `failed` | 실패한 가상 회의의 행이 "대화를 마치지 못했어요"라고 한다(녹음 회의의 "정리하지 못했어요" 대신) |
| HUD `virtual-card-preparing` | 카드 머리의 시계, 상태 줄 "준비하는 중이에요", 대화 줄과 글 입력 칸 없음 |
| HUD `virtual-card-finished-no-notes` | 정리가 없는 끝난 카드의 줄이 "이어서 대화하면 끝난 뒤 정리해요."("다시" 없음) |

준비 중의 판정은 `PickyMeetingPresentationBuilder.isPreparing` 한 곳이다. 엔진이 아직 준비 중을 따로 알리지 않아서, Host는 `recording`인데 이 앱의 엔진 `floor`가 `.off`인 동안을 준비 중으로 본다. 엔진이 `PickyConversationLive`에 준비 중을 더하면 이 함수만 바꾼다. 준비 중인 엔진은 앞 대화의 줄과 실패를 아직 지우지 않았으므로 카드는 그것을 보이지 않고, 글 입력 칸도 숨긴다(엔진이 그동안 들어온 글을 버린다).

## 9. 검증과 남은 것 (2026-11-22)

만드는 방식: 계약과 TLA+ 모델을 먼저 쓰고, 다섯 단위를 worktree별로 나란히 구현해 병합하고, 통합한 뒤 리뷰와 수정을 두 번 돌렸다(검증자 하나, 코드 리뷰어 셋, 반론자 하나가 읽고, 다른 작업자가 고침).

돌린 검증 (마지막 커밋 기준):

- agentd 전체 테스트(`pnpm --dir agentd run test:ci`), `tsc --noEmit`, lint, `scripts/check-architecture-rules.js`, `scripts/check-localizations.sh`, `scripts/lint-ui-design-tokens.py`.
- Swift 전체 테스트(pre-push와 같은 조건, UI 효과 테스트 제외).
- `tools/virtual-meeting/tla/run.sh`: `full`이 여섯 불변식을 통과하고, 앞선 네 모드는 README에 적은 대로 깨진다.
- 실제 Host에 mock primary와 가짜 워커를 붙여 회의 한 편을 끝까지 돌리는 테스트(`agentd/src/host/virtual-meeting-e2e.test.ts`)와, 같은 Host에 실제 `picky` CLI를 붙이는 테스트.
- 리뷰에서 고친 곳을 일부러 되돌려 해당 테스트가 실패하는지 확인(1사이클 6곳, 2사이클 8곳).
- production 렌더와 시안의 장면별 대조(8절).

증명되지 않은 것 (앱을 새 빌드로 띄워 사람이 확인해야 한다):

- 실제 마이크와 `AVAudioEngine`: 음성 처리를 켠 연결, 두 트랙 녹음과 이어 붙이기, 장치가 바뀔 때의 재시작.
- 받아쓰기: 눌러서 말하기의 제공자, 핸즈프리의 `SpeechAnalyzer`와 말의 끝 판정(1.2초), 받아쓰기 자산을 처음 받는 동안의 "준비하는 중".
- TTS 다섯 제공자의 소리가 회의 엔진으로 나오는지, 다음 문장 미리 받기.
- 실제 모델의 스트리밍, 첫 소리까지의 시간, 답의 품질.
- 음성 단축키의 실제 키 입력, 5분 무음 일시정지, 메인 Picky의 음성을 멈추는 것.
- hover, 키보드, VoiceOver, 시트의 스크롤.

알려진 한계:

- 말의 시작과 끝은 인식기의 결과로 정한다(음성 감지기는 소리를 거르기만 한다). 반응이 조금 늦을 수 있다.
- 음성 감지기는 macOS 27에서만 쓴다. macOS 26에서는 재 보지 못해 인식기만 돌리고, 구두점만 있는 결과를 버리는 규칙에 기댄다.
- 음성 감지기는 말이 든 소리를 버릴 수 있다(Apple의 경고). `medium`으로 다시 돌린 녹음 하나에서는 "네 아니" 두 마디가 빠졌다.
- 준비하는 동안의 "잠시 멈추기"는 준비가 끝날 때까지 밀린다("대화 끝내기"는 바로 된다).
- 이어서 대화마다 녹음의 앞부분이 약 0.13초 밀리고(AAC 인코더의 여백), 긴 회의는 다시 여는 데 시간이 걸린다(앞부분을 다시 인코딩한다).
- 핸즈프리의 모델 호출에 상한이 없다. 말이 1.2초 쉬면 발화가 끊기고, 소음이 말로 들리면 호출이 이어진다.
- 연결이 끊긴 것을 앱이 알기 직전에 전송이 실패한 보고는 버려진다.
- 핸즈프리 중 단축키로 메인 Picky에게 한 말이 회의 녹음의 마이크 트랙에 들어간다.

사용자가 정할 것:

- 상대를 고르지 않았을 때의 "Picky" 칩과 그 이름(메인 에이전트의 이름을 바꾼 사용자에게도 "Picky"로 보인다).
- 가상 회의가 시작되거나 회의로 가는 키를 누르면 메인 Picky의 음성 답을 멈추는 것.
- 브리핑의 "지난 회의"에서 가상 회의를 뺀 것.
- 다시 쓴 정리(이어서 대화 뒤)를 안 읽음으로 칠지.
- 승인된 시안의 문구 둘이 `design/UX_WRITING.md`와 어긋난다: "대화는 녹음하고"(녹음을 동사로), "음성 단축키를 누르고"(지금 단축키를 보여 주지 않음).
- 좁은 창의 회의 페이지 부제에서 "가져온 녹음"이 빠졌다.

## 10. 첫 실사용에서 고친 것 (2026-11-22)

사용자가 핸즈프리로 3분 대화한 회의(`m_5479cb75d5`)의 전사와 두 트랙 녹음을 보고 고쳤다.

- "."만 있는 사용자 줄이 두 번 들어갔다. 그 시각의 마이크 트랙은 조용했다(상대가 말하는 동안 -41dB 아래, 사용자의 말은 -20dB 안팎). 두 "."의 구간은 모두 상대의 문장이 끝난 시각에서 끝난다: 음성 처리가 지우고 남은 상대 목소리를 인식기가 받아 적으려다 구두점만 냈고, 그것이 끼어들기로 처리돼 상대의 남은 답이 끊기고 "말을 잠깐 멈추셨네요"라는 답이 나왔다. 두 가지로 막았다.
  - 인식기 앞에 음성 감지기를 Apple이 권하는 `medium`으로 둔다(처음에는 `high`였고, 사용자가 권장값으로 내렸다). 그 회의의 마이크 트랙을 다시 돌리면(`tools/virtual-meeting-spike/listen-probe.swift`) "."이 감지기 없이 2번, `low` 3번, `medium` 1번, `high` 0번 나온다. `medium`에서 남는 하나는 아래 규칙이 버린다. 표와 한계는 그 README에 있다.
  - 구두점만 있는 결과를 말로 치지 않는다. 감지기가 없는 macOS 26과, 감지기를 빠져나온 경우를 막는다.
- 사용자 줄의 시각이 상대의 마지막 문장과 같았다(0:50에 시작한 말이 0:42로 적힘). 확정 전 결과의 구간이 앞 발화의 끝에서 시작하는데 그 시작을 발화의 시작으로 썼고, Host가 순서를 지키려고 올린 값이 그대로 남은 것이다. 확정 결과의 시작을 쓴다(다시 돌린 결과에서 0:50.46).
- 피드백 끝에 `</feedback>`가 붙었다. 태그를 지운다.
- 피드백이 쓸모없다는 사용자의 판단에 따라, 피드백 지침이 있는 상대에게만 피드백을 쓴다. 처음 넣는 여섯 상대 중 지침이 있는 것은 악마의 대변인과 면접관 둘이다. CLI의 일회용 상대는 `--persona-feedback`으로 지침을 준다. 지침 없는 상대의 지난 회의에 남은 피드백은 정리를 다시 쓰면 사라진다.

남은 것: 말이 끝나고 상대의 첫 소리까지 4~6초 걸렸다(이 회의의 다섯 번). 무음 1.2초, 모델의 첫 문장, TTS가 어떻게 나뉘는지는 재지 않았다.
