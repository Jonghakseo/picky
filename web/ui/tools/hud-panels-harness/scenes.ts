/** What the harness shows: a turn with every kind of call, reports, notices, lists and the meeting card's phases. */
import type { PickyArtifact, PickySessionMessage, PickyToolActivity } from "@src/protocol";
import type { ArchivedPickle } from "../../src/hud-panels/components/Lists";
import type { MeetingAction, MeetingCardModel, MeetingLine, MeetingPhase } from "../../src/hud-panels/model/meeting";
import type { AlarmCard, HudToast, ServiceNotice, VaultNotice } from "../../src/hud-panels/model/notices";
import type { ReportDocument } from "../../src/hud-panels/model/report";
import type { ToolDetailPage } from "../../src/hud-panels/model/tool-detail";
import type { WorkInput } from "../../src/hud-panels/model/work-process";
import { ToolEntries } from "../../src/hud-panels/model/tool-history";
import type { PathPlace } from "../../src/hud-panels/model/paths";

export const place: PathPlace = { home: "C:\\Users\\kim", cwd: "C:\\Users\\kim\\work\\shop" };
const START = Date.UTC(2026, 11, 6, 9, 36, 0);
export const at = (seconds: number): string => new Date(START + seconds * 1000).toISOString();

interface Call { id: string; name: string; args: unknown; result?: string; details?: unknown; status?: "running" | "failed"; ms?: number; structured?: unknown }
const long = Array.from({ length: 40 }, (_, index) => `test ${String(index + 1).padStart(2, "0")}  tests/e2e/login.spec.ts › 로그인하면 세션 쿠키가 ${index % 7 === 0 ? "만료 시간과 함께 저장되고 계정 화면으로 옮겨간다 (chromium, firefox, webkit 전부에서 확인)" : "저장된다"}`).join("\n");
export const CALLS: readonly Call[] = [
  { id: "read", name: "read", args: { path: "C:\\Users\\kim\\work\\shop\\src\\auth\\session.ts", offset: 12 }, result: 'import { store } from "./store";\n\nexport const SESSION_COOKIE = "shop_sid";\nexport async function open(userId: string): Promise<Session> {\n\treturn store.create({ userId, note: "로그인 세션" });\n}\n\n[42 more lines in file. Use offset=18 to continue.]', ms: 120 },
  { id: "bash", name: "bash", args: { title: "로그인 테스트 실행", command: "cd /c/Users/kim/work/shop/web && pnpm test --filter login" }, result: `${long}\n\n[Showing lines 41-80 of 80. Full output: C:\\Users\\kim\\AppData\\Local\\Temp\\pi-bash-1.log]\n\nCommand exited with code 1`, status: "failed", ms: 12_400 },
  { id: "edit", name: "edit", args: { path: "src/auth/session.ts", edits: [{ oldText: 'export const SESSION_COOKIE = "sid";', newText: 'export const SESSION_COOKIE = "shop_sid";\nconst ONE_WEEK = 604_800;' }] }, result: "Successfully replaced 1 block(s).", details: { diff: '     ...\n  12 import { store } from "./store";\n  13 \n- 14 export const SESSION_COOKIE = "sid";\n+ 14 export const SESSION_COOKIE = "shop_sid";\n+ 15 const ONE_WEEK = 604_800;\n  15 \n     ...' }, ms: 40 },
  { id: "write", name: "write", args: { path: "docs/릴리즈 노트.md", content: "# 릴리즈 노트\n\n- 쿠키 이름을 `shop_sid`로 바꿨어요.\n- 이미 로그인한 사용자는 한 번 더 로그인해야 해요.\n" }, result: "Wrote 4 lines", ms: 30 },
  { id: "script", name: "bash", args: { command: Array.from({ length: 20 }, (_, index) => `echo "step ${index + 1}"`).join("\n") }, result: "(no output)", ms: 210 },
  { id: "grep", name: "grep", args: { pattern: "SESSION_COOKIE", path: "src" }, result: "auth/session.ts:14: export const SESSION_COOKIE = \"shop_sid\";\nauth/session.ts-15- const ONE_WEEK = 604_800;\nauth/store.ts:3: import { SESSION_COOKIE } from \"./session\";\n\n[100 matches limit reached. Use limit=200 for more]", ms: 90 },
  { id: "todo", name: "todo_write", args: { todos: [{ content: "원인 찾기", status: "completed" }, { content: "쿠키 이름 바꾸기", status: "in_progress" }, { content: "릴리즈 노트 쓰기", status: "pending" }] }, result: "ok", details: { tasks: [{ content: "원인 찾기", status: "completed" }, { content: "쿠키 이름 바꾸기", status: "in_progress" }, { content: "릴리즈 노트 쓰기", status: "pending" }] }, ms: 12 },
  { id: "ask", name: "ask_user_question", args: { title: "쿠키 이름", questions: [{ id: "name", type: "radio", prompt: "어떤 이름을 쓸까요?", options: [{ value: "a", label: "shop_sid" }, { value: "b", label: "sid" }] }, { id: "why", type: "text", prompt: "이유가 있나요?" }] }, result: "| name | shop_sid |", structured: { cancelled: false, value: { name: "a", why: "다른 서비스와 겹치지 않게" } }, ms: 42_000 },
  { id: "web", name: "web_search", args: { queries: ["SameSite cookie 기본값", "cookie prefix __Host"] }, result: "## Query\n\nSource: MDN Web Docs (https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies)\nSource: web.dev (https://web.dev/articles/samesite-cookies-explained)", details: { totalResults: 8 }, ms: 1_900 },
  { id: "mcp", name: "mcp__orbitlab__conversations_history", args: { channelId: "C012", limit: 20 }, result: "마야: 로그인이 자꾸 풀려요\n하르샤: 쿠키 이름이 겹치는 것 같아요", ms: 640 },
  { id: "agent", name: "subagent", args: { command: 'subagent run verifier -- "로그인 흐름을 처음부터 끝까지 확인해 주세요"' }, result: "Started async subagent run #3 (verifier). Do not poll.", details: { launches: [{ agent: "verifier", runId: 3 }] }, ms: 80 },
  { id: "image", name: "read", args: { path: "shots/login.png" }, result: "Read image file shots/login.png [image/png]", ms: 60 },
  { id: "denied", name: "write", args: { path: "C:\\Windows\\System32\\drivers\\etc\\hosts", content: "127.0.0.1 shop.test" }, result: "EACCES: permission denied, open 'C:\\Windows\\System32\\drivers\\etc\\hosts'", status: "failed", ms: 20 },
  { id: "user-bash-1", name: "bash", args: "$ git status --short", result: "ok:  M src/auth/session.ts", ms: 35 },
  { id: "running", name: "bash", args: { title: "빌드 확인", command: "pnpm build" }, status: "running" },
];

const argsOf = (call: Call): string => (typeof call.args === "string" ? call.args : JSON.stringify(call.args));
export const tools: PickyToolActivity[] = CALLS.map((call, index) => ({
  toolCallId: call.id, name: call.name, status: call.status ?? "succeeded", argsPreview: argsOf(call).slice(0, 500), startedAt: at(index * 5 + 2),
  ...(call.result === undefined ? {} : { resultPreview: call.result.slice(0, 200), ...(call.result.length > 200 ? { resultPreviewTruncated: true } : {}) }), ...(call.ms === undefined ? {} : { durationMs: call.ms }),
}));
export const entriesOf = (list: readonly PickyToolActivity[]) => new ToolEntries(place).in({}, list);

/** The Host's answer for one part of a call. */
export function original(id: string, part: "arguments" | "result"): ToolDetailPage {
  const call = CALLS.find((item) => item.id === id)!;
  if (part === "arguments") return { status: "ready", text: typeof call.args === "string" ? call.args : JSON.stringify(call.args, null, 2) };
  if (call.result === undefined) return { status: "pending" };
  return { status: "ready", text: call.result, ...(call.details ? { details: JSON.stringify(call.details) } : {}), ...(call.structured ? { structuredResult: JSON.stringify(call.structured) } : {}) };
}

const message = (id: string, kind: PickySessionMessage["kind"], seconds: number, text: string): PickySessionMessage => ({ id, kind, createdAt: at(seconds), text }) as PickySessionMessage;
export const messages = [message("u", "user_text", 0, "로그인이 풀리는 문제를 고쳐 줘"), message("t1", "agent_thinking", 1, "The cookie name may collide with another service on the same domain. 먼저 세션 파일부터 읽어 볼게요."), message("t2", "agent_thinking", 71, "I'm running the build before I answer.")];
export const work: WorkInput = { messages, entries: entriesOf(tools), isRunning: true, isWritingReply: false, isPreparingToolCall: false };

/** A turn of the reference pictures' Pi session (`fixture.json` beside them), cut as WorkProcessProductionRender.swift cuts it. */
export interface RecordedTurn { user: string; startedAt: string; items: { kind: "tool" | "thinking"; name?: string; detail?: string; text?: string; at: string }[] }
export function recordedWork(turn: RecordedTurn, { toolCut, thoughtCut, isRunning }: { toolCut?: number; thoughtCut?: number; isRunning: boolean }): WorkInput {
  const found: PickySessionMessage[] = [{ id: "u", kind: "user_text", createdAt: turn.startedAt, text: turn.user } as PickySessionMessage];
  const calls: PickyToolActivity[] = [];
  for (const [index, item] of turn.items.entries()) {
    const startedAt = new Date(Date.parse(item.at) + (item.kind === "thinking" ? -500 : index)).toISOString();
    if (item.kind === "thinking") {
      found.push({ id: `t${index}`, kind: "agent_thinking", createdAt: startedAt, text: item.text } as PickySessionMessage);
      if (found.length - 1 === thoughtCut) break;
      continue;
    }
    const isCut = calls.length + 1 === toolCut;
    calls.push({ toolCallId: `c${index}`, name: item.name ?? "tool", status: isCut ? "running" : "succeeded", argsPreview: JSON.stringify(item.name === "bash" ? { command: "\u2026", title: item.detail } : { path: item.detail }), startedAt, ...(isCut ? {} : { durationMs: 400 }) });
    if (isCut) break;
  }
  return { messages: found, entries: entriesOf(calls), isRunning, isWritingReply: false, isPreparingToolCall: false };
}

/* Reports ---------------------------------------------------------------------------------------------------------------------- */

export const reportText = `# 로그인이 풀리던 원인

세션 쿠키 이름이 \`sid\`라서 **같은 도메인의 다른 서비스**가 덮어쓰고 있었어요. 이름을 \`shop_sid\`로 바꾸고 테스트를 추가했어요.

## 바뀐 점

- 쿠키 이름을 상수 \`SESSION_COOKIE\`로 모았어요.
- 만료 시간을 [일주일](https://web.dev/articles/samesite-cookies-explained)로 맞췄어요.
- 테스트가 새 이름을 확인해요.

| 파일 | 추가 | 삭제 |
| --- | ---: | ---: |
| src/auth/session.ts | 2 | 1 |
| tests/e2e/login.spec.ts | 1 | 1 |

## 코드

\`\`\`ts
export const SESSION_COOKIE = "shop_sid";
const ONE_WEEK = 604_800;
\`\`\`

### 흐름

\`\`\`mermaid
flowchart LR
  A[로그인] --> B[세션 만들기] --> C[쿠키 저장]
\`\`\`

## 남은 일

> 이미 로그인한 사용자는 한 번 더 로그인해야 해요.

${Array.from({ length: 8 }, (_, index) => `${index + 1}번째 확인: 로그인한 뒤 계정 화면이 열리고 쿠키가 남아 있는지 봤어요. The session stays after a restart.`).join("\n\n")}
`;
export const reports: ReportDocument[] = [
  { id: "s:message:1", sessionId: "s", title: "10:15 응답", markdown: reportText },
  { id: "s:message:2", sessionId: "s", title: "10:42 응답", markdown: "## Release checklist\n\nTell the team before the next deploy.\n\n## 배포\n\n정오에 배포해요." },
  { id: "s:message:3", sessionId: "s", title: "11:03 요청", markdown: "쿠키 이름을 왜 바꿨는지 설명해 줘" },
];

/* Notices ---------------------------------------------------------------------------------------------------------------------- */

export const toasts: Record<string, HudToast> = {
  archived: { id: "1", kind: "archived", sessionId: "s", pickleTitle: "로그인 테스트가 실패하는 원인 찾기" },
  unlinked: { id: "2", kind: "pullRequestUnlinked", sessionId: "s", repo: "acme/shop", number: 482 },
  relinkFailed: { id: "3", kind: "relinkFailed", sessionId: "s", number: 482, reason: "The pull request belongs to another repository, so the account signed in now cannot link it to this Pickle." },
  error: { id: "4", kind: "error", title: "이름을 바꾸지 못했어요", reason: "Picky 서비스가 응답하지 않아요. 잠시 뒤 다시 시도해 주세요." },
  fixable: { id: "5", kind: "fixable", title: "마이크를 쓸 수 없어요", reason: "설정에서 마이크 접근을 허용해 주세요. 허용한 뒤 단축키를 다시 누르면 받아쓰기가 시작돼요.", actionTitle: "받아쓰기 설정 열기" },
};
export const services: Record<string, ServiceNotice> = {
  restarting: { kind: "restarting", title: "로컬 서비스를 다시 시작하는 중", detail: "잠시만 기다려 주세요. 진행 중인 작업은 그대로 남아 있어요.", actions: [] },
  failed: { kind: "failed", title: "로컬 서비스가 멈췄어요", detail: "다른 프로그램이 포트 17631을 쓰고 있어요.", actions: ["retry", "viewLogs"] },
  switching: { kind: "switchingVersion", title: "작업이 끝나면 새 버전으로 바꿔요", detail: "이전 버전에서 피클 2개가 일하고 있어요.", actions: ["switchNow"] },
};
export const alarms: Record<string, AlarmCard> = {
  ringing: { id: "a", message: "디자인 리뷰 시작 5분 전이에요. 회의실은 3층이에요.", fireAt: at(0), isRinging: true, others: 2 },
  missed: { id: "b", message: "Standup", fireAt: at(-86_400), isRinging: false, others: 0 },
};
export const vault: VaultNotice[] = [
  { id: "v1", itemName: "GitHub 토큰", detail: "로그인 고치기 · GET api.github.com/repos/acme/shop/pulls", startedAt: at(0), firesAt: at(10) },
  { id: "v2", itemName: "Shop 관리자", detail: "메인 에이전트 · shop.example.com에 비밀번호 입력", startedAt: at(-4), firesAt: at(6) },
];

/* Lists ------------------------------------------------------------------------------------------------------------------------- */

const artifact = (id: string, more: Partial<PickyArtifact>): PickyArtifact => ({ id, kind: "file", title: id, updatedAt: at(0), ...more });
export const artifacts: PickyArtifact[] = [
  artifact("릴리즈 노트.md", { path: "C:\\Users\\kim\\work\\shop\\docs\\릴리즈 노트.md", updatedAt: at(9) }), artifact("login-flow-screenshot-2026-12-06-chromium-desktop-1440x900.png", { path: "C:\\Users\\kim\\work\\shop\\shots\\login.png", updatedAt: at(5) }),
  artifact("old-report.pdf", { path: "C:\\Users\\kim\\Downloads\\gone.pdf" }), artifact("Fix session cookie", { kind: "github", url: "https://github.com/acme/shop/pull/482" }), artifact("로그인 오류", { kind: "jira", url: "https://acme.atlassian.net/browse/SHOP-12" }),
  artifact("SameSite cookies explained", { kind: "link", url: "https://web.dev/articles/samesite-cookies-explained" }), artifact("Summary", { kind: "report", path: "C:\\Users\\kim\\work\\shop\\report.md" }),
];
export const archived: ArchivedPickle[] = [
  { id: "p1", title: "로그인 테스트가 실패하는 원인 찾기", cwd: "C:\\Users\\kim\\work\\shop" }, { id: "p2", title: "Release notes for 0.42", cwd: "\\\\nas\\team\\releases\\2026\\december\\a-very-long-folder-name-for-the-release" }, { id: "p3", title: "환불 메일 초안" },
  ...Array.from({ length: 6 }, (_, index) => ({ id: `p${index + 4}`, title: `Older Pickle ${index + 1}`, cwd: "C:\\Users\\kim" })),
];

/* Meetings ---------------------------------------------------------------------------------------------------------------------- */

const line = (id: string, speaker: "me" | "them", text: string, more: Partial<MeetingLine> = {}): MeetingLine => ({ id, speaker, text, isFinal: true, ...more });
const lines = [line("0", "them", "scrolled away"), line("1", "them", "가격표는 언제 받을 수 있을까요?"), line("2", "me", "오늘 안에 메일로 보내 드릴게요.", { candidates: ["마야 님에게 가격표 메일"] }), line("3", "them", "좋아요. And the discount we talked about, is it still ten percent for the first year?"), line("4", "me", "네, 첫해는 10%예요."), line("5", "them", "그럼 다음 주에 계약서를", { isFinal: false })];
export const meetingActions: MeetingAction[] = [
  { number: 1, title: "마야 님에게 가격표 메일 보내기", owner: { kind: "me" }, state: { kind: "open" }, evidenceMs: 252_000, quote: "오늘 안에 메일로 보내 드릴게요" },
  { number: 2, title: "계약서 초안 검토", owner: { kind: "other", name: "하르샤" }, state: { kind: "open" }, evidenceMs: 1_330_000, quote: "다음 주에 계약서를 같이 볼까요" },
  { number: 3, title: "할인 조건 정리", owner: { kind: "me" }, state: { kind: "running", pickleTitle: "할인 조건 정리" }, evidenceMs: 600_000 },
  { number: 4, title: "회의록 공유", owner: { kind: "unknown" }, state: { kind: "done", pickleTitle: "회의록 공유" } },
  { number: 5, title: "청구서 폴더에서 지난달 금액 찾기", owner: { kind: "me" }, state: { kind: "failed", reason: "Working folder does not exist: C:\\Users\\kim\\work\\billing" }, quote: "지난달 금액도 알려 주세요" },
  { number: 6, title: "일정 잡기", owner: { kind: "me" }, state: { kind: "handing" } },
  { number: 7, title: "데모 계정 만들기", owner: { kind: "me" }, state: { kind: "pickleDeleted" } },
  { number: 8, title: "Send the deck", owner: { kind: "me" }, state: { kind: "doneWithoutPickle" } },
];
const summary = "마야 님이 첫해 할인과 계약 일정을 확인했어요.\n\n- 첫해 할인은 **10%**예요.\n- 계약서는 다음 주에 같이 봐요.";
const talk = (more: Partial<Extract<MeetingPhase, { kind: "conversation" }>>): MeetingPhase => ({ kind: "conversation", personaName: "악마의 대변인 (아주 긴 이름의 페르소나)", mode: "handsFree", floor: "listening", lines: [line("a", "them", "왜 지금 가격을 올려야 하죠?"), line("b", "me", "원가가 올랐기 때문이에요.")], materialsReading: 0, ...more });
export const phases: Record<string, MeetingPhase> = {
  upcoming: { kind: "upcoming", startsAt: at(480), minutes: 8, briefing: "ready", briefingBody: "**지난 회의**에서 가격표를 요청했어요.\n\n- 할인 조건을 다시 확인해요.\n- 계약 일정이 남았어요.\n- 담당자는 하르샤 님이에요.\n- 보이지 않는 줄", canRecordNow: true, autoRecord: false },
  offered: { kind: "upcoming", startsAt: at(7_200), minutes: 120, briefing: "offered", canRecordNow: false, autoRecord: true },
  briefingFailed: { kind: "upcoming", startsAt: at(7_200), minutes: 120, briefing: "failed", canRecordNow: false, autoRecord: false },
  call: { kind: "detectedCall" },
  live: { kind: "live", lines, isPaused: false, health: "silent", strayCandidates: ["지난달 금액 알려 주기"] },
  unavailable: { kind: "liveUnavailable", isPaused: true, health: "listening" },
  summarizing: { kind: "summarizing", savedMinutes: 42, transcriber: "groq", stage: "transcribing", groqStartedAt: at(0) },
  waiting: { kind: "groqWait", savedMinutes: 88, doneMinutes: 80, remainingMinutes: 8, resumeAt: at(3_600) },
  done: { kind: "done", summary, actions: meetingActions },
  conversation: talk({ materialsReading: 2 }),
  conversationFailed: talk({ mode: "pushToTalk", floor: "waitingForKey", failure: "voice" }),
  conversationPaused: talk({ floor: "pausedBySilence" }),
  conversationDone: { kind: "done", summary, actions: meetingActions.slice(0, 1), conversation: { personaName: "악마의 대변인", minutes: 18, feedback: "근거를 먼저 말하면 더 설득력 있어요.", hasNotes: true, isContinuing: false } },
};
export const meeting = (name: string): MeetingCardModel => ({
  id: "m", title: "Acme 가격 협의", startedAt: at(0), attendees: ["마야", "하르샤"], elapsed: 1_421, phase: phases[name]!, ...(name === "done" || name === "summarizing" ? { endedAt: at(2_520) } : {}), ...(name === "live" ? { next: { id: "n", title: "디자인 리뷰" } } : {}),
});
