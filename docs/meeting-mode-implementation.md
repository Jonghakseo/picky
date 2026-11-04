# 회의 기록 모드 1단계 구현 계획

- 작성일: 2026-11-04 (KST)
- 상태: 1단계 구현 완료, 앱 실행 확인 전. 리뷰에서 더한 것: `meetingTranscriptionCancelled`(지우거나 다시 전사하면 앱이 진행 중 전사를 멈춤), Host 재시작 때 `handing` 할 일 되돌리기, 맡길 때 Pickle마다 바로 연결, 가져오기의 해시·복사를 직렬 처리 밖으로, 원격 연결의 워커 등록 거절.
- 2차 남은 일 중 Host와 CLI 몫(2026-11-05): 텍스트 대본 가져오기(`txt`/`md`/`srt`/`vtt`, `transcript/original.<ext>`, `transcriber: "file"`, `textOnly`, 다시 전사하면 `meetingWrongState`), 메모(`addMeetingMemo`/`removeMeetingMemo`, `picky.db` 마이그레이션 10 `meeting_memos`, 정리 요청의 `memos`), "남은 부분만 Apple로"(`finishMeetingTranscriptWithApple`, 같은 run을 `remainder: "apple"`로 다시 요청), 폰에서 시작된 턴이 CLI로 녹음을 시작하는 경로의 거절(`cliIdentity.remote`, 아래 6절)을 구현했다. `picky meeting-memo`, `meeting-memo-remove`, `meeting-finish-apple`, 텍스트를 받는 `meeting-import`와 메인 에이전트 규칙, `contracts/meetings/` 픽스처가 따라간다.
- 남은 일: 회의 카드의 메모·질문 입력, 전사 재생 막대, 가져오기 확인 창, 일정 연결 화면은 앱 쪽에서 아직 없다. Host 쪽 한계: 메모의 `atMs`는 녹음 시작부터 지난 시간(일시 정지 시간 포함)이고, 앱이 `remainder: "apple"` 요청을 받은 뒤 다시 시작하면 그 run은 Groq 전사로 다시 요청된다(남은 부분만 Apple로 하겠다는 선택은 저장하지 않는다). Pickle의 턴 출처는 Host가 릴레이한 입력(`followUp`, `steer`, `controlPickle`)으로만 알기 때문에 예약 메시지처럼 클라이언트 없이 시작된 턴은 마지막 입력의 출처를 따른다(Pickle이 끝나면 지워진다).
- 기획: [meeting-mode-plan.md](./meeting-mode-plan.md) (결정, 유저플로우 4절, 저장 5절, TLA+ 규칙 4.7, 1단계 범위 6절)
- 계약 코드: `agentd/src/domain/meeting.ts`(데이터), `agentd/src/host/meeting-protocol.ts`(Host 명령과 이벤트). 이 둘은 작업 단위가 함께 쓰는 정본이고, 바꿔야 하면 메인 에이전트에게 요청한다.

## 1. 1단계 범위

넣는 것: 녹음(ScreenCaptureKit 두 트랙, 일시 정지, 강제 종료 복구), 녹음 파일 가져오기, 전사(실시간 Apple, 최종 Apple 또는 Groq 통째), 정리 턴(primary), 할 일과 맡기기(항목마다 또는 묶어서), 정리 우편, Hub "회의" 페이지(목록, 정리, 전사, 검색, 삭제, 용량), 독의 회의 행과 회의 카드, 맡기기 창, 독 "새로 만들기"의 "회의 기록 시작", 설정의 최종 전사기, 수동 일정 묶기와 예정 회의, 이 모든 동작의 `picky meeting-*` CLI와 메인 에이전트 규칙, 4.7의 TLA+ 규칙.

넣지 않는 것(2단계 이후): 브리핑 우편과 아침 크론, Google 일정 동기화와 `google:` 링크 새로고침, 자동 기록(`시작하면 바로 기록하기`), 일정에 없는 통화 감지, 화면 컨텍스트에서 일정 읽기 자동화(에이전트가 CLI로 하는 것은 된다), PWA 화면.

기획과 달라진 것:
- Groq 전사도 앱이 한다. Groq 키가 앱의 Keychain에 있고 받아쓰기와 같은 한도 계산을 앱이 이미 가진다. 그래서 전사는 Apple이든 Groq든 앱이 연결돼 있어야 하고, 없으면 `waitingApp`이다.
- `draft` 종류의 할 일도 Pickle에 맡긴다. Pickle은 Gmail 초안만 만들고 보내지 않는다. 상태를 Pickle 수명으로 추적할 수 있기 때문이다.

## 2. 구조

```mermaid
flowchart LR
  subgraph App[Picky.app]
    R[녹음기 S1] --- T[전사기 S1]
    W[워커 연결 S4] --> R & T
    ST[PickyMeetingStore S2] --> HUB[Hub 회의 페이지 S2]
    ST --> HUD[독 행, 회의 카드, 맡기기 창 S3]
  end
  subgraph Host
    MS[회의 서비스 T1] --> DB[(picky.db)]
    MS --> F[(Host/meetings/id/)]
    MS --> IN[우편함]
    MS --> PC[Pickle 생성]
  end
  CLI[picky meeting-* T2] --> MS
  W <-->|meetingWorker| MS
  ST <-->|meetings| MS
  MS -->|summarizeMeetingTranscript| P[primary 정리 T3]
```

- Host가 회의의 유일한 writer다. 화면, CLI, 앱 워커가 모두 `meeting-protocol.ts`의 명령으로 바꾼다.
- 앱은 `meetings`(스냅샷 구독)와 `meetingWorker`(녹음과 전사 일)를 등록한다. 워커는 하나다.
- 상태 전이(`MeetingStatus`):

```mermaid
stateDiagram-v2
  [*] --> planned: planMeeting
  [*] --> recording: startMeetingRecording
  planned --> recording: startMeetingRecording(meetingId)
  recording --> paused --> recording
  recording --> transcribing: 끝냄, 복구, 다음 회의로 넘김
  paused --> transcribing
  [*] --> transcribing: importMeeting
  transcribing --> waitingApp: 워커 없음
  waitingApp --> transcribing: 워커 등록
  transcribing --> summarizing: submitMeetingTranscript
  transcribing --> transcribing: failMeetingTranscript(retryAt) = wait.groqBudget
  summarizing --> ready
  summarizing --> failed: primary 실패
  failed --> summarizing: summarizeMeeting
  ready --> transcribing: retranscribeMeeting
  ready --> summarizing: summarizeMeeting
```

- 4.7 규칙(모두 Host에서): 녹음은 하나(다른 회의를 시작하려면 `switchRecording`), 회의마다 `generation`(지울 때와 다시 전사할 때 올리고 늦은 보고는 버림), 워커 없으면 `waitingApp`, 원격 출처의 녹음 시작 거절, 할 일은 받는 순간 `handing`, 생성 실패와 Pickle 삭제는 `open`과 `reason`, 다시 정리는 `open` 할 일만 바꿈, 녹음 중 삭제 거절.

## 3. 작업 단위와 파일 소유

각 단위는 자기 git worktree와 브랜치(`meeting/<unit>`)에서 일한다. 소유하지 않은 파일은 고치지 않는다. 고쳐야 하면 보고에 적는다.

| 단위 | 내용 | 소유 파일 |
| --- | --- | --- |
| T1 Host 회의 서비스 | `picky.db` 마이그레이션(meetings, meeting_events, meeting_audio, transcript_runs, transcript_segments + FTS5 trigram, meeting_notes, meeting_actions, meeting_settings), 저장소, 서비스(상태 전이, 4.7 규칙, generation, 폴더 `Host/meetings/<id>/`, 가져오기 복사와 SHA-256 중복, 검색, 삭제), 세션 릴레이 연결(`meetings`와 `meetingWorker` capability, 명령 응답, 스냅샷, 워커 이벤트, 복구 요청), 정리 우편(우편함 서비스로, key `meeting:<id>`), 맡기기(`PickleCreator`로 Pickle 생성, 프롬프트에 회의 요약과 근거 발언), Pickle 완료와 삭제 반영, `picky.db`가 없을 때 `meetingsUnavailable`, 원격 출처 판별 | `agentd/src/host/meeting-*.ts`(summary-link 제외), `agentd/src/host/session-relay-meetings.ts`, 그리고 연결을 위한 `picky-db.ts`, `session-relay.ts`, `session-relay-unavailable.ts`, `main.ts`, 완료와 삭제 훅에 필요한 Host 파일. 테스트는 `agentd/src/host/meeting-*.test.ts` |
| T2 CLI와 에이전트 규칙 | `picky meeting-*` 전부(기획 4.6 표, `latest`, `--json`, `--from-main`, `--yes`), 시각 인자(`--at`, `--end`, `--since 3h`)는 알람 시각 파서 재사용, 메인 에이전트 규칙 한 단락 | `agentd/src/cli/meeting-cli.ts`(+테스트), `agentd/src/cli.ts`, `agentd/src/domain/picky-runtime-contract.ts` |
| T3 정리 턴 | primary의 `features/meeting-notes/` 슬라이스: `summarizeMeetingTranscript` 명령과 `meetingSummaryResult` 이벤트, `PiTextCompleter`와 엄격한 도구로 `MeetingSummaryResultSchema`를 받음, 사용자 언어로 쓰기, `keptActions` 반복 금지, 긴 전사 자르기. Host 쪽 `createMeetingSummarizer`(PrimaryClientLink로 요청하고 결과를 기다림, 시간 제한) | `agentd/src/features/meeting-notes/**`, `agentd/src/host/meeting-summary-link.ts`, `agentd/src/host/primary-client-link.ts`, 슬라이스 등록에 필요한 `agentd/src/protocol.ts`, `server.ts`, `bootstrap.ts` 부분 |
| S1 녹음과 전사 엔진 | ScreenCaptureKit 두 트랙(15+는 `captureMicrophone`, 14는 AVAudioEngine 마이크), `excludesCurrentProcessAudio`, 녹음 중 ADTS(`folder/recording/system.aac`, `mic.aac`), 끝나면 m4a(`folder/audio/`), 복구, 실시간 Apple(macOS 26+ SpeechAnalyzer `.volatileResults`+`.fastResults`, 그 아래는 실시간 없음), 상태(듣는 중, 받아쓰기 멈춤 20초, 무음), 최종 전사(Apple 파일 전체, Groq 통째 AAC 업로드 4,800초 이하 조각, 무음 앞뒤 자르기, prompt 어휘, verbose_json, no_speech_prob), 화자(트랙 크기 비교), Groq 예산(시간당 회의 4,800초, 하루 21,600초, 받아쓰기 기록 포함, 파일에 저장) | `Picky/Meetings/Capture/**`, `Picky/Meetings/Transcription/**`, 받아쓰기 사용량 기록을 위한 `Picky/Companion/Dictation/BuddyTranscriptionProvider.swift`의 Groq 부분, `PickyTests/PickyMeeting{Capture,Transcription,Budget}*Tests.swift` |
| S2 앱 프로토콜, 저장소, Hub 페이지 | Swift wire 모델(`meeting-protocol.ts`와 같은 이름), `PickyMeetingStore`(스냅샷, 명령 비동기 함수, 워커 이벤트를 받아 넘길 콜백), 라우터의 capability 등록, Hub 사이드바 "회의"(우편함 아래)와 페이지(목록: 다가오는, 오늘, 어제와 이전, 가져온 녹음 / 검색 / 상세의 정리 탭과 전사 탭 / 다시 전사 / 삭제 / 용량 / 녹음 파일 가져오기 버튼), 설정의 최종 전사기 선택(Hub 설정의 음성 쪽, 값은 Host `setMeetingSettings`), `contracts/meetings/` 메시지 픽스처와 Swift 디코딩 테스트 | `Picky/Protocol/PickyMeetingProtocol.swift`, `Picky/Meetings/Store/**`, `Picky/Hub/Meetings/**`, `Picky/Hub/PickyHubPage.swift`와 사이드바·라우팅에 필요한 Hub 파일, `Picky/PickyAgentClientRouter.swift`의 등록 부분, `contracts/meetings/**`, `PickyTests/PickyMeeting{Protocol,Store}*Tests.swift` |
| S3 HUD 화면 | 표시만 하는 뷰(입력은 presentation 구조체와 클로저): 독 고정 영역의 회의 행(알람·우편 행과 같은 방식, 상태: 기록 중+실시간 끝 단어, 잠시 멈춤, 멈춤 경고, 무음 경고, 넘길까요, 정리하는 중, 정리됨, waitingApp, Groq 대기), 회의 카드(실시간, 정리하는 중 단계, Groq 몫 대기, 끝내야 할 일 목록), 맡기기 창(초안, 항목마다/묶기, 폴더), 할 일 행의 상태와 예외, 독 "새로 만들기" 창의 "회의 기록 시작"/"기록 중인 회의 열기" 항목(클로저로 받음) | `Picky/HUD/Meetings/**`, `Picky/HUD/Dock/PickyHUDDockMeetingViews.swift`, 회의 행을 고정 영역에 넣기 위한 독 레일 파일, `Picky/HUD/Dock/PickyRecentPickleFolderPicker.swift`, `PickyTests/PickyMeetingHUD*Tests.swift` |
| S4 앱 통합 (2차) | `PickyMeetingCoordinator`: 워커 이벤트를 녹음기와 전사기에 연결하고 보고, 복구, 저장소와 HUD 뷰 연결, 회의 카드를 띄우는 패널, 정리 완료 알림, 독 메뉴 항목 연결 | S1~S3 병합 뒤에 정한다 |

문구: Swift 단위는 `Localizable.xcstrings`를 직접 고치지 않는다. 쓰는 키를 `build/meeting-strings/<unit>.json`(`{"key": {"en": "...", "ko": "...", "comment": "..."}}`)에 적어 커밋하고, 메인 에이전트가 합친다. 문구는 `design/UX_WRITING.md`와 기획서 시안(4.5, 4.8)을 따른다.

## 4. Swift 엔진 계약 (S1이 만들고 S4가 쓴다)

```swift
/// One capture at a time. All on the main actor; audio work runs off it.
@MainActor protocol PickyMeetingCapturing: AnyObject {
    var activeMeetingID: String? { get }
    var live: PickyMeetingLiveTranscript { get }            // ObservableObject
    func start(meetingID: String, folder: URL) async throws
    func pause() async throws
    func resume() async throws
    func stop() async throws -> PickyMeetingCaptureResult   // archived m4a files, startedAt, endedAt, durationMs
}
@MainActor final class PickyMeetingLiveTranscript: ObservableObject {
    @Published var lines: [PickyMeetingLiveLine]             // speaker (me/them/nil), text, isFinal
    @Published var health: Health                            // listening, stalled, silent, unavailable(reason)
    @Published var elapsed: TimeInterval
}
enum PickyMeetingCaptureRecovery { static func recover(folder: URL) async throws -> PickyMeetingCaptureResult? }
protocol PickyMeetingTranscribing { func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput }
// job: runID, transcriber ("apple" | "groq:<model>"), files [(role, url)], vocabulary
// output: durationMs, sentSeconds, segments [(startMs, endMs, speaker?, text, suspect)]
// errors: PickyMeetingTranscriptionError.groqBudget(resumeAt: Date), .groqKeyMissing, .failed(String)
final class PickyGroqAudioBudget { /* shared with dictation; persisted under the app support folder */ }
```

## 5. 공통 규칙

- 각 단위는 시작 전에 이 문서와 기획서 4.5~4.8, 5절, `AGENTS.md`를 읽는다. 앱을 실행하거나 재시작하지 않는다. push하지 않는다.
- 커밋은 자기 브랜치에, `.agents/skills/picky-commit/SKILL.md` 형식(영어, Origin 문단)으로 한다. worktree에 의존성이 없으면 그 스킬의 symlink 절차를 따른다.
- TS 검증: 자기 테스트 파일을 `pnpm --dir agentd exec vitest run <files>`로, 그리고 `pnpm --dir agentd exec tsc --noEmit`. 전체 suite는 메인 에이전트가 병합 뒤에 돌린다.
- Swift 검증: 자기 worktree 전용 DerivedData(`mktemp -d /private/tmp/PickyMeeting<unit>DD.XXXXXX`)로 `xcodebuild build`와 자기 테스트만. 동시에 둘 이상의 Xcode 빌드가 돌지 않게 `/Users/orbitlab/Documents/picky/tools/meeting-spike/xcode-lock.sh <명령>`으로 감싼다. 끝나면 AGENTS.md대로 `lsregister -u -R` 뒤에 DerivedData를 지운다.
- 행동 테스트만 쓴다(AGENTS.md "Behavior-focused validation"). Host 서비스는 4.7의 불변식(TLA+ 모델의 이름)을 테스트 이름으로 드러낸다.

## 6. 2차: 텍스트 대본, 메모, Apple 남은 부분, 폰에서 시작된 턴

- 텍스트 대본(`importMeeting`): 확장자가 `txt`, `md`, `srt`, `vtt`이면 전사기 없이 Host가 읽는다(8 MB까지, UTF-8/UTF-16/EUC-KR). 원본은 `transcript/original.<ext>`로 복사하고(중복은 오디오와 같은 SHA-256), `file` run을 `done`으로 만들어 바로 정리 단계로 간다. 상태는 `summarizing`부터 시작하고 앱이 없어도 된다. 화자는 `me`/`them`이 아니므로 `speaker`는 비우고 이름을 본문 앞에 붙인다(`마야: ...`). 읽는 형식: SRT·VTT 큐(WebVTT `<v 이름>` 포함), `[00:12:03] 이름: 말`, `00:12 이름 말`, 머리 줄 뒤에 말이 오는 Zoom(`[이름] 00:12:03`)·Clova Note(`이름 00:12`), 시간 없는 줄. 시각이 시계 시각(첫 시각이 1시간 이상)이면 첫 줄 기준으로 바꾼다. 시간이 하나도 없으면 모든 세그먼트가 0이고 정리 요청의 대본에도 `[mm:ss]`를 붙이지 않는다. `textOnly`는 `transcriber === "file"`에서 나온다(새 컬럼 없음). `retranscribeMeeting`과 `deleteMeetingAudio`는 `meetingWrongState`.
- 메모: `meeting_memos`(마이그레이션 10). `atMs`는 기록 중/잠시 멈춤이면 `now - startedAt`, 아니면 호출자가 준 값이나 없음. 상세의 `memos`와 정리 요청의 `memos`(`[mm:ss] 글` 또는 글, 쓴 순서)로 간다. 정리 프롬프트는 메모를 사용자 본인의 기록으로 보고 무겁게 읽으라고 한다. 메모를 더해도 저절로 다시 정리하지 않는다(`summarizeMeeting`으로).
- 남은 부분만 Apple로: 실행 중인 run이 Groq이고 `wait.groqBudget`일 때만. 대기를 지우고 같은 run, 같은 generation으로 `meetingTranscriptionRequested`를 `remainder: "apple"`과 함께 다시 보낸다. 앱이 없으면 `meetingNoWorker`로 거절하고 대기는 그대로 둔다.
- 폰에서 시작된 턴: 메인 에이전트는 앱이 폰 입력에 붙이는 `remote=true` 경고를 데몬이 이미 `isMainTurnRemote()`로 안다. `cliIdentity.identity.remote: true`(옵션, `protocol.ts`)가 그 답이다. Pickle은 데몬이 입력의 출처를 모르므로 Host가 릴레이하는 입력(`followUp`, `steer`, `controlPickle`의 두 동작)을 보고 `RemoteTurnOrigins`(`host/remote-turn-origins.ts`)에 기록한다. 출처는 그 연결이 폰의 core 등록인지로 정하고, 다음 입력이 덮어쓰며, Pickle 완료나 삭제 때 지운다. `startMeetingRecording`의 `callerContext`를 `whoami`로 확인할 때 `identity.remote`나 이 기록이 참이면 `meetingRemoteRefused`. `resumeMeetingRecording`(Mac 오디오를 다시 잡는다)과 텍스트 대본 `importMeeting`(Mac 파일을 읽는다)도 같은 확인을 거쳐 거절하고, 폰의 gateway 연결이 직접 보내도 같다(오디오 가져오기, 일시정지, 중지는 그대로 허용). 맡기기(`handOffMeetingActions`)는 Mac 캡처가 아니라서 막지 않는다. 예약 메시지(`scheduleMessage`)와 지금 보내기·대기열 수정(`sendScheduledMessageNow`, `sendQueuedFollowUpNow`, `editQueuedFollowUp`)도 입력으로 센다. 예약 항목은 소유 데몬에 있어 Host가 항목에 출처를 붙일 수 없으므로 예약하는 때에 Pickle에 표시하고, 다음 입력이나 완료 때 지운다(그 사이 Mac 입력이 폰이 예약한 표시를 지우는 한계가 있다). Host가 붙이는 `cliIdentity`(`picky whoami`)에도 같은 `remote`가 보인다.
- 계약 변경(모두 추가형): `agentd/src/protocol.ts`의 `PickyCliIdentity.remote`, `summarizeMeetingTranscript.memos`(`features/meeting-notes/schema.ts`), `meeting-protocol.ts`의 `callerContext`(일시정지, 재개, 중지, `importMeeting`; 재개와 텍스트 가져오기만 확인한다). `meeting.ts`는 바꾸지 않았다.
- "남은 부분만 Apple로"의 전사 이름: 전사 이름의 정규식(`apple|groq:<model>`)에는 섞인 값이 들어갈 자리가 없어서, 남은 부분이 끝나 전사가 제출되면 run과 회의의 `transcriber`를 `apple`로 바꾼다(Mac이 끝낸 전사라는 뜻). 요청 중에는 `groq:<model>`을 유지한다. 이 표시는 메모리에만 있어서 Host가 다시 뜨면 run은 처음부터 다시 요청되고 Groq 이름을 그대로 둔다.
- 정리 프롬프트의 메모 구역은 30개, 8,000자까지만 싣고(오래된 순), 넘치면 몇 개를 뺐는지 한 줄로 알린다.
