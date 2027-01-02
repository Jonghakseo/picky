/**
 * Fixtures for `?demo=1` and for the conversation UI's render gallery.
 *
 * One fixture per state the room UI has to get right: streaming tools, each
 * question method, artifacts and changed files, an error, a queue, a scheduled
 * message, a long markdown answer, a tool image, a subagent run, a background
 * task, and the main conversation. They are plain data, so a gallery can render
 * them without a gateway.
 */
import type {
  PickyAgentSession,
  PickyExtensionUiRequest,
  PickySessionMessage,
  PickyToolActivity,
} from "../../../src/protocol";
import type { RemoteDockGroup, RemoteFolders, RemoteMacState, RemoteMainState, RemoteRoom } from "../../../src/remote/protocol";

/**
 * The demo's clock: the moment the demo first opened in this tab. Every fixture time counts back from it, so the times
 * the phone works out on its own clock ("2분 전", a running Pickle's elapsed 2:00) read the same in every screenshot.
 * A reload in the same tab keeps it, as a real Mac keeps its messages' times: a copy the phone saved before the reload
 * still matches what the demo Mac holds.
 */
export const DEMO_NOW = demoOpenedAt();

function demoOpenedAt(): Date {
  const key = "picky-demo-opened-at";
  try {
    const kept = Number(globalThis.sessionStorage?.getItem(key));
    if (kept > 0) return new Date(kept);
    const now = Date.now();
    globalThis.sessionStorage?.setItem(key, String(now));
    return new Date(now);
  } catch {
    return new Date();
  }
}

function at(minutesAgo: number): string {
  return new Date(DEMO_NOW.getTime() - minutesAgo * 60_000).toISOString();
}

function message(partial: Partial<PickySessionMessage> & Pick<PickySessionMessage, "id" | "kind">): PickySessionMessage {
  return { createdAt: at(30), ...partial };
}

function tool(partial: Partial<PickyToolActivity> & Pick<PickyToolActivity, "toolCallId" | "name" | "status">): PickyToolActivity {
  return { startedAt: at(3), ...partial };
}

function session(
  partial: Partial<PickyAgentSession> & Pick<PickyAgentSession, "id" | "title" | "status">,
): PickyAgentSession {
  return {
    cwd: "/Users/you/Pickles/picky",
    createdAt: at(90),
    updatedAt: at(5),
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
    revision: 1,
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...partial,
  };
}

const longAnswer = `점검을 마쳤어요. 보관 플로우에서 바뀐 것은 세 군데예요.

1. 보관 버튼이 카드가 아니라 Dock 아이콘에 붙어요.
2. 보관 직후 5초 안에는 되돌리기가 뜹니다.
3. 보관한 피클은 목록 맨 아래 보관함으로 갑니다.

| 경로 | 이전 | 지금 |
|---|---|---|
| HUD 카드 | 메뉴 > 보관 | 그대로 |
| Dock | 없음 | 길게 눌러 보관 |
| 폰 | 없음 | 방 목록 맨 아래 |

핵심 코드는 이렇게 생겼어요.

\`\`\`swift
func archive(_ sessionID: String) {
    store.archive(sessionID, at: .now)
    undoWindow.start(for: sessionID, seconds: 5)
}
\`\`\`

자세한 규칙은 [docs/archive-flow.md](docs/archive-flow.md)와 [HUD 소스](Picky/HUD/Archive/PickyArchiveListView.swift)에 적어 뒀어요.`;

const runningSession = session({
  id: "s-archive",
  title: "보관 플로우 회귀 점검",
  status: "running",
  updatedAt: at(2),
  lastSummary: "PickySessionStoreTests 142건 실행 중",
  thinkingPreview: "보관 해제 경로의 테스트가 비어 있는지 보는 중",
  activitySummary: { read: 18, bash: 6, edit: 4, write: 1, thinking: 9, other: 2, subagent: 1 },
  contextUsage: { tokens: 48_200, contextWindow: 200_000, percent: 24 },
  currentAssistantRun: { model: "claude-sonnet-4-6", thinkingLevel: "medium" },
  tools: [
    tool({ toolCallId: "t1", name: "read", status: "succeeded", preview: "Picky/HUD/Archive/PickyArchiveListView.swift", endedAt: at(3) }),
    tool({ toolCallId: "t2", name: "bash", status: "running", preview: "xcodebuild test -only-testing:PickyTests/PickySessionStoreTests", argsPreview: "xcodebuild test" }),
  ],
  subagentRuns: [
    {
      runId: 1,
      agent: "searcher",
      task: "보관 관련 테스트 커버리지 찾기",
      status: "running",
      startedAt: at(4),
      elapsedMs: 232_000,
      lastActivity: { toolName: "grep", toolCallCount: 12, lastLine: "PickyTests/PickyArchiveTests.swift" },
    },
  ],
  todoState: {
    updatedAt: at(3),
    tasks: [
      { id: "1", content: "보관 경로 정리", status: "completed" },
      { id: "2", content: "회귀 테스트 실행", status: "in_progress", activeForm: "회귀 테스트 실행 중" },
      { id: "3", content: "결과 요약", status: "pending" },
    ],
  },
  messages: [
    message({ id: "m1", kind: "user_text", text: "보관 플로우 바뀐 데 있는지 회귀로 확인해 줘", createdAt: at(40), originatedBy: "user" }),
    message({ id: "m2", kind: "agent_text", text: longAnswer, createdAt: at(32), assistantRun: { model: "claude-sonnet-4-6", thinkingLevel: "medium" } }),
    message({ id: "m3", kind: "user_text", text: "테스트도 돌려 줘", createdAt: at(6), originatedBy: "user" }),
    message({
      id: "m4",
      kind: "subagent_invocation",
      createdAt: at(4),
      subagentInvocation: { invocationId: "inv-1", action: "run", planned: [{ agent: "searcher", task: "보관 관련 테스트 커버리지 찾기" }] },
    }),
  ],
  logs: ["$ xcodebuild test -only-testing:PickyTests/PickySessionStoreTests", "Test Suite 'PickySessionStoreTests' started"],
});

const toolImageSession = session({
  id: "s-pipeline",
  title: "로그 수집 파이프라인",
  status: "running",
  fastModeSupported: true,
  updatedAt: at(8),
  lastSummary: "수집기 두 대를 백그라운드로 돌리는 중",
  activitySummary: { read: 7, bash: 11, edit: 2, write: 0, thinking: 4, other: 1 },
  // The agent already answered; only the two background commands keep it running.
  agentCycle: { cycleId: "cycle-7", runtimeInstanceId: "rt-1", phase: "idle", controlGeneration: 1 },
  asyncTasks: [backgroundTask("bg-1", "로그 수집기 재색인", 20), backgroundTask("bg-2", "지표 백필", 12)],
  completionTickets: [],
  asyncWorkSummary: {
    tracking: "ready",
    activeRootCount: 2,
    pendingCompletionCount: 0,
    uncertainExecutionCount: 0,
    attentionCount: 0,
    workRevision: 7,
    canReleaseRuntime: false,
  },
  tools: [tool({ toolCallId: "t9", name: "read", status: "succeeded", preview: "build/render-gallery/read-image/tool-image-landscape.png", endedAt: at(9) })],
  messages: [
    message({
      id: "p1",
      kind: "user_text",
      text: "수집기 대시보드 스크린샷 좀 봐 줘",
      createdAt: at(12),
      originatedBy: "user",
      attachedImagesCount: 1,
      screenContext: {
        screenshots: [{ path: "/var/folders/xy/T/Picky/Screenshots/ctx-demo/shot-1.png", isCursorScreen: true, widthInPixels: 1120, heightInPixels: 700 }],
        appName: "Google Chrome",
        windowTitle: "Collector dashboard",
        url: "https://grafana.example.com/d/collector",
        selectedText: "수집기 지연이 5분을 넘으면 경고가 울리지만, 재시도 큐가 비어 있을 때는 경고를 끄고 대시보드 상단 배너에 마지막 성공 시각만 남기도록 바뀌었습니다. 이 동작은 다음 배포부터 적용됩니다.",
        capturedAt: at(12),
      },
    }),
    message({
      id: "p2",
      kind: "system",
      createdAt: at(9),
      text: "tool-image-landscape.png",
      toolImage: { toolCallId: "t9", toolName: "read", path: "/Users/you/Pickles/picky/build/render-gallery/read-image/tool-image-landscape.png", mimeType: "image/png" },
    }),
    // Background bookkeeping the Mac keeps in its task footer. Both arrive as
    // one very long unbroken line, which is exactly what used to stretch the
    // transcript; the room must drop them.
    message({
      id: "p-sub",
      kind: "system",
      createdAt: at(11),
      customType: "subagent-tool",
      text: "[subagent:worker#67] completed Prompt: Read /Users/you/Pickles/picky/tmp/picky-remote/build/spec-web-room.md and follow it exactly, then report what changed.",
    }),
    message({
      id: "p-async",
      kind: "system",
      createdAt: at(10),
      customType: "bash-async-completion",
      text: "[bash_async b06b1f2c-5d41-4a77-9b0e-6c2f8a1d3e44] /Users/you/Pickles/picky/scripts/collect-metrics.sh --since=2026-10-01T00:00:00Z --until=2026-10-05T00:00:00Z exited 0",
    }),
    message({
      id: "p-notify",
      kind: "system",
      createdAt: at(7),
      notifyType: "warning",
      text: "지표 백필 설정이 기본값으로 돌아갔어요. /Users/you/Library/Application Support/Picky/metrics/backfill-profile-2026-10-05-default.json 을 확인해 주세요. 되돌리려면 같은 폴더의 backfill-profile-2026-09-28-tuned.json 을 다시 지정하면 돼요. 다음 수집부터 적용돼요.",
    }),
    message({
      id: "p-custom",
      kind: "system",
      createdAt: at(6),
      customType: "bash-async-status",
      text: [
        "job 1 · reindex · done (3m 12s)",
        "  scanned 1,284,003 rows",
        "  wrote 41 segments",
        "",
        "job 2 · backfill · running (12m)",
        "  lag 18s",
        "  retries 2",
        "",
        "job 3 · verify · queued",
      ].join("\n"),
    }),
    message({
      id: "p-compact",
      kind: "system",
      createdAt: at(5),
      presentation: { code: "sessionCompacted" },
      text: "Session compacted",
      compaction: {
        tokensBefore: 128_000,
        tokensAfter: 21_400,
        summary: "수집기 재색인은 끝났고, 백필은 지표 테이블을 나눠 돌리는 중이에요. 다음 차례는 검증 단계예요.",
      },
    }),
    message({ id: "p3", kind: "agent_text", text: "두 수집기 모두 지연이 20초 아래로 내려왔어요. 백필은 계속 돌고 있어요.", createdAt: at(8) }),
  ],
});

/** One running root task, owned by the session the fixture belongs to. */
function backgroundTask(taskId: string, title: string, minutesAgo: number): NonNullable<PickyAgentSession["asyncTasks"]>[number] {
  return {
    sessionId: "s-pipeline",
    piSessionId: "pi-s-pipeline",
    runtimeInstanceId: "rt-1",
    providerId: "pi.async-tasks",
    providerInstanceId: "pi-1",
    taskId,
    rootTaskId: taskId,
    kind: "bash",
    title,
    execution: "running",
    presence: "active",
    registration: "spawned",
    providerRevision: 3,
    controlGeneration: 1,
    createdAt: at(minutesAgo),
    updatedAt: at(1),
    details: { startedAt: at(minutesAgo - 1) },
  };
}

function question(partial: Partial<PickyExtensionUiRequest> & Pick<PickyExtensionUiRequest, "id" | "sessionId" | "method">): PickyExtensionUiRequest {
  return { createdAt: at(1), ...partial };
}

const askQuestionSession = session({
  id: "s-webhook",
  title: "결제 웹훅 재시도 설계",
  status: "waiting_for_input",
  updatedAt: at(33),
  lastSummary: "재시도 간격을 지수형으로 둘까요?",
  activitySummary: { read: 12, bash: 1, edit: 0, write: 0, thinking: 6, other: 0 },
  pendingExtensionUiRequest: question({
    id: "q-ask",
    sessionId: "s-webhook",
    method: "askUserQuestion",
    title: "재시도 정책",
    questions: [
      {
        id: "interval",
        type: "radio",
        prompt: "재시도 간격을 어떻게 둘까요?",
        options: [
          { value: "exp", label: "지수 백오프", description: "1초에서 시작해 최대 10분" },
          { value: "fixed", label: "고정 30초", description: "운영이 예측하기 쉬워요" },
        ],
        required: true,
        allowOther: true,
      },
      {
        id: "alerts",
        type: "checkbox",
        prompt: "어디로 알릴까요?",
        options: [
          { value: "slack", label: "Slack" },
          { value: "email", label: "이메일" },
          { value: "none", label: "알리지 않기" },
        ],
        default: ["slack"],
      },
      {
        id: "note",
        type: "text",
        prompt: "덧붙일 조건이 있나요?",
        placeholder: "예: 결제 실패만 재시도",
      },
    ],
  }),
  messages: [
    message({ id: "w1", kind: "user_text", text: "결제 웹훅 재시도 설계해 줘", createdAt: at(45), originatedBy: "user" }),
    message({ id: "w2", kind: "agent_text", text: "두 가지로 좁혔어요. 어느 쪽이 좋을지 골라 주세요.", createdAt: at(34) }),
    message({ id: "w3", kind: "agent_question", createdAt: at(33), question: question({ id: "q-ask", sessionId: "s-webhook", method: "askUserQuestion", title: "재시도 정책" }) }),
  ],
});

const confirmSession = session({
  id: "s-deploy",
  title: "스테이징 배포",
  status: "waiting_for_input",
  updatedAt: at(50),
  lastSummary: "스테이징에 배포할까요?",
  pendingExtensionUiRequest: question({
    id: "q-confirm",
    sessionId: "s-deploy",
    method: "confirm",
    title: "스테이징에 배포할까요?",
    prompt: "변경 12건이 올라가요. 되돌리려면 이전 태그로 다시 배포해야 해요.",
  }),
  messages: [
    message({ id: "d1", kind: "user_text", text: "스테이징 배포 준비해 줘", createdAt: at(58), originatedBy: "user" }),
    message({ id: "d2", kind: "agent_question", createdAt: at(50), question: question({ id: "q-confirm", sessionId: "s-deploy", method: "confirm", title: "스테이징에 배포할까요?" }) }),
  ],
});

const inputSession = session({
  id: "s-keys",
  title: "API 키 회전",
  status: "waiting_for_input",
  updatedAt: at(70),
  lastSummary: "새 키 이름을 알려 주세요",
  pendingExtensionUiRequest: question({
    id: "q-input",
    sessionId: "s-keys",
    method: "input",
    title: "새 키 이름",
    prompt: "회전한 키를 어떤 이름으로 저장할까요?",
    text: "PAYMENTS_WEBHOOK_2026Q4",
  }),
  messages: [
    message({ id: "k1", kind: "user_text", text: "결제 API 키 회전해 줘", createdAt: at(75), originatedBy: "user" }),
    message({ id: "k2", kind: "agent_question", createdAt: at(70), question: question({ id: "q-input", sessionId: "s-keys", method: "input", title: "새 키 이름" }) }),
  ],
});

const selectSession = session({
  id: "s-models",
  title: "모델 비교",
  status: "waiting_for_input",
  updatedAt: at(80),
  lastSummary: "어떤 모델로 돌릴까요?",
  pendingExtensionUiRequest: question({
    id: "q-select",
    sessionId: "s-models",
    method: "select",
    title: "어떤 모델로 돌릴까요?",
    options: ["claude-sonnet-4-6", "gpt-5-codex", "gemini-3-pro"],
  }),
  messages: [
    message({ id: "ms1", kind: "user_text", text: "세 모델로 같은 과제를 돌려서 비교해 줘", createdAt: at(85), originatedBy: "user" }),
    message({ id: "ms2", kind: "agent_question", createdAt: at(80), question: question({ id: "q-select", sessionId: "s-models", method: "select", title: "어떤 모델로 돌릴까요?" }) }),
  ],
});

const editorSession = session({
  id: "s-notes",
  title: "회고 메모 다듬기",
  status: "waiting_for_input",
  updatedAt: at(64),
  lastSummary: "초안을 고쳐 주세요",
  pendingExtensionUiRequest: question({
    id: "q-editor",
    sessionId: "s-notes",
    method: "editor",
    title: "회고 초안",
    prompt: "고칠 부분을 바로 적어 주세요.",
    text: "이번 주에는 원격 접속 설계를 마쳤다.",
  }),
  messages: [
    message({ id: "n1", kind: "user_text", text: "이번 주 회고 초안 써 줘", createdAt: at(68), originatedBy: "user" }),
    message({ id: "n2", kind: "agent_question", createdAt: at(64), question: question({ id: "q-editor", sessionId: "s-notes", method: "editor", title: "회고 초안" }) }),
  ],
});

/** Two short options: the layout policy keeps these on one row beside Cancel. */
const selectInlineSession = session({
  id: "s-flags",
  title: "기능 플래그 정리",
  status: "waiting_for_input",
  updatedAt: at(78),
  lastSummary: "지금 켤까요?",
  pendingExtensionUiRequest: question({
    id: "q-flag",
    sessionId: "s-flags",
    method: "select",
    title: "새 플래그를 지금 켤까요?",
    options: ["켜기", "나중에"],
  }),
  messages: [
    message({ id: "fl1", kind: "user_text", text: "쓰지 않는 기능 플래그 정리해 줘", createdAt: at(82), originatedBy: "user" }),
    message({ id: "fl2", kind: "agent_question", createdAt: at(78), question: question({ id: "q-flag", sessionId: "s-flags", method: "select", title: "새 플래그를 지금 켤까요?" }) }),
  ],
});

const completedSession = session({
  id: "s-release",
  title: "릴리즈 노트 초안",
  status: "completed",
  updatedAt: at(111),
  lastSummary: "0.9.3-beta.2 변경 12건 정리",
  finalAnswer: "변경 12건을 세 묶음으로 정리했어요. 보고서에 전체 목록이 있어요.",
  activitySummary: { read: 24, bash: 3, edit: 6, write: 2, thinking: 7, other: 1 },
  artifacts: [
    { id: "a-report", kind: "report", title: "릴리즈 노트 초안", path: "/Users/you/Pickles/picky/build/reports/release-0.9.3-beta.2.md", updatedAt: at(111) },
    { id: "a-pr", kind: "pr", title: "릴리즈 노트 PR", url: "https://github.com/jonghakseo/picky/pull/412", updatedAt: at(112) },
    { id: "a-notion", kind: "notion", title: "릴리즈 체크리스트", url: "https://www.notion.so/Release-checklist-9f2c", updatedAt: at(113) },
  ],
  changedFiles: [
    { path: "docs/release-notes.md", status: "modified", summary: "+48 -2" },
    { path: "CHANGELOG.md", status: "modified", summary: "+12 -0" },
  ],
  messages: [
    message({ id: "r1", kind: "user_text", text: "0.9.3-beta.2 릴리즈 노트 초안 만들어 줘", createdAt: at(130), originatedBy: "user" }),
    // Answered: the form stays on screen locked, last question first.
    message({
      id: "r1b",
      kind: "agent_question",
      createdAt: at(128),
      question: question({
        id: "q-release-scope",
        sessionId: "s-release",
        method: "askUserQuestion",
        title: "릴리즈 범위를 정해 주세요",
        questions: [
          {
            id: "version",
            type: "radio",
            label: "버전",
            prompt: "어떤 버전으로 낼까요?",
            options: [
              { value: "beta", label: "0.9.3-beta.2" },
              { value: "stable", label: "0.9.3" },
            ],
            required: true,
          },
          {
            id: "notes",
            type: "checkbox",
            label: "노트",
            prompt: "릴리즈 노트에 넣을 항목",
            options: [
              { value: "hud", label: "HUD 렉 수정" },
              { value: "timing", label: "보낼 시점 메뉴" },
              { value: "table", label: "표 렌더링 지원" },
            ],
          },
          { id: "notice", type: "text", label: "공지", prompt: "공지는 어떻게 할까요?" },
        ],
      }),
      answerRows: [
        { label: "버전", value: "0.9.3-beta.2" },
        { label: "노트", value: "HUD 렉 수정, 보낼 시점 메뉴, 표 렌더링 지원 문구" },
        { label: "공지", value: "알파 테스터에게 먼저 공지하고 금요일에 정식 배포" },
      ],
      // The submitted picks keep the answered form on screen, locked.
      answerValues: { version: "beta", notes: ["hud", "timing", "표 렌더링 지원 문구"], notice: "알파 테스터에게 먼저 공지하고 금요일에 정식 배포" },
    }),
    message({ id: "r2", kind: "agent_text", text: "변경 12건을 기능, 수정, 내부 정리로 나눴어요. 보고서는 [release-0.9.3-beta.2.md](build/reports/release-0.9.3-beta.2.md)에 있어요.", createdAt: at(111) }),
    message({ id: "r3", kind: "agent_activity", createdAt: at(111), activitySnapshot: { read: 9, bash: 4, edit: 0, write: 1, thinking: 0, other: 0, todo: 0, subagent: 0 } }),
  ],
});

const failedSession = session({
  id: "s-queue-migration",
  title: "알림 큐 마이그레이션",
  status: "failed",
  updatedAt: at(196),
  lastSummary: "pnpm build 종료 코드 1",
  lastRequest: { source: "followUp", text: "알림 큐를 새 스키마로 옮겨 줘" },
  messages: [
    message({ id: "f0a", kind: "user_text", text: "/skill:unslop 이 릴리즈 노트 문단을 다듬어 줘", createdAt: at(260), originatedBy: "user" }),
    message({
      id: "f0b",
      kind: "command_receipt",
      text: "/deploy staging",
      createdAt: at(255),
      commandReceipt: { command: "/deploy staging", status: "failed", detail: "unknown command" },
    }),
    message({ id: "f0c", kind: "user_text", text: "어제 회의에서 나온 결정부터 정리해 줘\npicky://meeting/m-0924?t=12:30\npicky://inbox/01J9X", createdAt: at(250), originatedBy: "user" }),
    message({ id: "f0d", kind: "user_text", text: "picky://hub/integrations", createdAt: at(248), originatedBy: "main_agent" }),
    message({
      id: "f0e",
      kind: "user_text",
      text: "Pull request #6296 has new activity. Review the comments and CI results and address them.",
      createdAt: at(245),
      githubActivity: { repo: "orbitlab/picky", number: 6296, url: "https://github.com/orbitlab/picky/pull/6296", trigger: "user", reviews: 2, ciFailed: {} },
    }),
    message({ id: "f0f", kind: "system", text: "Cancelled by user", createdAt: at(240), presentation: { code: "sessionCancelledByUser" } }),
    message({ id: "f1", kind: "user_text", text: "알림 큐를 새 스키마로 옮겨 줘", createdAt: at(230), originatedBy: "user" }),
    message({
      id: "f2",
      kind: "agent_error",
      createdAt: at(196),
      errorMessage: "pnpm build가 종료 코드 1로 끝났어요. src/queue/migrate.ts:42에서 타입이 맞지 않아요.",
      errorContext: "pnpm --dir agentd run build",
    }),
  ],
  logs: ["$ pnpm --dir agentd run build", "src/queue/migrate.ts(42,18): error TS2345"],
});

const queuedSession = session({
  id: "s-docs",
  title: "문서 링크 점검",
  status: "queued",
  updatedAt: at(240),
  lastSummary: "앞 작업이 끝나면 이어서 해요",
  queuedSteers: [{ id: "qs1", text: "링크 검사에 외부 도메인도 포함해 줘", displayText: "링크 검사에 외부 도메인도 포함해 줘", enqueuedAt: at(239) }],
  // One waiting message of each kind with the images it will send: a held one and a follow-up with screenshots, a timed one with an attached file.
  heldInputs: [{
    id: "qh1", kind: "steering", text: "이 두 화면의 링크부터 봐 줘", enqueuedAt: at(240), heldAt: at(239), attachedImagesCount: 2,
    screenContext: { screenshots: [{ path: "/var/folders/xy/T/Picky/Screenshots/ctx-held/shot-1.png", isCursorScreen: true, widthInPixels: 1120, heightInPixels: 700 }, { path: "/var/folders/xy/T/Picky/Screenshots/ctx-held/shot-2.png", widthInPixels: 1120, heightInPixels: 700 }], appName: "Safari", capturedAt: at(240) },
  }],
  queuedFollowUps: [{
    id: "qf1", text: "결과를 표로 정리해 줘", displayText: "결과를 표로 정리해 줘", enqueuedAt: at(238), attachedImagesCount: 1,
    screenContext: { screenshots: [{ path: "/var/folders/xy/T/Picky/Screenshots/ctx-queued/shot-1.png", isCursorScreen: true, widthInPixels: 1120, heightInPixels: 700 }], appName: "Google Chrome", windowTitle: "문서 링크 점검", capturedAt: at(238) },
  }],
  scheduledMessages: [{ id: "sm1", text: "오늘 바뀐 문서만 다시 확인해 줘\n/Users/you/Desktop/changed-docs.png", dueAt: new Date(DEMO_NOW.getTime() + 90 * 60_000).toISOString(), createdAt: at(200) }],
  messages: [message({ id: "dc1", kind: "user_text", text: "docs 전체 링크 점검해 줘", createdAt: at(241), originatedBy: "user" })],
});

const cancelledSession = session({
  id: "s-perf",
  title: "HUD 렉 프로파일링",
  status: "cancelled",
  updatedAt: at(1_500),
  lastSummary: "사용자가 중지했어요",
  archived: true,
  archivedAt: at(1_400),
  messages: [message({ id: "pf1", kind: "user_text", text: "HUD 렉 원인 프로파일링해 줘", createdAt: at(1_510), originatedBy: "user" })],
});

const archivedCompleted = session({
  id: "s-i18n",
  title: "문구 카탈로그 정리",
  status: "completed",
  updatedAt: at(2_900),
  lastSummary: "중복 키 18개 합침",
  archived: true,
  archivedAt: at(2_800),
  messages: [
    message({ id: "i1", kind: "agent_text", text: "중복 키 18개를 합치고 사용되지 않는 키 6개를 지웠어요.", createdAt: at(2_910) }),
    // A Gantt chart is not a kind the phone draws, so its source shows as a framed code block.
    message({
      id: "i2",
      kind: "agent_text",
      text: "남은 작업 일정은 이래요.\n\n\`\`\`mermaid\ngantt\n  title 문구 정리\n  section 화면\n  HUD : a1, 2026-12-01, 3d\n  Hub : a2, after a1, 2d\n\`\`\`",
      createdAt: at(2_900),
    }),
  ],
});

export const demoSessions: PickyAgentSession[] = [
  runningSession,
  askQuestionSession,
  completedSession,
  toolImageSession,
  confirmSession,
  inputSession,
  selectSession,
  selectInlineSession,
  editorSession,
  failedSession,
  queuedSession,
  cancelledSession,
  archivedCompleted,
];

export const demoGroups: RemoteDockGroup[] = [
  { id: "g-product", name: "제품", color: "teal" },
  { id: "g-lab", name: "실험", color: "amber" },
];

const groupMembership: Record<string, string[]> = {
  "s-archive": ["g-product"],
  "s-release": ["g-product"],
  "s-webhook": ["g-lab"],
  "s-pipeline": ["g-lab"],
};

export const demoFolders: RemoteFolders = {
  pinned: ["/Users/you/Pickles/picky", "/Users/you/Pickles/orbitlab-web"],
  // A Korean name with a space, and a path longer than a phone's row (its start is cut).
  recent: [
    "/Users/you/Pickles/picky-docs",
    "/Users/you/Pickles/agentd-sandbox",
    "/Users/you/Pickles/picky",
    "/Users/you/문서/회의 메모",
    "/Users/you/.worktrees/picky/remote-phone-test-findings/agentd",
  ],
  frequent: ["/Users/you/Pickles/agentd-sandbox"],
  // Git checkouts get the sheet's "Start in a New Worktree" button.
  repositories: ["/Users/you/Pickles/picky", "/Users/you/Pickles/agentd-sandbox"],
  pinnable: true,
};

export const demoMac: RemoteMacState = {
  connected: true,
  name: "MacBook Pro",
  appVersion: "0.9.3-beta.2",
  dictation: { available: true },
};

export const demoMain: RemoteMainState = {
  // Tasks and questions sit in the conversation where they started: a finished
  // Task, a question already handed to a Pickle, a Task that stopped on product
  // code with its question still waiting, and a Task still running.
  busy: false,
  tasks: [
    {
      id: "task-pricing",
      title: "노트 앱 가격 페이지 정리",
      status: "completed",
      tier: "fast",
      cwd: "/Users/you",
      readonly: true,
      createdAt: at(52),
      updatedAt: at(46),
      canStop: false,
      canResume: false,
      instructions: "노트 앱 세 개의 가격 페이지를 비교해 줘",
      report: { status: "success", summary: "세 앱의 요금제와 무료 한도를 표로 정리했어요.", artifacts: ["pricing-comparison.md"], verification: [], blockers: [] },
    },
    {
      id: "task-login-retry",
      title: "로그인 재시도 버그 확인",
      status: "blocked",
      tier: "powerful",
      cwd: "/Users/you/src/product",
      readonly: false,
      createdAt: at(20),
      updatedAt: at(15),
      canStop: false,
      canResume: false,
      instructions: "로그인이 두 번 재시도되는 원인을 찾아 줘",
      report: {
        status: "blocked",
        summary: "원인은 인증 클라이언트예요. 고치려면 제품 코드를 바꿔야 해요.",
        artifacts: [],
        verification: ["pnpm test auth (재현 확인)"],
        blockers: ["src/auth/client.ts의 제품 코드 수정이 필요해요"],
        escalation: "production_code",
      },
    },
    {
      id: "task-screenshots",
      title: "바탕화면 스크린샷 이름 정리",
      status: "running",
      tier: "balanced",
      cwd: "/Users/you/Desktop",
      readonly: false,
      createdAt: at(9),
      updatedAt: at(3),
      // The elapsed clock runs on the phone's own clock, so the anchor follows it too (the Cron runs below do the same).
      revisionStartedAt: new Date(Date.now() - 4 * 60_000 - 12_000).toISOString(),
      selection: { provider: "anthropic", model: "claude-sonnet-4-6", thinking: "medium" },
      canStop: true,
      canResume: false,
      instructions: "바탕화면 스크린샷 이름을 찍은 날짜로 바꿔 줘",
    },
  ],
  decisions: [
    {
      id: "decision-csv-export",
      state: "pickle",
      title: "청구 페이지에 CSV 내보내기 추가",
      question: "이 일은 피클로 맡길까요?",
      instructions: "청구 페이지에서 인보이스를 CSV로 내려받게 만들고 테스트까지 해 줘.",
      cwd: "/Users/you/src/product",
      createdAt: at(38),
      updatedAt: at(37),
      pickle: { state: "created", sessionId: "s-webhook" },
    },
    {
      id: "decision-login-fix",
      state: "pending",
      title: "인증 클라이언트 재시도 버그 수정",
      question: "인증 클라이언트 수정은 피클로 맡길까요?",
      instructions: "src/auth/client.ts의 재시도 로직을 고치고 회귀 테스트를 추가해 줘.",
      cwd: "/Users/you/src/product",
      createdAt: at(15),
      updatedAt: at(15),
    },
  ],
  messages: [
    { id: "mm1", role: "user", text: "노트 앱 세 개 가격 페이지 비교해 줘", createdAt: at(52) },
    { id: "mm2", role: "assistant", text: "가격 페이지를 모아서 표로 정리할게요.", createdAt: at(52) },
    { id: "mm3", role: "assistant", text: "세 앱의 요금제와 무료 한도를 표로 정리했어요. 가장 싼 건 B 앱 연간 요금제예요.", createdAt: at(46) },
    { id: "mm4", role: "user", text: "청구 페이지에 CSV 내보내기 추가해 줘", createdAt: at(38) },
    { id: "mm5", role: "assistant", text: "제품 코드를 바꾸는 일이라 먼저 여쭤볼게요.", createdAt: at(38) },
    { id: "mm6", role: "assistant", text: "CSV 내보내기는 피클에 맡겼어요. 진행 상황은 Picky 도크에서 볼 수 있어요.", createdAt: at(37) },
    { id: "mm7", role: "user", text: "로그인이 두 번 재시도되는 원인 찾아 줘", createdAt: at(20) },
    { id: "mm8", role: "assistant", text: "로그를 보고 원인을 찾아볼게요. 끝나면 알려 줄게요.", createdAt: at(20) },
    { id: "mm9", role: "assistant", text: "원인은 인증 클라이언트예요. 재시도 횟수를 두 번 세고 있어요. 고치려면 제품 코드를 바꿔야 해요.", createdAt: at(15) },
    { id: "mm10", role: "user", text: "바탕화면 스크린샷 이름을 찍은 날짜로 바꿔 줘", createdAt: at(9) },
    { id: "mm11", role: "assistant", text: "날짜순으로 이름을 바꿀게요. 끝나면 알려 줄게요.", createdAt: at(9) },
    { id: "mm12", role: "user", text: "오늘 오후 일정 알려 줘", createdAt: at(4) },
    { id: "mm13", role: "assistant", text: "오후 3시에 디자인 리뷰, 5시에 1:1이 있어요.", createdAt: at(4) },
    { id: "mm14", role: "user", text: "디자인 리뷰 자료 링크도 찾아 줘", createdAt: at(3) },
    { id: "mm15", role: "assistant", text: "캘린더 일정에 붙은 Figma 링크를 찾았어요. 리뷰 30분 전에 다시 알려 드릴까요?", createdAt: at(3) },
    { id: "mm16", role: "user", text: "응, 30분 전에 알려 줘", createdAt: at(2) },
    { id: "mm17", role: "assistant", text: "좋아요. 2시 30분에 알려 드릴게요.", createdAt: at(2) },
  ],
};

/** The statuses the gateway counts as background work on the main room. */
const ACTIVE_TASK_STATUSES = new Set(["queued", "evaluating", "running", "waiting", "stopping"]);

/** The room list the gateway would build from these projections plus the overlay. */
export function demoRooms(): RemoteRoom[] {
  const unread = new Set(["s-webhook", "s-release"]);
  // Session Cron runs the Mac app would send in `hub.overlay`. The phone hides
  // runs its own clock has passed, so these follow the real clock, not DEMO_NOW.
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const cronRuns: Record<string, RemoteRoom["cronRuns"]> = {
    "s-docs": [{ id: "docs-nightly", name: "docs-link-nightly", nextRunAt: inMinutes(8 * 60), schedule: "0 23 * * *" }],
    "s-pipeline": [{ id: "pipeline-redeploy", name: "pipeline-redeploy", nextRunAt: inMinutes(20 * 60), once: true }],
    "s-release": [{ id: "release-check", name: "release-check", nextRunAt: inMinutes(30) }],
  };
  const rooms: RemoteRoom[] = [
    {
      id: "main",
      kind: "main",
      title: "Picky",
      status: demoMain.busy ? "running" : "idle",
      preview: "좋아요. 2시 30분에 알려 드릴게요.",
      updatedAt: at(1),
      unread: false,
      pinned: true,
      archived: false,
      groupIds: [],
      pendingQuestion: demoMain.pendingQuestion !== undefined || demoMain.decisions.some((decision) => decision.state === "pending"),
      backgroundTasks: demoMain.tasks.filter((task) => ACTIVE_TASK_STATUSES.has(task.status)).length,
    },
  ];
  for (const held of demoSessions) {
    rooms.push({
      id: held.id,
      kind: "pickle",
      title: held.title,
      status: held.status,
      preview: held.lastSummary,
      updatedAt: held.updatedAt,
      unread: unread.has(held.id),
      pinned: held.pinned ?? false,
      archived: held.archived ?? false,
      groupIds: groupMembership[held.id] ?? [],
      cwd: held.cwd,
      pendingQuestion: held.pendingExtensionUiRequest !== undefined,
      backgroundTasks: held.asyncTasks?.filter((task) => task.execution === "running").length ?? 0,
      ...(held.todoState && held.todoState.tasks.length > 0
        ? { todo: { done: held.todoState.tasks.filter((task) => task.status === "completed").length, total: held.todoState.tasks.length } }
        : {}),
      ...(held.scheduledMessages?.[0] ? { nextScheduledMessageAt: held.scheduledMessages[0].dueAt } : {}),
      ...(cronRuns[held.id] ? { cronRuns: cronRuns[held.id] } : {}),
    });
  }
  return rooms;
}

/** Fresh copies: the demo transport mutates sessions as commands arrive. */
export function cloneDemoSessions(): Map<string, PickyAgentSession> {
  return new Map(demoSessions.map((held) => [held.id, structuredClone(held)]));
}
