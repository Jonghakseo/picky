/** Topics for what stands around the card: a turn with tool calls, a pull request, links, messages that wait, notices and a meeting. */
import type { PickyArtifact, PickySessionMessage, PickyToolActivity } from "@src/protocol";
import type { MeetingDetail, MeetingSettings, MeetingSummary } from "@src/domain/meeting";
import type { GithubSession, GithubState, LiveMeeting, MeetingsState, SessionView, VaultState } from "../../../client-core/src/page/protocol";
import type { Summary } from "../card/github/presentation";

const START = Date.parse("2026-12-20T02:00:00Z");
export const minute = (at: number): string => new Date(START + at * 60_000).toISOString();

const CALLS: Array<[name: string, args: object, result: string, more?: Partial<PickyToolActivity>]> = [
  ["read", { path: "/Users/me/shop/src/cart.ts" }, "export const total = 12_000;"],
  ["bash", { title: "Run the tests", command: "pnpm test" }, "1 failed\n\nCommand exited with code 1", { status: "failed", durationMs: 4_200 }],
  ["edit", { path: "src/cart.ts", edits: [{ oldText: "a", newText: "b" }] }, "Successfully replaced 1 block(s).", { durationMs: 40 }],
  ...Array.from({ length: 11 }, (_, index): [string, object, string] => ["read", { path: `/Users/me/shop/src/file-${index + 1}.ts` }, "x"]),
];

/** The first turn has 14 calls; the second has one, running. */
export const TOOLS: PickyToolActivity[] = [
  ...CALLS.map(([name, args, result, more], index): PickyToolActivity => ({ toolCallId: `t${index + 1}`, name, status: "succeeded", argsPreview: JSON.stringify(args), resultPreview: result, startedAt: minute(1 + index / 10), durationMs: 20, ...more })),
  { toolCallId: "live", name: "bash", status: "running", argsPreview: JSON.stringify({ title: "Build", command: "pnpm build" }), startedAt: minute(21) },
];

const LONG = "결제 합계를 다시 계산했어요. ".repeat(14);
export const MESSAGES: PickySessionMessage[] = [
  { id: "u1", kind: "user_text", createdAt: minute(0), text: "합계를 확인해 줘", originatedBy: "user" },
  { id: "w1", kind: "agent_activity", createdAt: minute(10), activitySnapshot: { read: 12, bash: 1, edit: 1, write: 0, thinking: 2, other: 0 } },
  { id: "a1", kind: "agent_text", createdAt: minute(10), text: `# 합계 보고서\n\n${LONG}\n\n## 바뀐 점\n\n[문서](/Users/me/shop/docs/total.md)를 봐요.` },
  { id: "u2", kind: "user_text", createdAt: minute(20), text: "이제 빌드해 줘", originatedBy: "user" },
  { id: "th", kind: "agent_thinking", createdAt: minute(20.5), text: "빌드부터 해 볼게요." },
];

export const LINKS: PickyArtifact[] = [
  { id: "l1", kind: "github", title: "Fix totals", url: "https://github.com/acme/shop/pull/482", updatedAt: minute(3) },
  { id: "l2", kind: "jira", title: "Totals", url: "https://acme.atlassian.net/browse/SHOP-12", updatedAt: minute(4) },
  { id: "l3", kind: "link", title: "Guide", url: "https://example.com/guide", updatedAt: minute(5) },
  { id: "l4", kind: "report", title: "Old report", path: "/Users/me/shop/gone.md", updatedAt: minute(6) },
  { id: "f1", kind: "file", title: "notes.md", path: "/Users/me/shop/notes.md", updatedAt: minute(7) },
];

export const WAITING: NonNullable<SessionView["queue"]> = {
  steers: { items: [{ id: "s1", text: "서두르지 말고", enqueuedAt: minute(21) }], older: 0 },
  followUps: { items: [{ id: "q1", text: "끝나면 배포해 줘", enqueuedAt: minute(21) }], older: 0 },
  scheduled: { items: [{ id: "d1", text: "한 시간 뒤에 확인해 줘", dueAt: "2026-12-20T04:00:00Z", createdAt: minute(21) } as never], older: 0 },
  held: { items: [{ id: "h1", text: "멈출 때 있던 말", attachedImagesCount: 2 } as never], older: 0 },
};

export function pullRequest(more: Partial<Summary> = {}): Summary {
  return {
    repo: "acme/shop", number: 482, title: "Fix the total of a cart with a discount", url: "https://github.com/acme/shop/pull/482", state: "open", isDraft: false, headRef: "feat/totals", baseRef: "main", headSha: "abcdef1234567", reviewDecision: "changesRequested",
    reviewers: [{ login: "lee-lead", verdict: "changesRequested", reviewedBeforeHead: true, isBot: false }, { login: "kim", verdict: "approved", reviewedBeforeHead: false, isBot: false }], requestedReviewers: ["park"],
    threads: { unresolved: 5, total: 9 }, ci: { state: "failing", total: 12, passed: 9, failing: 1, running: 2 }, mergeStateStatus: "BLOCKED", autoMerge: null,
    repository: { mergeMethods: ["squash", "merge"], defaultMergeMethod: "squash", deleteBranchOnMerge: true, autoMergeAllowed: true }, viewerCanWrite: true, origin: "auto", autoManage: false, responseStyleId: "ask", responseStyleName: "물어보고 대응", autoManagePaused: false,
    activity: { kind: "review", actor: "lee-lead", counts: { reviews: 1, comments: 5, ciFailures: 1, approvals: 0, ciPasses: 0, conflicts: 0 }, failingJob: "lint", at: "2026-12-20T02:58:00Z", handling: "none" }, checkedAt: "2026-12-20T02:59:00Z", ...more,
  };
}

export const DETAIL: NonNullable<GithubSession["detail"]> = {
  repo: "acme/shop", number: 482, unresolvedTotal: 5, threadsTotal: 9, moreThreads: 2, passedCount: 9, checkedAt: "2026-12-20T02:59:00Z",
  threads: [
    { path: "src/checkout/cart/totals/discount.ts", line: 42, author: "lee-lead", preview: "Does this round twice?", replyCount: 2, url: "https://github.com/acme/shop/pull/482#discussion_r1", isOutdated: false },
    { path: "src/cart.ts", author: "kim", preview: "Nit: name", replyCount: 0, url: "https://evil.example/x", isOutdated: true }, { author: "lee-lead", preview: "And the docs?", replyCount: 0, isOutdated: false },
  ],
  ciJobs: [{ name: "lint", state: "failing", url: "https://github.com/acme/shop/actions/runs/1" }, { name: "e2e", state: "running", url: "https://ci.example.com/7" }, { name: "deploy", state: "running" }],
};

export const github = (summary = pullRequest(), more: Partial<GithubSession> = {}): GithubState => ({
  watching: true,
  styles: [{ id: "ask", name: "물어보고 대응", instruction: "Ask the user\nhow to respond.", builtIn: "ask", isDefault: true }, { id: "act", name: "알아서 대응", instruction: "Respond.", builtIn: "act", isDefault: false }],
  sessions: { one: { pullRequests: [summary], unlinked: [{ repo: "acme/shop", number: 470, url: "https://github.com/acme/shop/pull/470", title: "Older try" }], unread: summary.activity !== null, detail: DETAIL, ...more } },
});

export const VAULT: VaultState = { notices: [{ id: "v1", itemId: "i1", itemName: "GitHub", requester: { kind: "pickle", sessionId: "one", label: "결제 모듈 리팩터" }, route: "http", target: "GET api.github.com/repos", startedAt: minute(60), firesAt: "2099-01-01T00:00:00Z" }] };

const COUNTS = { total: 0, open: 0, handing: 0, running: 0, done: 0 };
export const meeting = (more: Partial<MeetingSummary> = {}): MeetingSummary => ({
  id: "m", title: "가격 협의", source: "recorded", status: "recording", startedAt: minute(30), attendees: [], interrupted: false, actionCounts: COUNTS, notesUnread: false, hasNotes: false, autoRecord: false, liveCandidates: [], bytes: 0,
  event: { title: "가격 협의", start: minute(30), attendees: [{ name: "마야" }], origin: "google", ref: "google:1" }, createdAt: minute(30), updatedAt: minute(30), ...more,
});
export const meetingDetail = (more: Partial<MeetingDetail> = {}): MeetingDetail => ({
  ...meeting({ status: "ready", endedAt: minute(55), hasNotes: true, notesUnread: true, actionCounts: { ...COUNTS, total: 2, open: 2 } }), audio: [], folder: "/m", runs: [], materials: [],
  notes: { summary: "첫해 할인은 **10%**예요.", decisions: ["가격표를 먼저 보내요"], runId: "r", createdAt: minute(56) },
  actions: [{ meetingId: "m", number: 1, title: "가격표 보내기", owner: "me", status: "open", updatedAt: minute(56) }, { meetingId: "m", number: 2, title: "계약서 보기", owner: "other", ownerName: "하르샤", status: "open", updatedAt: minute(56) }], ...more,
});
export const MEETING_SETTINGS: MeetingSettings = { transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true };
export const meetingsState = (...items: MeetingSummary[]): MeetingsState => ({ loaded: true, meetings: { items, more: 0, moreVersion: 0 }, unreadNotes: items.filter(({ notesUnread }) => notesUnread).length, settings: MEETING_SETTINGS, personas: [] });
/** What a recorder on this PC would say. */
export const LIVE: LiveMeeting = { meetingId: "m", elapsed: 1_421, health: "listening", lines: [{ id: "1", speaker: "them", text: "가격표는 언제 받을 수 있을까요?", isFinal: true }, { id: "2", speaker: "me", text: "오늘 안에 보내 드릴게요", isFinal: false }] };
