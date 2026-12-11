# 회의 기록 모드 1단계 구현 계획

- 작성일: 2026-11-04 (KST)
- 용어: 이 문서의 우편함·우편은 지금의 수신함·항목이다(2026-11-09 이름 변경).
- 상태: 1단계 구현 완료, 앱 실행 확인 전. 리뷰에서 더한 것: `meetingTranscriptionCancelled`(지우거나 다시 전사하면 앱이 진행 중 전사를 멈춤), Host 재시작 때 `handing` 할 일 되돌리기, 맡길 때 Pickle마다 바로 연결, 가져오기의 해시·복사를 직렬 처리 밖으로, 원격 연결의 워커 등록 거절.
- 2차 남은 일 중 Host와 CLI 몫(2026-11-05): 텍스트 대본 가져오기(`txt`/`md`/`srt`/`vtt`, `transcript/original.<ext>`, `transcriber: "file"`, `textOnly`, 다시 전사하면 `meetingWrongState`), 메모(`addMeetingMemo`/`removeMeetingMemo`, `picky.db` 마이그레이션 10 `meeting_memos`, 정리 요청의 `memos`), "남은 부분만 Apple로"(`finishMeetingTranscriptWithApple`, 같은 run을 `remainder: "apple"`로 다시 요청), 폰에서 시작된 턴이 CLI로 녹음을 시작하는 경로의 거절(`cliIdentity.remote`, 아래 6절)을 구현했다. `picky meeting-memo`, `meeting-memo-remove`, `meeting-finish-apple`, 텍스트를 받는 `meeting-import`와 메인 에이전트 규칙, `contracts/meetings/` 픽스처가 따라간다. 이 가운데 메모 지우기(`removeMeetingMemo`, `meeting-memo-remove`, `meeting_memos` 표)는 마이그레이션 15에서 없어졌다(8절 "메모는 한 편의 글").
- 앱 쪽에 남아 있던 회의 카드의 메모·질문 입력, 전사 재생 막대, 가져오기 확인 창, 일정 연결은 그 뒤에 들어갔다(`PickyMeetingCardView.swift`, `Picky/Meetings/Playback/`, `PickyHubMeetingImportSheet.swift`, `linkMeetingEvent`). 남은 Host 쪽 한계: 메모의 `atMs`는 녹음 시작부터 지난 시간(일시 정지 시간 포함)이고, 앱이 `remainder: "apple"` 요청을 받은 뒤 다시 시작하면 그 run은 Groq 전사로 다시 요청된다(남은 부분만 Apple로 하겠다는 선택은 저장하지 않는다). Pickle의 턴 출처는 Host가 릴레이한 입력(`followUp`, `steer`, `controlPickle`)으로만 알기 때문에 예약 메시지처럼 클라이언트 없이 시작된 턴은 마지막 입력의 출처를 따른다(Pickle이 끝나면 지워진다).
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
- 맡긴 할 일이 끝나는 길(2026-11-27 수정): Pickle이 끝나면 그 Pickle이 하던 `running` 할 일이 `done`이 된다(`MeetingActions.pickleCompleted`). Pickle의 완료는 완료 알림 두 가지가 모두 꺼져 있어도 Host에 온다(`agentd/src/application/pickle-completion-coordinator.ts`, `docs/per-pickle-daemon-topology.md`). 전에는 알림이 하나라도 켜져 있어야 왔고, 새 Pickle의 기본값은 둘 다 꺼짐이라 맡긴 할 일이 계속 `running`이었다. Host가 명령 없이 할 일을 바꿀 때(Pickle 완료, Pickle 삭제)도 회의의 `updatedAt`을 올린다. 클라이언트는 스냅샷의 `updatedAt`이 가진 사본보다 새로울 때만 회의 상세를 다시 읽기 때문이다(`PickyMeetingStore.loadDetailIfNeeded`, `PickyMeetingHUDController.ensureDetail`). 전에는 올리지 않아서 열어 둔 회의 카드와 Hub가 '진행 중'에 머물렀다. 실제 Host로 도는 테스트는 `agentd/src/host/meeting-handoff-e2e.test.ts`다. 실제 앱에서는 이 수정을 0.23.6에 얹은 빌드를 촬영 VM에 넣어 확인했다(2026-11-27): 알림이 둘 다 꺼진 기본값에서, 열어 둔 회의 카드의 할 일이 피클이 끝나고 0.5초 안에 ‘끝남’으로 바뀌고 Hub의 회의 페이지도 같았다. 일하는 피클을 지우면 열린 카드의 그 할 일이 다시 열린 상태로 돌아오고 "맡긴 피클이 지워졌어요"가 붙었다. 피클을 보관만 했을 때는 ‘진행 중’ 그대로다. 도크의 회의 줄 글자는 어느 경우에도 바뀌지 않는다(`tools/launch-video/docs/feature-films.md` 6절의 촬영 기록).

## 3. 작업 단위와 파일 소유

각 단위는 자기 git worktree와 브랜치(`meeting/<unit>`)에서 일한다. 소유하지 않은 파일은 고치지 않는다. 고쳐야 하면 보고에 적는다.

| 단위 | 내용 | 소유 파일 |
| --- | --- | --- |
| T1 Host 회의 서비스 | `picky.db` 마이그레이션(meetings, meeting_events, meeting_audio, transcript_runs, transcript_segments + FTS5 trigram, meeting_notes, meeting_actions, meeting_settings), 저장소, 서비스(상태 전이, 4.7 규칙, generation, 폴더 `Host/meetings/<id>/`, 가져오기 복사와 SHA-256 중복, 검색, 삭제), 세션 릴레이 연결(`meetings`와 `meetingWorker` capability, 명령 응답, 스냅샷, 워커 이벤트, 복구 요청), 정리 우편(우편함 서비스로, key `meeting:<id>`. 2026-11-05에 빼고 안읽음 표시로 바꿨다, `meeting-mode-plan.md` 2절 "정리 알림"), 맡기기(`PickleCreator`로 Pickle 생성, 프롬프트에 회의 요약과 근거 발언), Pickle 완료와 삭제 반영, `picky.db`가 없을 때 `meetingsUnavailable`, 원격 출처 판별 | `agentd/src/host/meeting-*.ts`(summary-link 제외), `agentd/src/host/session-relay-meetings.ts`, 그리고 연결을 위한 `picky-db.ts`, `session-relay.ts`, `session-relay-unavailable.ts`, `main.ts`, 완료와 삭제 훅에 필요한 Host 파일. 테스트는 `agentd/src/host/meeting-*.test.ts` |
| T2 CLI와 에이전트 규칙 | `picky meeting-*` 전부(기획 4.6 표, `latest`, `--json`, `--from-main`, `--yes`), 시각 인자(`--at`, `--end`, `--since 3h`)는 알람 시각 파서 재사용, 메인 에이전트 규칙 한 단락 | `agentd/src/cli/meeting-cli.ts`(+테스트), `agentd/src/cli.ts`, `agentd/src/domain/picky-runtime-contract.ts` |
| T3 정리 턴 | primary의 `features/meeting-notes/` 슬라이스: `summarizeMeetingTranscript` 명령과 `meetingSummaryResult` 이벤트, `PiTextCompleter`와 엄격한 도구로 `MeetingSummaryResultSchema`를 받음, 사용자 언어로 쓰기, `keptActions` 반복 금지, 긴 전사 자르기. Host 쪽 `createMeetingSummarizer`(PrimaryClientLink로 요청하고 결과를 기다림, 시간 제한) | `agentd/src/features/meeting-notes/**`, `agentd/src/host/meeting-summary-link.ts`, `agentd/src/host/primary-client-link.ts`, 슬라이스 등록에 필요한 `agentd/src/protocol.ts`, `server.ts`, `bootstrap.ts` 부분 |
| S1 녹음과 전사 엔진 | ScreenCaptureKit 두 트랙(15+는 `captureMicrophone`, 14는 AVAudioEngine 마이크), `excludesCurrentProcessAudio`, 녹음 중 ADTS(`folder/recording/system.aac`, `mic.aac`), 끝나면 m4a(`folder/audio/`), 복구, 실시간 Apple(macOS 26+ SpeechAnalyzer `.volatileResults`+`.fastResults`, 그 아래는 실시간 없음), 상태(듣는 중, 받아쓰기 멈춤 20초, 무음), 최종 전사(Apple 파일 전체, Groq 통째 AAC 업로드 4,800초 이하 조각, 무음 앞뒤 자르기, prompt 어휘, verbose_json, no_speech_prob), 화자(트랙 크기 비교, 최종 전사 뒤 SpeakerKit 화자 분리로 `voice` 번호, 기획서 3.2), Groq 예산(시간당 회의 4,800초, 하루 21,600초, 받아쓰기 기록 포함, 파일에 저장) | `Picky/Meetings/Capture/**`, `Picky/Meetings/Transcription/**`, 받아쓰기 사용량 기록을 위한 `Picky/Companion/Dictation/BuddyTranscriptionProvider.swift`의 Groq 부분, `PickyTests/PickyMeeting{Capture,Transcription,Budget}*Tests.swift` |
| S2 앱 프로토콜, 저장소, Hub 페이지 | Swift wire 모델(`meeting-protocol.ts`와 같은 이름), `PickyMeetingStore`(스냅샷, 명령 비동기 함수, 워커 이벤트를 받아 넘길 콜백), 라우터의 capability 등록, Hub 사이드바 "회의"(우편함 아래)와 페이지(목록: 다가오는, 오늘, 어제와 이전, 가져온 녹음 / 검색 / 상세의 정리 탭과 전사 탭 / 다시 전사 / 삭제 / 용량 / 녹음 파일 가져오기 버튼), 설정의 최종 전사기 선택(Hub 설정의 음성 쪽, 값은 Host `setMeetingSettings`), `contracts/meetings/` 메시지 픽스처와 Swift 디코딩 테스트 | `Picky/Protocol/PickyMeetingProtocol.swift`, `Picky/Meetings/Store/**`, `Picky/Hub/Meetings/**`, `Picky/Hub/PickyHubPage.swift`와 사이드바·라우팅에 필요한 Hub 파일, `Picky/PickyAgentClientRouter.swift`의 등록 부분, `contracts/meetings/**`, `PickyTests/PickyMeeting{Protocol,Store}*Tests.swift` |
| S3 HUD 화면 | 표시만 하는 뷰(입력은 presentation 구조체와 클로저): 독 고정 영역의 회의 행(알람·우편 행과 같은 방식, 상태: 기록 중+실시간 끝 단어, 잠시 멈춤, 멈춤 경고, 무음 경고, 다음 회의 시작 질문(기록 중인 행이 주인공), 정리하는 중, 정리됨, waitingApp, Groq 대기), 회의 카드(실시간, 정리하는 중 단계, Groq 몫 대기, 끝내야 할 일 목록), 맡기기 창(초안, 피클 하나에 묶기, 폴더), 할 일 행의 상태와 예외, 독 "새로 만들기" 창의 "회의 기록 시작"/"기록 중인 회의 열기" 항목(클로저로 받음) | `Picky/HUD/Meetings/**`, `Picky/HUD/Dock/PickyHUDDockMeetingViews.swift`, 회의 행을 고정 영역에 넣기 위한 독 레일 파일, `Picky/HUD/Dock/PickyRecentPickleFolderPicker.swift`, `PickyTests/PickyMeetingHUD*Tests.swift` |
| S4 앱 통합 (2차) | `PickyMeetingCoordinator`: 워커 이벤트를 녹음기와 전사기에 연결하고 보고, 복구, 저장소와 HUD 뷰 연결, 회의 카드를 띄우는 패널, 정리 완료 알림, 독 메뉴 항목 연결 | S1~S3 병합 뒤에 정한다 |

문구: 1단계에서는 Swift 단위가 `Localizable.xcstrings`를 직접 고치지 않고, 쓰는 키를 `build/meeting-strings/<unit>.json`에 적어 커밋하면 메인 에이전트가 합쳤다. 합친 뒤에는 카탈로그가 정본이고, 그 파일들은 카탈로그보다 낡아서 2026-11-12에 지웠다. 지금은 `Localizable.xcstrings`를 직접 고친다. 문구는 `design/UX_WRITING.md`와 기획서 시안(4.5, 4.8)을 따른다.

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
// output: durationMs, sentSeconds, segments [(startMs, endMs, speaker?, voice?, text, suspect)]; PickyMeetingDiarizingTranscriber wraps it to add voices
// errors: PickyMeetingTranscriptionError.groqBudget(resumeAt: Date), .groqKeyMissing, .failed(String)
final class PickyGroqAudioBudget { /* shared with dictation; persisted under the app support folder */ }
```

## 5. 공통 규칙

- 각 단위는 시작 전에 이 문서와 기획서 4.5~4.8, 5절, `AGENTS.md`를 읽는다. 앱을 실행하거나 재시작하지 않는다. push하지 않는다.
- 커밋은 자기 브랜치에, `.agents/skills/picky-commit/SKILL.md` 형식(영어, Origin 문단)으로 한다. worktree에 의존성이 없으면 그 스킬의 symlink 절차를 따른다.
- TS 검증: 자기 테스트 파일을 `pnpm --dir agentd exec vitest run <files>`로, 그리고 `pnpm --dir agentd exec tsc --noEmit`. 전체 suite는 메인 에이전트가 병합 뒤에 돌린다.
- Swift 검증: 자기 worktree 전용 DerivedData(`mktemp -d /private/tmp/PickyMeeting<unit>DD.XXXXXX`)로 `xcodebuild build`와 자기 테스트만. 동시에 둘 이상의 Xcode 빌드가 돌지 않게 `~/Documents/picky/tools/meeting-spike/xcode-lock.sh <명령>`으로 감싼다. 끝나면 AGENTS.md대로 `lsregister -u -R` 뒤에 DerivedData를 지운다.
- 행동 테스트만 쓴다(AGENTS.md "Behavior-focused validation"). Host 서비스는 4.7의 불변식(TLA+ 모델의 이름)을 테스트 이름으로 드러낸다.

## 6. 2차: 텍스트 대본, 메모, Apple 남은 부분, 폰에서 시작된 턴

- 텍스트 대본(`importMeeting`): 확장자가 `txt`, `md`, `srt`, `vtt`이면 전사기 없이 Host가 읽는다(8 MB까지, UTF-8/UTF-16/EUC-KR). 원본은 `transcript/original.<ext>`로 복사하고(중복은 오디오와 같은 SHA-256), `file` run을 `done`으로 만들어 바로 정리 단계로 간다. 상태는 `summarizing`부터 시작하고 앱이 없어도 된다. 화자는 `me`/`them`이 아니므로 `speaker`는 비우고 이름을 본문 앞에 붙인다(`마야: ...`). 읽는 형식: SRT·VTT 큐(WebVTT `<v 이름>` 포함), `[00:12:03] 이름: 말`, `00:12 이름 말`, 머리 줄 뒤에 말이 오는 Zoom(`[이름] 00:12:03`)·Clova Note(`이름 00:12`), 시간 없는 줄. 시각이 시계 시각(첫 시각이 1시간 이상)이면 첫 줄 기준으로 바꾼다. 시간이 하나도 없으면 모든 세그먼트가 0이고 정리 요청의 대본에도 `[mm:ss]`를 붙이지 않는다. `textOnly`는 `transcriber === "file"`에서 나온다(새 컬럼 없음). `retranscribeMeeting`과 `deleteMeetingAudio`는 `meetingWrongState`.
- 메모(같은 날 뒤에 한 편의 글로 바뀜, 8절 끝의 "메모는 한 편의 글"): `meeting_memos`(마이그레이션 10). `atMs`는 기록 중/잠시 멈춤이면 `now - startedAt`, 아니면 호출자가 준 값이나 없음. 상세의 `memos`와 정리 요청의 `memos`(`[mm:ss] 글` 또는 글, 쓴 순서)로 간다. 정리 프롬프트는 메모를 사용자 본인의 기록으로 보고 무겁게 읽으라고 한다. 메모를 더해도 저절로 다시 정리하지 않는다(`summarizeMeeting`으로).
- 남은 부분만 Apple로: 실행 중인 run이 Groq이고 `wait.groqBudget`일 때만. 대기를 지우고 같은 run, 같은 generation으로 `meetingTranscriptionRequested`를 `remainder: "apple"`과 함께 다시 보낸다. 앱이 없으면 `meetingNoWorker`로 거절하고 대기는 그대로 둔다.
- 폰에서 시작된 턴: 메인 에이전트는 앱이 폰 입력에 붙이는 `remote=true` 경고를 데몬이 이미 `isMainTurnRemote()`로 안다. `cliIdentity.identity.remote: true`(옵션, `protocol.ts`)가 그 답이다. Pickle은 데몬이 입력의 출처를 모르므로 Host가 릴레이하는 입력(`followUp`, `steer`, `controlPickle`의 두 동작)을 보고 `RemoteTurnOrigins`(`host/remote-turn-origins.ts`)에 기록한다. 출처는 그 연결이 폰의 core 등록인지로 정하고, 다음 입력이 덮어쓰며, Pickle 완료나 삭제 때 지운다. `startMeetingRecording`의 `callerContext`를 `whoami`로 확인할 때 `identity.remote`나 이 기록이 참이면 `meetingRemoteRefused`. `resumeMeetingRecording`(Mac 오디오를 다시 잡는다)과 텍스트 대본 `importMeeting`(Mac 파일을 읽는다)도 같은 확인을 거쳐 거절하고, 폰의 gateway 연결이 직접 보내도 같다(오디오 가져오기, 일시정지, 중지는 그대로 허용). 맡기기(`handOffMeetingActions`)는 Mac 캡처가 아니라서 막지 않는다. 예약 메시지(`scheduleMessage`)와 지금 보내기·대기열 수정(`sendScheduledMessageNow`, `sendQueuedFollowUpNow`, `editQueuedFollowUp`)도 입력으로 센다. 예약 항목은 소유 데몬에 있어 Host가 항목에 출처를 붙일 수 없으므로 예약하는 때에 Pickle에 표시하고, 다음 입력이나 완료 때 지운다(그 사이 Mac 입력이 폰이 예약한 표시를 지우는 한계가 있다). Host가 붙이는 `cliIdentity`(`picky whoami`)에도 같은 `remote`가 보인다.
- 계약 변경(모두 추가형): `agentd/src/protocol-base.ts`의 `PickyCliIdentity.remote`(2026-12에 `protocol.ts`에서 옮김), `summarizeMeetingTranscript.memos`(`features/meeting-notes/schema.ts`), `meeting-protocol.ts`의 `callerContext`(일시정지, 재개, 중지, `importMeeting`; 재개와 텍스트 가져오기만 확인한다). `meeting.ts`는 바꾸지 않았다.
- "남은 부분만 Apple로"의 전사 이름: 전사 이름의 정규식(`apple|groq:<model>`)에는 섞인 값이 들어갈 자리가 없어서, 남은 부분이 끝나 전사가 제출되면 run과 회의의 `transcriber`를 `apple`로 바꾼다(Mac이 끝낸 전사라는 뜻). 요청 중에는 `groq:<model>`을 유지한다. 이 표시는 메모리에만 있어서 Host가 다시 뜨면 run은 처음부터 다시 요청되고 Groq 이름을 그대로 둔다.
- 정리 프롬프트의 메모 구역은 30개, 8,000자까지만 싣고(오래된 순), 넘치면 몇 개를 뺐는지 한 줄로 알린다.

## 7. 2단계: 일정 읽기, 브리핑, 알아서 기록, 실시간 후보 (Host와 CLI)

Host 쪽은 `agentd/src/host/meeting-planning.ts`(`MeetingPlanner`)가 맡는다. 회의 서비스의 변경 줄(`serialize`) 안에서만 쓰고, 느린 호출(일정 읽기, 브리핑 작성, 후보 찾기)은 줄 밖에서 한다. 파일이 1500줄 한도에 가까워 서비스에서 나눈 것이다(`meeting-error.ts`, `meeting-mappers.ts`도 같은 이유).

- 요약 우편: 출처가 `{ kind: "meeting", label: <회의 제목>, meetingId }`이다(전에는 `cli`/`회의`). 본문은 그대로 마크다운이다. 앱은 `meetingId`로 살아 있는 할 일 목록을 그리고, 본문은 CLI와 폰이 읽는 글로 남는다. `inbox_items.source_meeting_id`(마이그레이션 11)가 `meetingId`를 저장하므로 목록과 항목을 다시 읽어도 붙어 있다. 우편함 출처 키는 `meeting:<meetingId>`라서 한 회의의 정리와 브리핑이 같은 출처로 센다(시간당 5건, 예약 20건).
- 일정 읽기(`settings.calendarSync`): Host가 켜져 있는 동안 15분마다, 그리고 `syncMeetingCalendar` 때 지금부터 36시간을 읽는다(`createMeetingCalendar`). 이벤트의 `ref`(`google:<id>`)로 다가오는 회의를 맞춘다. 만들기: 확정이나 미정, 종일 아님, 나 말고 참석자가 있거나 화상회의 링크가 있고 아직 끝나지 않음. 고치기: 읽기 전 `meeting_events.version`이 그대로이고 사용자가 손대지 않았고(`user_edited`, `editMeeting`이 켠다) 출처가 google일 때만 제목, 시각, 참석자를 쓴다. 취소된 이벤트나 읽은 범위에서 사라진 이벤트는 아직 `planned`인 회의를 지우고 도착 전 브리핑을 거둔다. 이미 기록을 시작한 회의는 그대로 둔다. 연결이 없으면(`connected: false`) 아무것도 하지 않는다. 사용자가 지우거나 일정을 뗀 이벤트는 `meeting_dismissed_events`에 3일 남겨 다음 읽기가 다시 만들지 않게 한다. 이벤트 설명은 브리핑 재료로만 `meeting_events.description`에 둔다(`MeetingEvent`에는 없다). 읽기 실패는 로그만 남기고, `syncMeetingCalendar`는 이유와 함께 `meetingWriteFailed`로 실패한다.
- 반복 일정 빼기(`setMeetingSeriesExcluded`, `listExcludedMeetingSeries`, `host/meeting-series.ts`): 회차의 `seriesRef`가 `meeting_excluded_series`에 있으면 일정 읽기가 새 예정 회의를 만들지 않는다(`planNew`). 뺄 때 그 반복 일정의 `planned` 회의를 dismiss 없이 지우고 도착 전 브리핑을 거둔다. 되돌리면 다음 시계 확인에 일정을 다시 읽는다. `listCalendarEvents`의 답은 1분 동안 메모리에서 나오므로 `seriesExcluded` 표시는 답할 때 붙인다. `planMeeting`은 뺀 반복 일정의 회차도 받는다. 결정과 한계는 `meeting-mode-plan.md` 4.1.3.
- 브리핑(`settings.briefings`, `briefingLeadMinutes`): 참석자가 있고 24시간 안에 시작하고 아직 브리핑이 없는 다가오는 회의마다, `max(지금, 시작 - 리드 - 15분)`에 `MeetingBriefer`에게 묻는다. 재료는 참석자가 하나 이상 겹치거나 제목이 비슷한 지난 회의 정리(최대 5개, 요약과 끝나지 않은 할 일). 결과는 `시작 - 리드`에 도착하는 예약 우편(`key: meeting-brief:<id>`, 제목 `<제목> 브리핑`)이고 `briefingItemId`에 적는다. 시각이 이미 지났으면 바로 도착한다. 같은 키의 다시 쓰기는 도착 전 우편을 덮어쓴다. 일정 시각이 바뀌면 도착 전 우편을 새 시각으로 옮기고(`reschedule`), 일정이 취소되거나 회의가 지워지거나 참석자가 없어지면 거둔다. 이미 도착한 우편은 그대로 둔다. 리드를 바꾸면 도착 전 우편이 따라간다. 실패하면 로그를 남기고 다음 읽기(15분 뒤)에 다시 한다. 2026-11-13부터 요청에 회의의 `context`와 `memo`, 설정의 `briefingInstructions`, `writeMeetingBriefing`의 `note`가 실린다. 이 중 하나라도 있으면(`briefingHasUserMaterial`) 쓰기 시작이 `시작 - 리드 - 30분`으로 당겨지고, primary는 Task 워커로 먼저 조사한다(`application/meeting-tasks.ts`, 실패하면 모델 호출 한 번으로 대신한다). Host의 링크는 이런 요청을 11분 기다린다. 쓴 뒤에 예정 회의의 맥락이나 메모가 바뀌면 `MeetingPlanner.materialChanged`가 표시해 두고, 1분 동안 더 바뀌지 않으면 다시 쓴다(표시는 메모리에만 있다). 때가 된 브리핑은 나란히 쓰고, 시계 확인(`maintain`)은 브리핑을 기다리지 않는다. 결정과 한계는 `meeting-mode-plan.md` 4.1.1.
- 자료(2026-11-13, `meeting-mode-plan.md` 4.1.2): 계약은 `agentd/src/domain/meeting-material.ts`(모양, 링크 추출, `planLinkMaterials`), 테이블은 `meeting_materials`(마이그레이션 23). Host에서는 `meeting-documents.ts`의 `MeetingDocuments`가 메모, 맥락, 자료를 함께 맡는다(메모·맥락 저장이 자료를 바꾸므로 한 소유자로 묶었고, `meeting-service.ts`의 줄 수 한도 때문에 서비스에서 나눴다). 명령은 `addMeetingMaterial`, `removeMeetingMaterial`, `rereadMeetingMaterial`, `setMeetingMaterialText`이고 모두 변경 줄 안에서 바로 답한다. 링크 읽기는 줄 밖에서 `MeetingMaterialReader`(primary의 `readMeetingMaterial` → `meetingMaterialResult`, Host 대기 7분)로 하고 한 번에 2개만 보낸다. 답은 줄 안에서 자료가 아직 `reading`이고 같은 링크일 때만 쓴다. 자료가 바뀌면 `port.patch(record, {})`로 회의의 `updatedAt`을 올려 앱이 상세를 다시 읽게 한다. `MeetingDetail.materials`로 나가고, 브리핑 요청(`materials`, 못 읽은 링크 포함)과 정리 요청(`materials`, 글이 있는 것만)에 실린다. 브리핑 결과의 `sources`는 `MeetingDocuments.addFound`가 "브리핑이 찾음" 자료로 넣고, 이때는 브리핑을 다시 쓰게 하지 않는다. primary 쪽 지침과 보고 해석은 `features/meeting-notes/material-prompt.ts`.
- 알아서 기록(`setMeetingAutoRecord`): 켜는 것은 폰에서 온 요청이면 `meetingRemoteRefused`(`callerContext`도 시작과 같이 확인), 끄는 것은 폰에서도 된다. 다가오는 회의만 켤 수 있다. Host 시계로 일정 시작부터 끝까지(끝이 없으면 한 시간) 앱(워커)이 연결돼 있으면 `startMeetingRecording`과 같은 경로로 시작한다. 앱이 없으면 그 창 안에서 기다린다. 다른 회의가 기록 중이면 그 회의도 알아서 기록이던 것일 때만 넘기고(앞 녹음을 끝내 전사로) 시작한다. 사용자가 시작한 녹음이면 그대로 두고 그 회의는 다시 시도하지 않는다(독이 묻는다).
- 실시간 후보(`settings.liveCandidates`, `reportMeetingLiveText`): 워커만 보낼 수 있고 `generation`이 다르거나 회의가 없으면 버린다. 기록 중인 회의의 새 줄만 `MeetingCandidateFinder`에 `known`(이미 찾은 제목)과 함께 보낸다. 답은 줄 밖에서 기다렸다가 변경 줄에서 합친다(제목 중복 제거, 20개까지, 새 것이 뒤). 보고에는 바로 답하므로 녹음을 막지 않고, 실패하면 그 구간은 버린다. 정리가 써지면 비운다.
- 설정: `meeting_settings`에 `calendar_sync`, `briefings`, `briefing_lead_minutes`, `detect_calls`, `live_candidates`(마이그레이션 11, 기본값은 계약과 같다), `briefing_instructions`(마이그레이션 22, 기본값은 빈 글). `detectCalls`는 앱이 쓰므로 Host는 값만 가진다.
- CLI: `meeting-sync`, `meeting-calendar [--from] [--to]`(2026-11-05, Hub 캘린더와 같은 `listCalendarEvents`), `meeting-brief <id> [--at] [--note] [--wait]`(2026-11-19부터 쓰기가 시작되면 바로 돌아오고 `meeting-show`가 `briefing: being written`과 실패 이유를 보여 준다. `--wait`만 게시까지 12분 기다린다), `meeting-auto-record <id> on|off`, `meeting-settings --calendar-sync/--briefings/--brief-lead 10m/--brief-instructions "<글>"/--detect-calls/--live-candidates`. 메인 에이전트 규칙(`picky-runtime-contract.ts`)에 같은 내용을 더했다.
- 계약 변경(모두 추가형): `meetingCommandResult.calendar`(`syncMeetingCalendar`의 결과: `state`, `created`, `updated`, `cancelled`). `meeting.ts`와 나머지 `meeting-protocol.ts`는 바꾸지 않았다. 새 픽스처는 `contracts/meetings/`에 있다.

## 8. 회의 맥락과 도크의 끝내기 (2026-11-05)

사용자 요청: 회의록을 만들 때 사용자 메모리 같은 참고할 것을 쓰고, 필요하면 사용자가 맥락을 더해 다시 받아쓰거나 다시 정리할 수 있게 한다. 도크의 "끝내기"는 잘못 누르기 쉬우니 뺀다.

- 회의 맥락(`setMeetingContext {meetingId, text}`, 빈 글은 지움): 사람과 역할, 제품·회사 이름, 회의 목적처럼 받아쓰기와 정리가 알아야 할 것을 사용자가 적는다. `meetings.context`(마이그레이션 13)에 두고 `MeetingDetail.context`로 보낸다. 저장만 하고 아무것도 다시 돌리지 않는다. 다음 받아쓰기(`retranscribeMeeting`)와 다음 정리(`summarizeMeeting`)부터 쓴다. 예정 회의에도 미리 적을 수 있다.
- 받아쓰기: 쉼표, 줄바꿈, 세미콜론으로 나눈 40자 이하 조각(최대 30개, `domain/meeting-context.ts`의 `contextTerms`)이 참석자 이름 뒤에 어휘(`vocabulary`, 최대 60)로 붙는다. 어휘는 엔진이 기대할 말 목록이라 긴 문장은 넣지 않는다. 같은 어휘가 "알아듣기 어려운 줄" 판정에도 쓰인다(프롬프트를 되풀이한 줄 찾기).
- 정리: 요약 요청에 `context`가 실린다. primary는 참석자, 제목, 맥락 조각을 통째 낱말로 포함한 기억(Memory Layer)을 최대 6개 찾아 함께 준다(브리핑과 같은 규칙). 프롬프트는 둘 다 배경으로만 쓰게 한다: 이해와 이름·용어 표기에는 쓰고, 녹취나 메모가 뒷받침하지 않는 사실은 정리에 넣지 않는다. 기억은 받아쓰기 어휘에는 넣지 않았다(Host는 기억을 읽지 않고, 받아쓰기 전에 primary를 기다리지 않게 하려는 것).
- 화면: 회의 상세 "정리" 탭의 "맥락" 칸(추가, 수정). 정리가 끝난 회의는 "이 맥락으로 다시 정리"와 "다시 받아쓰기"(설정의 받아쓰기 엔진, 오디오가 있을 때)를 함께 보인다. CLI는 `picky meeting-context <id> [text] [--clear]`이고 메인 에이전트 규칙에도 더했다.
- 도크: 기록 중, 일시 정지, 받아쓰기 멈춤, 소리 없음 단계의 회의 행에는 버튼이 없다. 행을 누르면 회의 카드가 열리고 거기서 끝낸다. "열기"와 "끝내기"는 우클릭 메뉴와 VoiceOver 동작에 남는다.

### 메모는 한 편의 글 (2026-11-05)

사용자 결정: 회의의 메모는 줄 목록이 아니라 회의마다 하나의 마크다운 글이다. 허브에서 맥락처럼 마크다운 편집기로 고친다. 회의 카드는 기록 중에 메모를 하나씩 더하고, 그것이 글 끝에 한 줄을 붙인다.

- 저장: `meetings.memo`(마이그레이션 15), `MeetingDetail.memo`(비면 없음). `MeetingDetail.memos`, `meeting_memos` 표, `removeMeetingMemo`, `picky meeting-memo-remove`는 없어졌다. 마이그레이션은 옛 메모 줄을 회의마다 오래된 순(`created_at`, 같으면 넣은 순)으로 `- mm:ss 글`(기록 중에 쓴 것, 분은 59를 넘을 수 있음) 또는 `- 글`(회의 뒤에 쓴 것)로 이어 붙이고(줄바꿈은 공백으로) 표를 지운다. 규칙은 `domain/meeting-memo.ts`에 있다(`MEETING_MEMO_MAX_CHARS` 20,000자, `meetingMemo`, `memoLine`, `appendMemoLine`, `mergeMemo`).
- `addMeetingMemo {meetingId, text, atMs?}`: 전송 모양은 그대로. `memoLine(text, atMs)` 한 줄을 글 끝에 붙인다. `atMs`는 기록 중/잠시 멈춤이면 `now - startedAt`이고 아니면 호출자가 준 값이나 없음. 글이 비었거나 붙인 결과가 20,000자를 넘으면 `meetingInvalid`. 예정된 회의를 포함해 모든 상태에서 된다.
- `setMeetingMemo {meetingId, text, base?}`(빈 글은 지움, 20,000자까지): 글 전체를 바꾼다. 허브는 편집기를 연 때의 글을 `base`로 보낸다. 그 뒤 글이 그대로면 `text`가 되고, 그 사이 카드가 줄만 더했으면(지금 글이 `base`로 시작하고 그 뒤가 줄바꿈으로 이어질 때) `text` 뒤에 그 줄들이 남고, 그 밖의 변경이면 `meetingMemoChanged`로 거절해 편집기가 글을 다시 불러오게 한다. `base` 없이(CLI, 메인 에이전트)는 그냥 바꾼다. 아무것도 다시 돌리지 않는다.
- 정리: 요청에 `memo`(글 그대로, 있을 때만)가 간다(`memos`는 없어짐). 프롬프트는 8,000자까지 싣고 넘치면 잘렸다고 알린다. 시각으로 시작하는 줄은 그 시각 근처의 녹취를 가리키고, 체크한 `- [x]`는 사용자가 끝냈다고 표시한 것으로 읽게 한다.
- 맥락도 마크다운으로 편집하므로 `contextTerms`는 제목 줄을 통째로 빼고 목록 표시, 체크박스, 인용 `>`, `**`, `__`, 백틱을 벗긴 뒤 나눈다.
- CLI: `picky meeting-memo <meeting> <text> [--at mm:ss]`는 한 줄을 붙이고, `picky meeting-memo-set <meeting> <text>`가 글 전체를 바꾼다(빈 글은 지움, `-`로 시작하는 글은 `--` 뒤에). `meeting-show`는 `memo:` 아래에 글을 그대로 보인다.

## 9. 회의 글의 언어 (2026-11-28)

계기: 기능 영상 영어판을 찍을 때 영어 대본의 정리가 스페인어로 나왔다. 정리 모델은 OpenAI 묶음의 빠른 모델 `gpt-6-luna`(생각 수준 high)였고, 이 모델은 OpenAI 계정으로 로그인한 사용자의 회의 정리 기본값이다(`domain/model-bundles.ts`). 사용자가 고치라고 했다.

재현은 제품의 프롬프트 빌더, 도구, `PiTextCompleter`를 그대로 불러서 했다(`agentd/scripts/meeting-language-probe.ts`가 같은 방법을 남긴 것이다). 대본은 9~10줄짜리 운영 회의, 제목 `Weekly ops sync`, 참석자 둘이다.

| 무엇 | 고치기 전 (영어 회의) | 고친 뒤 (영어 회의) | 고친 뒤 (한국어 회의) |
|---|---|---|---|
| 정리(`summarizeMeetingTranscript`) | 8번 모두 스페인어 | 10번 모두 영어 | 5번 모두 한국어 |
| 실시간 후보(`findMeetingActionCandidates`) | 5번: 일본어 1, 스페인어 2, 러시아어 2 | 10번 모두 영어 | 5번 모두 한국어 |
| 브리핑(한 번의 모델 호출) | 5번 모두 날짜와 문장이 한국어로 섞임 | 10번 모두 영어 | 5번 모두 한국어 |
| 브리핑 조사 지시문(Task) | 6번 중 5번 한국어 또는 섞임 (대리 측정) | 8번 모두 영어 (대리 측정) | 4번 모두 한국어 (대리 측정) |

- 고치기 전에도 한국어 회의는 한국어로 나왔다(후보 3번, 브리핑 3번). 문제는 영어 회의였다.
- 원인을 좁힌 것: 정리 프롬프트에서 언어 규칙을 아예 빼면 영어로 썼다(4번 모두). 시스템 프롬프트의 `Language:` 줄만 남기면 스페인어(4번 모두), 그 줄을 빼고 도구 설명의 "in the transcript's language"만 남기면 영어(4번 모두)였다. 즉 그 줄이 있으면 이 모델은 영어가 아닌 언어를 골랐다. "spoken in"을 "written in"으로만 바꾼 것(6번 모두 스페인어)과 대본 뒤에 같은 지시를 한 번 더 적은 것(4번 모두 스페인어)은 소용이 없었다. 참석자를 빼면 영어 2번, 러시아어 1번이었고 생각 수준을 low로 내려도 스페인어였다. 왜 그 줄이 그렇게 읽히는지는 확인하지 못했다.
- 고친 것(`features/meeting-notes/language.ts`): 두 가지를 함께 쓴다. 각각 따로 써도 영어가 나왔다(4번씩).
  1. 언어 규칙이 결과를 이름으로 말한다: "an English transcript gets English notes, a Korean one Korean notes. Never translate."
  2. 도구의 첫 필드가 `language`다("The language the transcript's lines are written in, as its English name"). 모델이 글을 쓰기 전에 언어를 먼저 적는다. 이 값은 모델을 붙잡는 용도이고 아무 데도 저장하지 않는다. 엄격한 도구 스키마에서는 필드를 순서대로 채우므로 `properties`와 `required`의 맨 앞에 둔다(테스트가 이 순서를 지킨다).
- 다른 언어가 영어나 한국어로 끌려가지 않는지: 일본어 대본의 정리 4번과 후보 3번이 일본어, 스페인어 대본의 정리 4번이 스페인어였다.
- 다른 모델: Claude 묶음의 빠른 모델 `claude-haiku-5-5`(high)는 고친 뒤 세 가지 모두 영어 회의 3번, 한국어 회의 3번이 맞는 언어였다.
- 브리핑 조사 지시문(`MEETING_BRIEFING_RESEARCH_INSTRUCTION`)은 Task 워커가 읽으므로 도구 필드를 둘 수 없다. 언어 문장만 고쳤다("English ones get an English briefing, Korean ones a Korean briefing; never translate"). 읽지 못한 것을 적는 끝줄의 예시도 한국어 하나에서 영어와 한국어 둘로 바꿨다. **대리 측정이다**: 같은 지시문과 재료를 `task_report` 모양의 도구와 함께 한 번의 모델 호출로 물었다. 실제 Task 워커(Pi 에이전트의 시스템 프롬프트와 도구들) 안에서는 재지 않았다.
- 자료 읽기 지시문(`MEETING_MATERIAL_READ_INSTRUCTION`, "in the language the page is written in")은 같은 대리 측정에서 영어 페이지 6번이 모두 영어라 고치지 않았다.
- 실제 앱 확인(2026-11-28, 촬영 VM, 설정 모델 `gpt-6-luna` 그대로): 고치기 전 빌드는 `picky meeting-import`로 가져온 영어 대본의 정리가 스페인어였고("Se acordó la fecha de la sesión de fotos…"), 수정이 든 빌드는 같은 대본 3번이 모두 영어, 한국어 대본 1번이 한국어였다(요약, 정한 것, 할 일 제목 모두).
- 재지 않은 것: 가상 회의의 정리(같은 도구에 `feedback` 필드가 더 붙는다), 긴 대본, 다른 모델.
