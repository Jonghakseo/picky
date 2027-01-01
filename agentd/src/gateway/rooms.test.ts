/**
 * The phone's home screen. Order and preview are the whole screen: if a room
 * sorts wrong or previews the wrong line, the user opens the wrong Pickle.
 */
import { describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";
import type { HostDockLayout, HostPickleFolders } from "./daemon-pool.js";
import type { HubOverlay } from "./hub-link.js";
import { buildRoomList, diffRoomList, MAIN_ROOM_TITLE, pickleArchivedState, truncatePreview, type MainRoomInput } from "./rooms.js";

const IDLE_MAIN: MainRoomInput = {
  busy: false,
  pendingQuestion: false,
  pendingDecision: false,
  unread: false,
  backgroundTasks: 0,
};

function session(id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id,
    title: id,
    status: "running",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
    ...overrides,
  } as PickyAgentSession;
}

function overlay(overrides: Partial<Omit<HubOverlay, "type">> = {}): HubOverlay {
  return {
    type: "hub.overlay",
    activeSessionIds: [],
    archivedSessionIds: [],
    groups: [],
    folders: { pinned: [], recent: [] },
    ...overrides,
  };
}

function build(sessions: PickyAgentSession[], options: { overlay?: HubOverlay; main?: MainRoomInput } = {}) {
  return buildRoomList({
    sessions: new Map(sessions.map((item) => [item.id, item])),
    main: options.main ?? IDLE_MAIN,
    ...(options.overlay ? { overlay: options.overlay } : {}),
  });
}

describe("room ordering", () => {
  it("keeps the Mac Dock order when activity changes, with ungrouped pinned rooms first", () => {
    const dock = overlay({
      activeSessionIds: ["a", "b", "pinned", "c"],
      groups: [{ id: "g1", name: "G", color: "teal", memberIds: ["b", "c"] }],
    });
    const before = build(
      [session("a"), session("b"), session("pinned", { pinned: true }), session("c")],
      { overlay: dock },
    ).rooms;
    // A reply lands on "c": only its activity changes, not the order.
    const after = build(
      [session("a"), session("b"), session("pinned", { pinned: true }), session("c", { updatedAt: "2026-01-09T00:00:00Z" })],
      { overlay: dock },
    ).rooms;

    expect(before.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "pinned", "a", "b", "c"]);
    expect(after.map((room) => room.id)).toEqual(before.map((room) => room.id));
    expect(before[0].kind).toBe("main");
    expect(before[0].title).toBe(MAIN_ROOM_TITLE);
  });

  it("titles the main room with the name it was given, and with the product name otherwise", () => {
    expect(build([], { main: { ...IDLE_MAIN, title: "루미" } }).rooms[0].title).toBe("루미");
    expect(build([], { main: IDLE_MAIN }).rooms[0].title).toBe(MAIN_ROOM_TITLE);
  });

  it("leaves a pinned group member inside its group", () => {
    const rooms = build(
      [session("a"), session("b", { pinned: true })],
      { overlay: overlay({ activeSessionIds: ["a", "b"], groups: [{ id: "g1", name: "G", color: "teal", memberIds: ["b"] }] }) },
    ).rooms;
    expect(rooms.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "a", "b"]);
  });

  it("orders by creation before the overlay arrives, not by activity", () => {
    const rooms = build([
      session("second", { createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }),
      session("first", { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-05T00:00:00Z" }),
    ]).rooms;
    expect(rooms.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "first", "second"]);
  });

  it("lists archived rooms after active ones, newest first", () => {
    const rooms = build(
      [session("live"), session("old", { updatedAt: "2026-01-01T00:00:00Z" }), session("recent", { updatedAt: "2026-01-03T00:00:00Z" })],
      { overlay: overlay({ activeSessionIds: ["live"], archivedSessionIds: ["old", "recent"] }) },
    ).rooms;
    expect(rooms.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "live", "recent", "old"]);
  });
});

describe("what the HUD overlay decides", () => {
  it("shows the dock and the archive, and nothing the HUD is hiding", () => {
    const result = build(
      [session("docked"), session("filed"), session("hidden")],
      { overlay: overlay({ activeSessionIds: ["docked"], archivedSessionIds: ["filed"] }) },
    );
    expect(result.rooms.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "docked", "filed"]);
    expect(result.rooms.find((room) => room.id === "filed")?.archived).toBe(true);
    expect(result.rooms.find((room) => room.id === "docked")?.archived).toBe(false);
  });

  it("takes unread from the daemon's projection and carries groups and folders through", () => {
    const result = build([session("s1", { unread: true }), session("s2")], {
      overlay: overlay({
        activeSessionIds: ["s1", "s2"],
        groups: [{ id: "g1", name: "작업", color: "blue", memberIds: ["s1"] }],
        folders: { pinned: ["/work"], recent: ["/tmp"] },
      }),
    });
    const room = result.rooms.find((item) => item.id === "s1");
    expect(room?.unread).toBe(true);
    expect(result.rooms.find((item) => item.id === "s2")?.unread).toBe(false);
    expect(room?.groupIds).toEqual(["g1"]);
    expect(result.groups).toEqual([{ id: "g1", name: "작업", color: "blue" }]);
    expect(result.folders).toEqual({ pinned: ["/work"], recent: ["/tmp"] });
  });

  it("falls back to the session's own archived flag before the overlay arrives", () => {
    const rooms = build([session("s1", { archived: true })]).rooms;
    expect(rooms.find((room) => room.id === "s1")?.archived).toBe(true);
  });

  it("never lists a session twice when it is in both overlay lists", () => {
    const result = build([session("s1")], {
      overlay: overlay({ activeSessionIds: ["s1"], archivedSessionIds: ["s1"] }),
    });
    expect(result.rooms.filter((room) => room.id === "s1")).toHaveLength(1);
  });
});

describe("preview priority", () => {
  const withEverything = (extra: Partial<PickyAgentSession>) => session("s1", {
    lastSummary: "summary line",
    finalAnswer: "final answer",
    messages: [{ id: "m1", kind: "agent_text", createdAt: "2026-01-01T00:00:00Z", text: "last reply" }],
    ...extra,
  } as Partial<PickyAgentSession>);

  const previewOf = (item: PickyAgentSession) => build([item]).rooms.find((room) => room.id === "s1")?.preview;

  it("shows a pending question before anything else", () => {
    const room = build([withEverything({
      pendingExtensionUiRequest: { id: "r1", sessionId: "s1", createdAt: "2026-01-01T00:00:00Z", requestId: "r1", method: "confirm", prompt: "이대로 진행할까요?" },
    } as Partial<PickyAgentSession>)]).rooms.find((item) => item.id === "s1");
    expect(room?.preview).toBe("이대로 진행할까요?");
    expect(room?.pendingQuestion).toBe(true);
    expect(room?.status).toBe("running");
  });

  it("ignores a notify request, which does not block on the user", () => {
    const room = build([withEverything({
      pendingExtensionUiRequest: { id: "r1", sessionId: "s1", createdAt: "2026-01-01T00:00:00Z", requestId: "r1", method: "notify", prompt: "저장했어요" },
    } as Partial<PickyAgentSession>)]).rooms.find((item) => item.id === "s1");
    expect(room?.preview).toBe("last reply");
    expect(room?.pendingQuestion).toBe(false);
  });

  it("shows the newest message, never the daemon's status line", () => {
    // Seen on a phone: every running Pickle read "Agent started".
    expect(previewOf(withEverything({ lastSummary: "Agent started" }))).toBe("last reply");
    // A turn the agent has not answered yet shows what the user asked.
    expect(previewOf(session("s1", {
      status: "running",
      lastSummary: "Agent started",
      messages: [
        { id: "m1", kind: "agent_text", createdAt: "2026-01-01T00:00:00Z", text: "older reply" },
        { id: "m2", kind: "user_text", createdAt: "2026-01-01T00:01:00Z", text: "PR 올려 줘" },
        { id: "m3", kind: "agent_activity", createdAt: "2026-01-01T00:01:05Z" },
      ],
    } as Partial<PickyAgentSession>))).toBe("PR 올려 줘");
    // A summary-only projection has no journal; the final answer stands in.
    expect(previewOf(session("s1", { lastSummary: "Completed", finalAnswer: "final answer" } as Partial<PickyAgentSession>))).toBe("final answer");
    expect(previewOf(session("s1", { lastSummary: "Agent started" } as Partial<PickyAgentSession>))).toBeUndefined();
  });

  it("reads markdown as text", () => {
    expect(truncatePreview("**머지했어요.** [#1007](https://github.com/x/y/pull/1007)의 `main` 반영을 확인했어요"))
      .toBe("머지했어요. #1007의 main 반영을 확인했어요");
    expect(truncatePreview("## 결과\n- 첫째\n> 인용")).toBe("결과 첫째 인용");
  });

  it("collapses whitespace and cuts long text to one line", () => {
    expect(truncatePreview("  두\n줄짜리   요약  ")).toBe("두 줄짜리 요약");
    const long = truncatePreview("x".repeat(400));
    expect(long).toHaveLength(160);
    expect(long?.endsWith("…")).toBe(true);
    expect(truncatePreview("   ")).toBeUndefined();
    expect(truncatePreview(undefined)).toBeUndefined();
  });
});

describe("the main room", () => {
  it("waits for input, runs, or idles", () => {
    const statusOf = (main: MainRoomInput) => build([], { main }).rooms[0].status;
    expect(statusOf(IDLE_MAIN)).toBe("idle");
    expect(statusOf({ ...IDLE_MAIN, busy: true })).toBe("running");
    expect(statusOf({ ...IDLE_MAIN, busy: true, pendingQuestion: true })).toBe("waiting_for_input");
  });

  it("previews the question it is waiting on, otherwise its last reply", () => {
    expect(build([], { main: { ...IDLE_MAIN, pendingQuestion: true, questionPrompt: "어느 쪽으로 할까요?", lastAssistantText: "했어요" } })
      .rooms[0].preview).toBe("어느 쪽으로 할까요?");
    expect(build([], { main: { ...IDLE_MAIN, lastAssistantText: "했어요" } }).rooms[0].preview).toBe("했어요");
  });

  it("is never pinned, archived or grouped", () => {
    const main = build([session("s1", { pinned: true })]).rooms[0];
    expect({ pinned: main.pinned, archived: main.archived, groupIds: main.groupIds, backgroundTasks: main.backgroundTasks })
      .toEqual({ pinned: false, archived: false, groupIds: [], backgroundTasks: 0 });
  });

  it("counts its running Tasks as background work, the way a Pickle does", () => {
    const main = build([], { main: { ...IDLE_MAIN, backgroundTasks: 2 } }).rooms[0];
    expect(main.backgroundTasks).toBe(2);
    // Tasks run in the background: they do not make the room wait for the user.
    expect(main.status).toBe("idle");
    expect(main.pendingQuestion).toBe(false);
  });

  it("needs the user for an unanswered delegation decision, exactly like a question", () => {
    const main = build([], { main: { ...IDLE_MAIN, busy: true, pendingDecision: true } }).rooms[0];
    expect(main.status).toBe("waiting_for_input");
    // The list badge, the push trigger and the badge count all read this one flag.
    expect(main.pendingQuestion).toBe(true);
  });
});

describe("background work", () => {
  it("reports the active root count so the phone can show the chip", () => {
    const rooms = build([session("s1", { asyncWorkSummary: { activeRootCount: 3 } } as Partial<PickyAgentSession>)]).rooms;
    expect(rooms.find((room) => room.id === "s1")?.backgroundTasks).toBe(3);
  });
});

describe("scheduled marks", () => {
  const run = (id: string, nextRunAt: string) => ({ id, name: id, nextRunAt });

  it("carries the Mac's Cron runs and the earliest timed message for active Pickles only", () => {
    const { rooms } = build(
      [
        session("a", {
          scheduledMessages: [
            { id: "late", text: "b", dueAt: "2026-01-02T03:00:00Z", createdAt: "2026-01-01T00:00:00Z" },
            { id: "early", text: "a", dueAt: "2026-01-02T01:00:00Z", createdAt: "2026-01-01T00:00:00Z" },
          ],
        }),
        session("b"),
        session("old", { scheduledMessages: [{ id: "m", text: "x", dueAt: "2026-01-02T01:00:00Z", createdAt: "2026-01-01T00:00:00Z" }] }),
      ],
      {
        overlay: overlay({
          activeSessionIds: ["a", "b"],
          archivedSessionIds: ["old"],
          cronSchedules: {
            a: [run("weekly", "2026-01-05T00:00:00Z"), run("once", "2026-01-03T00:00:00Z")],
            old: [run("stale", "2026-01-03T00:00:00Z")],
          },
        }),
      },
    );
    const byId = new Map(rooms.map((room) => [room.id, room]));
    expect(byId.get("a")?.nextScheduledMessageAt).toBe("2026-01-02T01:00:00Z");
    expect(byId.get("a")?.cronRuns?.map((item) => item.id)).toEqual(["once", "weekly"]);
    expect(byId.get("b")).not.toHaveProperty("cronRuns");
    expect(byId.get("b")).not.toHaveProperty("nextScheduledMessageAt");
    // An archived Pickle shows no mark, as in the Mac dock.
    expect(byId.get("old")).not.toHaveProperty("cronRuns");
    expect(byId.get("old")).not.toHaveProperty("nextScheduledMessageAt");
  });
});

describe("plan progress", () => {
  const plan = (...statuses: Array<"pending" | "in_progress" | "completed">) => ({
    todoState: {
      tasks: statuses.map((status, index) => ({ id: `t${index}`, content: `item ${index}`, status })),
      updatedAt: "2026-01-01T00:00:00Z",
    },
  });

  it("reports finished and total items for a Pickle with a plan, and nothing for one without", () => {
    const { rooms } = build([session("planned", plan("completed", "in_progress", "pending")), session("plain"), session("empty", plan())]);
    const byId = new Map(rooms.map((room) => [room.id, room]));
    expect(byId.get("planned")?.todo).toEqual({ done: 1, total: 3 });
    expect(byId.get("plain")).not.toHaveProperty("todo");
    expect(byId.get("empty")).not.toHaveProperty("todo");
  });

  it("sends only the changed row when a plan item finishes", () => {
    const before = build([session("a", plan("in_progress", "pending")), session("b")]);
    const { published } = diffRoomList(undefined, before);
    const after = build([session("a", plan("completed", "in_progress")), session("b")]);
    const { change } = diffRoomList(published, after);
    expect(change.kind).toBe("rooms");
    expect(change.kind === "rooms" ? change.rooms.map((room) => [room.id, room.todo]) : []).toEqual([["a", { done: 1, total: 2 }]]);
  });
});

describe("room order, groups and folders from the Host", () => {
  const seededLayout = (): HostDockLayout => ({
    seeded: true,
    layout: {
      entries: [
        { kind: "session", id: "a" },
        { kind: "group", group: { id: "g1", name: "  Release ", colorRaw: 2, memberSessionIDs: ["old", "c", "b"], isCollapsed: true } },
        { kind: "session", id: "pinned" },
        { kind: "group", group: { id: "g2", name: "", colorRaw: 99, memberSessionIDs: [], isCollapsed: false } },
      ],
    },
  });
  const sessions = () => [
    session("b", { createdAt: "2026-01-01T00:00:01Z" }),
    session("a", { createdAt: "2026-01-01T00:00:02Z" }),
    session("c", { createdAt: "2026-01-01T00:00:03Z" }),
    session("pinned", { pinned: true }),
    session("fresh", { createdAt: "2026-01-05T00:00:00Z" }),
    session("old", { archived: true, updatedAt: "2026-01-02T00:00:00Z" }),
    session("older", { archived: true, updatedAt: "2026-01-01T00:00:00Z" }),
  ];

  it("lists rooms in the Mac Dock's order with no app: Picky first, pinned up, group members together, unplaced last, archive newest first", () => {
    const result = buildRoomList({ sessions: new Map(sessions().map((item) => [item.id, item])), main: IDLE_MAIN, hostLayout: seededLayout() });
    expect(result.rooms.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "pinned", "a", "c", "b", "fresh", "old", "older"]);
    expect(result.rooms.find((room) => room.id === "old")).toMatchObject({ archived: true, groupIds: ["g1"] });
    expect(result.rooms.find((room) => room.id === "c")).toMatchObject({ archived: false, groupIds: ["g1"] });
    expect(result.groups).toEqual([
      { id: "g1", name: "Release", color: "blue" },
      { id: "g2", name: "Untitled", color: "gray" },
    ]);
  });

  it("takes the Host's order over the app's overlay, and still the app's Cron runs", () => {
    const cron = { id: "job", name: "Daily", nextRunAt: "2026-01-03T00:00:00Z", schedule: "0 9 * * *" };
    const result = buildRoomList({
      sessions: new Map(sessions().map((item) => [item.id, item])),
      main: IDLE_MAIN,
      hostLayout: seededLayout(),
      overlay: overlay({ activeSessionIds: ["fresh", "c", "b", "a"], groups: [], cronSchedules: { a: [cron] } }),
    });
    expect(result.rooms.map((room) => room.id).slice(0, 4)).toEqual([MAIN_ROOM_ID, "pinned", "a", "c"]);
    expect(result.rooms.find((room) => room.id === "a")?.cronRuns).toEqual([cron]);
  });

  it("uses the app's overlay while the Host has no layout the app handed over", () => {
    const result = buildRoomList({
      sessions: new Map([session("a"), session("b")].map((item) => [item.id, item])),
      main: IDLE_MAIN,
      hostLayout: { seeded: false, layout: { entries: [] } },
      overlay: overlay({ activeSessionIds: ["b", "a"] }),
    });
    expect(result.rooms.map((room) => room.id)).toEqual([MAIN_ROOM_ID, "b", "a"]);
  });

  it("gives the New Pickle sheet the Host's folders, and marks the ones that are git checkouts", () => {
    const hostFolders: HostPickleFolders = { seeded: true, pinned: ["/p"], recent: ["/r", "/repo"], frequent: ["/f"] };
    const result = buildRoomList({
      sessions: new Map(),
      main: IDLE_MAIN,
      hostFolders,
      overlay: overlay({ folders: { pinned: ["/app"], recent: [] } }),
      isRepository: (cwd) => cwd === "/repo" || cwd === "/p",
    });
    // The Host's own lists can be pinned from the phone; the app's copy cannot.
    expect(result.folders).toEqual({ pinned: ["/p"], recent: ["/r", "/repo"], frequent: ["/f"], pinnable: true, repositories: ["/p", "/repo"] });
    const unseeded = buildRoomList({ sessions: new Map(), main: IDLE_MAIN, hostFolders: { ...hostFolders, seeded: false }, overlay: overlay({ folders: { pinned: ["/app"], recent: [] } }) });
    expect(unseeded.folders).toEqual({ pinned: ["/app"], recent: [] });
  });
});

describe("archives only the app remembers", () => {
  const list = (sessions: PickyAgentSession[], dock?: HubOverlay) => buildRoomList({
    sessions: new Map(sessions.map((item) => [item.id, item])),
    main: IDLE_MAIN,
    hostLayout: { seeded: true, layout: { entries: [{ kind: "session", id: "filed" }, { kind: "session", id: "a" }] } },
    ...(dock ? { overlay: dock } : {}),
  }).rooms.filter((room) => room.id !== MAIN_ROOM_ID);
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

  it("lists the six Pickles the Mac dock shows, not the ten whose archive the daemon never recorded (reported on 0.24.4)", () => {
    const [active, appOnly, both] = [ids("active", 6), ids("app-only", 10), ids("both", 61)];
    const rooms = list(
      [...active.map((id) => session(id)), ...appOnly.map((id) => session(id)), ...both.map((id) => session(id, { archived: true }))],
      overlay({ activeSessionIds: active, archivedSessionIds: [...appOnly, ...both] }),
    );
    expect(rooms.filter((room) => !room.archived).map((room) => room.id)).toEqual(active);
    expect(rooms).toHaveLength(77);
  });

  it("keeps a Pickle the daemon restored in the active list, whatever an older app list says", () => {
    const rooms = list([session("a"), session("filed", { archived: false })], overlay({ activeSessionIds: ["a"], archivedSessionIds: ["filed"] }));
    expect(rooms.map((room) => [room.id, room.archived])).toEqual([["filed", false], ["a", false]]);
  });

  it("goes by the daemon's record alone without the app", () => {
    const rooms = list([session("a"), session("filed", { archived: true })]);
    expect(rooms.map((room) => [room.id, room.archived])).toEqual([["a", false], ["filed", true]]);
  });

  it("answers callers that must not wake an archived Pickle by the same rule", () => {
    const stale = overlay({ archivedSessionIds: ["s"] });
    expect(pickleArchivedState("s", session("s"), stale)).toBe(true);
    expect(pickleArchivedState("s", session("s", { archived: false }), stale)).toBe(false);
    expect(pickleArchivedState("s", undefined, stale)).toBe(true);
    expect(pickleArchivedState("s", undefined, undefined)).toBeUndefined();
  });
});
