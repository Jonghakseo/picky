# 아카이브한 Pickle로 메모리 정리 후보 만들기 (기획)

- 작성일: 2026-11-02 (KST)
- 상태: 구현함. 기획과 다르게 한 부분은 [7절](#7-구현-기록)에 있다
- 코드 조사 기준: Picky `4820851a7`, `@ryan_nookpi/pi-extension-vcc-ko` 0.2.0

현재 동작은 [memory-dreaming.md](memory-dreaming.md)에 있다. 이 문서는 아카이브 소스의 결정과 그 이유를 남긴다.

## 1. 왜 필요한가

메모리 자동 정리는 대화 압축(컴팩션)이 났을 때만 대기열에 근거가 쌓인다. 그래서 두 구간이 정리에 들어오지 않는다.

- 압축이 한 번도 나지 않을 만큼 짧게 끝난 Pickle. 거기서 말한 선호나 규칙은 영영 정리 근거가 되지 못한다.
- 압축이 난 Pickle이라도 마지막 압축 뒤에 이어진 대화.

아카이브는 사용자가 "이 작업은 끝났다"고 표시하는 동작이다. 아카이브하고 6시간이 지난 Pickle은, 실제로 압축하지 않고 vcc-ko 압축기로 요약만 만들어 정리 후보로 넣는다.

## 2. 결정 요약

| 항목 | 결정 |
|---|---|
| 대상 | 아카이브 상태로 6시간이 지난 Pickle. 메인 대화는 유휴 압축이 이미 있어 대상이 아니다 |
| 과거 아카이브 | 제외한다. 기능이 켜진 시각(`archiveSourceSince`) 이후에 아카이브한 Pickle만 본다. 앱에만 남았던 옛 보관을 데몬이 넘겨받으면(`adoptSessionArchive`) 넘겨받은 시각이 아카이브 시각이라 대상이 된다 |
| 요약 방식 | vcc-ko의 알고리즘 압축(LLM 호출 없음)을 Picky에 포함해서 쓴다. vcc-ko를 설치하지 않은 사용자도 같은 결과를 얻는다 |
| 세션 변경 | 하지 않는다. Pi 세션 파일을 읽기만 하고, 압축 엔트리를 쓰지 않으며, child 데몬을 깨우지 않는다 |
| 입력 구간 | 마지막 실제 압축 이후와 이미 처리한 구간 이후 중 늦은 쪽부터 끝까지. 이전 압축 요약은 넣지 않는다 |
| 너무 짧은 구간 | vcc가 압축을 거절하는 분량(live 메시지 2개 이하)이면 후보를 만들지 않는다 |
| 대기열 | 압축 후보와 아카이브 후보를 따로 두고 각각 최근 10개까지 남긴다 |
| 범위 | 기존과 같다. 프로젝트 Pickle은 그 프로젝트 메모리와 공통 메모리, 작업 폴더가 없으면 공통 메모리만 |

## 3. 동작

### 3.1 자격

primary 데몬이 기존 10분 주기(`tick`)에 함께 확인한다. 정리가 꺼져 있으면 확인하지 않는 것도 기존과 같다. 아래를 모두 만족하는 Pickle이 후보가 될 수 있다.

1. `archived === true`이고 `archivedAt`이 있다.
2. `archivedAt`이 `archiveSourceSince` 이후다.
3. `archivedAt`에서 6시간이 지났다.
4. `piSessionFilePath`가 있고 읽을 수 있다.

6시간 안에 다시 열면 자격이 없어진다. 다시 아카이브하면 `archivedAt`이 새로 찍히므로 그때부터 6시간을 다시 센다.

`archiveSourceSince`는 `MemoryDreaming/state.json`에 둔다.

- 새 버전이 처음 떴을 때 정리가 켜져 있으면 그 시각으로 정한다.
- 정리를 껐다가 다시 켜면 켠 시각으로 옮긴다. 꺼 둔 동안 아카이브한 Pickle은 나중에 켜도 읽지 않는다.

압축 후보는 꺼 둔 동안 난 압축도 다시 켜면 들어온다(기존 `compactionCursor` 동작). 두 소스가 이 점에서 다르다는 것은 의도한 결정이다. 아카이브 후보까지 거슬러 읽으면 꺼 둔 사람의 대화를 한꺼번에 몰아 읽게 된다.

### 3.2 입력 구간

Pi 세션 파일(JSONL)의 현재 브랜치를 읽고, 시작점은 아래 둘 중 늦은 쪽이다.

- 마지막 실제 압축 엔트리의 `firstKeptEntryId`. 그 id가 브랜치에 없으면 압축 엔트리 바로 다음이다(vcc의 `collectLiveMessages`와 같은 규칙).
- 이 세션에서 이미 후보로 만든 마지막 엔트리 다음(`archiveCursors[sessionId]`). 그 엔트리가 현재 브랜치에 없으면(사용자가 되감은 경우) 이 기준은 쓰지 않는다.

이전 압축 요약은 이미 압축 후보로 정리에 들어갔으므로 vcc 입력에 넣지 않는다. 다시 열었다가 또 아카이브해도 새로 이어진 대화만 들어간다.

### 3.3 요약 생성

- vcc-ko의 요약 경로에서 keep 꼬리 없이 구간 전체를 요약한다(`keep:0`과 같다).
- 내장 규칙과 기본 설정만 쓴다. 사용자의 `~/.pi/agent/pi-vcc-ko-config.json`은 읽지도 만들지도 않는다. 설치 여부나 개인 규칙에 따라 정리 근거가 달라지지 않게 하려는 것이다.
- 결과는 압축 요약과 똑같이 `redactSecrets`로 가리고 12,000자(`SUMMARY_MAX_CHARS`)에서 자른다.

live 메시지가 2개 이하면 vcc의 `buildOwnCut`이 `too_few_live_messages`로 압축을 거절하는 분량이다. 이때는 후보를 만들지 않고 처리 위치(`archiveCursors`)도 옮기지 않는다. 다시 열어 대화를 이어 가면 그 짧은 구간도 다음 후보에 함께 들어간다.

### 3.4 후보와 대기열

후보 하나에 담는 것:

| 필드 | 값 |
|---|---|
| `id` | `<sessionId>:archive:<마지막 엔트리 id>` |
| `kind` | `archive` (기존 압축 후보는 `compaction`) |
| `at` | 구간 마지막 엔트리의 시각. 정렬과 `laterWins` 판단에 쓴다 |
| `summary`, `sessionTitle`, `cwd` | 압축 후보와 같다 |
| `projectId`, `docRoot` | 3.5에서 미리 정한 값 |

- 후보는 `pendingArchives`에 넣는다. 압축 후보의 `pendingCompactions`와 따로 최근 10개까지 남긴다. 아카이브는 압축보다 훨씬 자주 일어나므로, 같은 대기열이면 진짜 압축 요약이 밀려난다.
- 대기열 진입은 시각 커서가 아니라 세션별 처리 위치로 막는다. 압축 후보처럼 `at > cursor`로 거르면, 6시간을 기다리는 동안 다른 압축이 커서를 앞질러 아카이브 후보가 조용히 버려진다.
- 후보를 대기열에 넣는 순간 `archiveCursors`를 옮긴다. 요약 텍스트는 대기열에 저장되므로 세션이 보관 기간을 넘겨 지워져도 영향이 없다.
- 넘쳐서 버린 후보는 개수를 로그에 남긴다.

정리 실행은 두 대기열을 함께 읽는다.

- 자동 실행 조건의 "대기열이 비어 있지 않음"은 둘 중 하나라도 차 있으면 된다. 유휴 30분, 간격 6시간, 검토 대기 시 미룸은 그대로다.
- 범위 묶음은 두 종류를 섞어서 만든다. 묶음 순서와 `laterWins`는 `at` 기준이다.
- 실패한 묶음의 후보는 종류와 상관없이 각자의 대기열에 남는다.
- 두 대기열이 다 차면 한 번에 요약 20개를 읽는다. 모델 한도에서 잘리면 절반씩 나눠 다시 부르는 기존 처리가 그대로 적용된다.

### 3.5 프로젝트와 문서 폴더

worktree Pickle은 6시간 뒤에 작업 폴더가 지워져 있을 수 있다. 그러면 `memoryProjectIdOfCwd`가 경로 해시(`local-xxxx`)로 떨어져 엉뚱한 프로젝트로 묶인다.

- 아카이브를 처음 본 `tick`(보통 아카이브 후 10분 안)에 `projectId`와 문서 루트를 계산해 `state.json`에 둔다. 6시간 뒤 후보를 만들 때 이 값을 쓴다.
- 그때도 폴더가 없으면 후보를 공통 메모리 범위로만 보내고, 문서 확인은 `~/.pi/agent`만 읽는다.

## 4. 바뀌지 않는 것

- 검토 원칙, 자동 적용 조건(비밀값, 완전 중복, 25% 상한), 백업과 되돌리기.
- 프로토콜. 상태 이벤트의 `sessionCount`에는 아카이브 후보의 세션도 센다.
- Hub 메모리 화면의 토글과 상태 줄 구성. 대기 줄의 문구만 7절처럼 바꿨다.

## 5. 구현 위치

| 부분 | 위치 |
|---|---|
| vcc 압축 코어 | `agentd/src/runtime/vcc/`. 요약, 추출, 정규화, 노이즈 제거, 순위 부분만 가져온다. 훅, 명령, `session_recall`, 설정 파일 생성은 가져오지 않는다. 출처와 따라가는 절차는 `PROVENANCE.md`에 쓴다(`runtime/task/`와 같은 방식). `@earendil-works/pi-ai` 타입을 쓰므로 `runtime/` 아래에 둔다 |
| 세션 파일 읽기와 구간 자르기 | `runtime/vcc/archive-summary.ts`. feature는 같은 모양의 타입을 따로 선언하고(`archive-sources.ts`), `bootstrap.ts`가 둘을 잇는다 |
| 아카이브 소스 | `agentd/src/features/memory-dreaming/archive-sources.ts` |
| 대기열과 상태 | `cleanup-plan.ts`, `dreaming-store.ts` (`pendingArchives`, `archiveCursors`, `archiveSourceSince`, 미리 계산한 프로젝트) |

검증은 `dreaming-service.test.ts` 수준에서 가짜 세션 파일로 한다. 확인할 결과:

- 6시간 전에는 후보가 생기지 않고, 지나면 한 번만 생긴다.
- `archiveSourceSince` 이전 아카이브와 꺼 둔 동안의 아카이브는 들어오지 않는다.
- 다시 열고 다시 아카이브하면 새 구간만 들어온다.
- 거절 분량은 후보가 되지 않고, 이어진 대화와 합쳐진다.
- 아카이브 후보가 넘쳐도 압축 후보가 남는다.
- 세션 파일이 바뀌지 않는다.

## 6. 알려진 한계

- 아카이브하지 않고 독에 둔 채 끝난 Pickle은 여전히 압축이 나야 들어온다.
- `piSessionFilePath`가 없는 세션(오래된 세션, mock runtime)은 건너뛴다.
- vcc는 정해진 패턴으로 문장을 뽑는 추출형 압축기라, 패턴에 맞지 않게 말한 선호는 요약에서 빠질 수 있다.
- 하루에 아카이브가 10개를 넘고 그사이 정리가 돌지 않으면 오래된 후보부터 버려진다.

## 7. 구현 기록

- 후보 id는 `<sessionId>:archive:<엔트리 id>`로 세션 id를 앞에 둔다. 정리 결과의 "검토한 대화 수"가 id 앞부분으로 세션을 세기 때문이다.
- Hub 대기 줄이 압축만 세던 "대화 압축 N개"를 두 대기열을 합친 "대화 N개"(`hub.memory.dreaming.status.pending.conversations`)로 바꿨다. 프로토콜 필드 이름 `pendingCompactions`는 호환을 위해 그대로 두고 뜻만 넓혔다.
- 시스템 프롬프트에 두 종류의 요약을 설명하는 문장을 더하고, 아카이브 요약 제목에 `archived conversation`을 붙였다. 프롬프트의 요약 절 이름은 `Conversation summaries`다.
- 복사한 vcc 코드는 원본과 diff하기 쉽도록 서식을 그대로 두고, `agentd/.oxlintrc.json`에서 `runtime/vcc/core`, `runtime/vcc/extract`만 복잡도와 함수 길이 규칙을 끈다.
- Pickle 목록을 읽지 못한 확인에서는 아카이브 상태를 바꾸지 않는다. 빈 목록으로 보면 모든 커서를 지우게 되기 때문이다.
- 세션 파일은 `SessionManager.open` 대신 Pi의 `parseSessionEntries`와 `migrateSessionEntries`로 읽는다. `open`은 오래된 형식을 마이그레이션하면서 파일을 다시 쓴다.
- 검증: `runtime/vcc/archive-summary.test.ts`(구간 규칙, 버린 브랜치, 거절 분량, 파일 불변)와 `features/memory-dreaming/dreaming-archives.test.ts`(5절의 결과 6개)를 실제 JSONL 세션 파일로 돌린다. 실제 아카이브 세션 하나(약 600KB)는 18ms에 요약됐다.
