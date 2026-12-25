/**
 * Recorded topic states, so a screen can be drawn without a Host: the dock's reference matrix (the fixtures of
 * PickyTests/PickyHUDDockChromeTests.swift, by their picture's name) and `conversation`, an open card.
 */
import type { ConnectionState, DockGroup, DockRow, DockState, PresenceLine, SessionStatus, SessionView, UiState } from "../../../client-core/src/page/protocol";
import type { AlarmNotice, MailNotice } from "../dock/model";
import { orientationOf, type DockSide, type DockSizePreset } from "../tokens";
import type { DisplayState } from "../hud/display-state";
import type { Recording } from "../page/source";
import { github, LINKS, LIVE, meeting, meetingDetail, meetingsState, MESSAGES, minute, TOOLS, VAULT, WAITING } from "./panels";
import { FORM, asking, everyMessage } from "./transcript";

export const REFERENCE_NOW = Date.parse("2026-12-20T03:00:00Z");
/** 1_777_777_777, the instant the Swift fixtures use. */
const FIXTURE_AT = "2026-05-03T03:09:37.000Z";

export const REFERENCE_SCENES = [
  "collapsed-group", "expanded-group", "empty-group", "empty-dock", "overflow", "attention", "adjacent-groups", "running-groups",
  "mail-resting", "mail-expanded", "mail-hover", "alarm-mail",
] as const;
export type ReferenceScene = (typeof REFERENCE_SCENES)[number];

export interface RecordedState {
  topics: Recording;
  display: Partial<DisplayState>;
  page?: { now?: number; expanded?: boolean };
}

const CONNECTED: ConnectionState = { status: "connected", sessions: "complete", everLoaded: true, host: null };
const NO_UI: UiState = { selectedSessionId: null, armedTarget: null, cardRequest: null, notices: [] };

export function dockRow(id: string, status: SessionStatus, more: Partial<DockRow> = {}): DockRow {
  return { id, title: `피클 ${id}`, titleOrigin: "user", status, cwd: "/fixture", createdAt: FIXTURE_AT, updatedAt: FIXTURE_AT, unread: false, pinned: false, pendingQuestion: false, backgroundWork: false, backgroundAttention: 0, ...more };
}

export function dockGroup(id: string, memberIds: string[], more: Partial<DockGroup> = {}): DockGroup {
  return { id, name: "제품 디자인 검토", colorRaw: 6, isCollapsed: false, memberIds, ...more };
}

export function dockState(entries: Array<string | DockGroup>, rows: DockRow[], more: Partial<DockState> = {}): DockState {
  return {
    entries: entries.map((entry) => (typeof entry === "string" ? { kind: "session", id: entry } : { kind: "group", group: entry })),
    rows: Object.fromEntries(rows.map((row) => [row.id, row])),
    canEdit: true, archived: { count: 0, version: 0 }, folders: { pinned: [], recent: [], frequent: [] }, canEditFolders: true, ...more,
  };
}

function referenceDock(scene: ReferenceScene): DockState {
  const [a, b, c, d] = [dockRow("a", "running"), dockRow("b", "waiting_for_input"), dockRow("c", "completed"), dockRow("d", "failed")];
  const teal = (memberIds: string[], isCollapsed: boolean): DockGroup => dockGroup("second", memberIds, { name: "운영", colorRaw: 0, isCollapsed });
  switch (scene) {
    case "empty-dock": return dockState([], []);
    case "empty-group": return dockState(["a", dockGroup("group", []), "d"], [a, d]);
    case "collapsed-group":
    case "overflow": return dockState(["a", dockGroup("group", ["b", "c"], { isCollapsed: true }), "d"], [a, b, c, d]);
    case "adjacent-groups": return dockState([dockGroup("group", ["b", "c"]), teal(["a"], false), "d"], [a, b, c, d]);
    case "running-groups":
      return dockState(["a", dockGroup("group", ["b", "e", "f"], { isCollapsed: true }), teal(["g"], true), "d", "c"], [a, b, c, d, dockRow("e", "running"), dockRow("f", "running"), dockRow("g", "running")]);
    case "attention": return dockState(["a", dockGroup("group", ["b", "c"]), "d"], [a, b, { ...c, unread: true }, d]);
    default: return dockState(["a", dockGroup("group", ["b", "c"]), "d"], [a, b, c, d]);
  }
}

/** The Swift gallery gives an overflowing rail this much room; every other one fits. */
export function referenceAvailable(scene: ReferenceScene, side: DockSide): number {
  if (scene !== "overflow") return 800;
  return orientationOf(side) === "horizontal" ? 220 : 110;
}

const ALARM: AlarmNotice = { message: "퇴근 10분 전이에요", firedAt: FIXTURE_AT, ringing: true, others: 0 };
const MAIL: MailNotice = { title: "PR #812 배포 후 팔로업 2개", source: "피클 · 결제 모듈 리팩터", others: 2 };

/** What the picture shows beside the dock topic. */
export function referenceScene(scene: ReferenceScene, side: DockSide) {
  const horizontal = orientationOf(side) === "horizontal";
  const mail = scene.startsWith("mail-") || scene === "alarm-mail";
  return {
    dock: referenceDock(scene),
    openId: scene === "attention" ? "a" : undefined,
    armed: scene === "attention" ? { sessionId: "d", sticky: false } : undefined,
    expanded: scene === "attention" || (mail && (horizontal || scene !== "mail-resting")),
    available: referenceAvailable(scene, side),
    ...(mail ? { mail: MAIL } : {}),
    ...(scene === "alarm-mail" ? { alarm: ALARM } : {}),
    hoversMail: scene === "mail-hover" && !horizontal,
  };
}

const lineOf = (line: PresenceLine): SessionView["presence"] => ({ writing: false, preparingTool: false, retry: null, line });

export function sessionView(id: string, more: Partial<SessionView> = {}): SessionView {
  return {
    meta: { id, title: "결제 모듈 리팩터", titleOrigin: "user", status: "completed", cwd: "/Users/me/shop", createdAt: FIXTURE_AT, updatedAt: FIXTURE_AT, contextUsage: { tokens: 84_000, contextWindow: 200_000, percent: 42 }, currentAssistantRun: { model: "mock/gpt-5.5", thinkingLevel: "medium" } },
    unread: false, messages: { items: [], older: 0 }, tools: null, subagentRuns: null, artifacts: null, changedFiles: null, backgroundTasks: null, todo: null,
    queue: { steers: { items: [], older: 0 }, followUps: { items: [], older: 0 }, scheduled: { items: [], older: 0 }, held: { items: [], older: 0 } },
    steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", activity: null, question: null, incomplete: [], presence: { writing: false, preparingTool: false, retry: null }, ...more,
  };
}

/** `count` turns, long enough to scroll. */
export function conversation(count: number): SessionView["messages"] {
  const at = (minute: number): string => new Date(Date.parse(FIXTURE_AT) + minute * 60_000).toISOString();
  return {
    older: 0,
    items: Array.from({ length: count }, (_, index) => [
      { id: `u${index}`, kind: "user_text" as const, createdAt: at(index * 2), text: `${index + 1}번째 요청: 주문 합계를 다시 확인해 줘`, originatedBy: "user" as const },
      { id: `a${index}`, kind: "agent_text" as const, createdAt: at(index * 2 + 1), text: `${index + 1}번째 답이에요.\n\n- 합계는 **12,000원**이에요\n- 할인은 \`applyDiscount\`에서 계산해요\n\n다음으로 넘어가도 될까요?` },
    ]).flat(),
  };
}

const DRAFT = { text: "", attachments: [], replyTo: null, editorRevision: 0 };

/** One Pickle, `one`, whose card the page opens by its row. */
function single(view: Partial<SessionView>): RecordedState {
  const session = sessionView("one", view);
  return {
    topics: { connection: CONNECTED, ui: NO_UI, dock: dockState(["one"], [dockRow("one", session.meta.status, { title: session.meta.title })]), "session/one": { availability: "ready", session }, "draft/one": DRAFT },
    display: {}, page: { now: REFERENCE_NOW },
  };
}

const NAMED: Record<string, () => RecordedState> = {
  conversation: () => ({
    topics: {
      connection: CONNECTED, ui: NO_UI,
      dock: dockState(["one", dockGroup("group", ["two", "three"]), "four"], [
        dockRow("one", "completed", { title: "결제 모듈 리팩터", unread: true }), dockRow("two", "running", { title: "Search index", todo: { done: 2, total: 5 } }),
        dockRow("three", "blocked", { title: "배포 권한 확인이 필요한 아주 긴 이름의 피클" }), dockRow("four", "cancelled", { title: "Old idea", nextScheduledAt: new Date(REFERENCE_NOW + 30 * 60_000).toISOString() }),
      ], { archived: { count: 2, version: 1 }, folders: { pinned: ["/Users/me/shop"], recent: ["/Users/me/shop", "/Users/me/notes", "/tmp/x"], frequent: ["/Users/me/site"] } }),
      "session/one": { availability: "ready", session: sessionView("one", { messages: conversation(12) }) },
      "session/two": { availability: "ready", session: sessionView("two", { meta: { ...sessionView("two").meta, title: "Search index", status: "running" }, messages: conversation(1) }) },
      "draft/one": DRAFT, "draft/two": DRAFT, "draft/three": DRAFT, "draft/four": DRAFT,
    },
    display: {},
    page: { now: REFERENCE_NOW },
  }),
  /** One of every message, on a Pickle that failed. */
  transcript: () => single({ meta: { ...sessionView("one").meta, status: "failed", lastRequest: { source: "steer", text: "다시 해 줘" } }, messages: { older: 0, items: everyMessage(REFERENCE_NOW) } }),
  waiting: () => single({ meta: { ...sessionView("one").meta, status: "waiting_for_input" }, ...asking(FORM) }),
  working: () => single({ meta: { ...sessionView("one").meta, status: "running" }, messages: conversation(1), presence: lineOf({ phase: "thinking", startedAt: FIXTURE_AT }) }),
  /** Two turns with their tool calls, a pull request, links and messages that wait. */
  panels: () => {
    const state = single({ meta: { ...sessionView("one").meta, status: "running", piSessionFilePath: "/s.jsonl" }, messages: { older: 0, items: MESSAGES }, tools: { older: 0, items: TOOLS }, artifacts: { older: 0, items: LINKS }, queue: WAITING, presence: { ...lineOf({ phase: "working", detail: "Build", startedAt: minute(20) }), writing: true } });
    return { ...state, topics: { ...state.topics, github: github() } };
  },
  /** An alarm, mail, a credential about to be used, a Host that failed, and a meeting. */
  notices: () => {
    const state = single({ messages: conversation(1) });
    const connection: ConnectionState = { ...CONNECTED, service: { status: "failed", failure: { cause: "portInUse", message: "EADDRINUSE", restartAttempts: 0, port: 17631 } } };
    const alarms = { alarms: [{ id: "al1", message: "퇴근 10분 전이에요", fireAt: FIXTURE_AT, state: "ringing", createdAt: FIXTURE_AT }, { id: "al2", message: "약 먹기", fireAt: "2026-05-03T04:00:00Z", state: "missed", createdAt: FIXTURE_AT }] };
    const inbox = { loaded: true, newCount: 2, otherArrivals: 1, arrivals: ["i1", "i2"].map((id) => ({ id, title: `배포 결과 ${id}`, source: { kind: "pickle", label: "결제" }, state: "new", createdAt: FIXTURE_AT, updatedAt: FIXTURE_AT, attachmentCount: 0, updates: 0 })) };
    return { ...state, topics: { ...state.topics, connection, alarms, inbox, vault: VAULT, meetings: meetingsState(meeting()), meetingLive: { canRecord: true, live: LIVE, groqFinishedMs: {}, call: null } }, page: { now: REFERENCE_NOW } };
  },
  /** A meeting that starts in six minutes. */
  meeting: () => {
    const state = single({ messages: conversation(1) });
    const planned = meeting({ status: "planned", startedAt: undefined, event: { ...meeting().event!, start: minute(66), end: minute(96) } });
    return { ...state, topics: { ...state.topics, meetings: meetingsState(planned), "meeting/m": { availability: "ready", meeting: meetingDetail() } }, page: { now: REFERENCE_NOW } };
  },
  /** More Pickles than a small window can show. */
  crowded: () => {
    const ids = Array.from({ length: 30 }, (_, index) => `p${index + 1}`);
    return { topics: { connection: CONNECTED, ui: NO_UI, dock: dockState(ids, ids.map((id) => dockRow(id, "completed", { title: `Pickle ${id}` }))), ...Object.fromEntries(ids.map((id) => [`draft/${id}`, DRAFT])) }, display: {}, page: { now: REFERENCE_NOW } };
  },
  empty: () => ({ topics: { connection: CONNECTED, ui: NO_UI, dock: dockState([], []) }, display: {}, page: { now: REFERENCE_NOW } }),
  loading: () => ({ topics: { connection: { ...CONNECTED, status: "connecting", sessions: "pending", everLoaded: false }, ui: NO_UI, dock: dockState([], []) }, display: {}, page: { now: REFERENCE_NOW } }),
};

export function recordedState(name: string): RecordedState {
  const make = NAMED[name];
  if (!make) throw new Error(`There is no recording "${name}". Known: ${Object.keys(NAMED).join(", ")}`);
  return make();
}

const PRESET_BY_LETTER: Record<string, DockSizePreset> = { s: "small", m: "medium", l: "large" };
export function presetOfLetter(letter: string): DockSizePreset {
  return PRESET_BY_LETTER[letter] ?? "medium";
}
