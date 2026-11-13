import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingSummaryRequest } from "../domain/meeting.js";
import { createMeetingBriefer, createMeetingMaterialReader, createMeetingCalendar, createMeetingCandidateFinder, createMeetingSummarizer } from "./meeting-summary-link.js";
import {
  DEFAULT_MEETING_BRIEFING_TIMEOUT_MS, DEFAULT_MEETING_CALENDAR_TIMEOUT_MS, DEFAULT_MEETING_CANDIDATES_TIMEOUT_MS, DEFAULT_MEETING_SUMMARY_TIMEOUT_MS, PrimaryClientLink, type PickleCreationHandler,
} from "./primary-client-link.js";
import type { UpstreamSocketHandlers } from "./upstream-link.js";

/** The primary's side of one connection: it answers `getCoreSettings` with whatever `settings` holds. */
interface PrimaryConnection {
  handlers: UpstreamSocketHandlers;
  sent: Array<Record<string, unknown> & { type: string }>;
}

function snapshot(model: string, thinking: string, extra: Record<string, unknown> = {}): string {
  const settings = { "pickleAgent.model": model, "pickleAgent.thinkingLevel": thinking, "mainAgent.model": "ignored", ...extra };
  return JSON.stringify({ id: "event", protocolVersion: "x", type: "coreSettingsSnapshot", settings, unsetKeys: [], revision: 1 });
}

function setup(options: { answers?: boolean; createPickle?: PickleCreationHandler; log?: (event: string) => void } = {}) {
  const connections: PrimaryConnection[] = [];
  let model = "provider/first";
  let thinking = "high";
  let port: number | undefined = 1000;
  const settings = new PrimaryClientLink({
    connector: (_target, handlers) => {
      const connection: PrimaryConnection = { handlers, sent: [] };
      connections.push(connection);
      return {
        send: (text) => {
          const command = JSON.parse(text) as PrimaryConnection["sent"][number];
          connection.sent.push(command);
          if (command.type === "getCoreSettings" && options.answers !== false) handlers.onMessage(snapshot(model, thinking));
        },
        close: () => {},
      };
    },
    primaryPort: () => port,
    ...(options.createPickle ? { createPickle: options.createPickle } : {}),
    ...(options.log ? { log: options.log } : {}),
    refreshTimeoutMs: 500,
  });
  const hello = JSON.stringify({ type: "hello" });
  return {
    settings,
    connections,
    connectPrimary: () => { settings.start(); connections.at(-1)?.handlers.onMessage(hello); },
    setValues: (nextModel: string, nextThinking: string) => { model = nextModel; thinking = nextThinking; },
    setPort: (next: number | undefined) => { port = next; },
  };
}

afterEach(() => { vi.useRealTimers(); });

describe("the Host's view of the primary's Pickle model and thinking level", () => {
  it("knows nothing until the primary has answered, then reads the model and thinking level from its first answer", () => {
    const { settings, connections } = setup();
    expect(settings.current()).toBeUndefined();
    settings.start();
    expect(settings.current()).toBeUndefined();
    connections[0]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    expect(connections[0]?.sent.map((command) => command.type)).toEqual(["getCoreSettings"]);
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
  });

  it("treats an empty model and an automatic thinking level as not set", () => {
    const { settings, connectPrimary, setValues } = setup();
    setValues("  ", "automatic");
    connectPrimary();
    expect(settings.current()).toEqual({});
  });

  it("reads the new-Pickle completion notification defaults from the same snapshots, and knows none until the primary reports them", () => {
    const { settings, connections, connectPrimary } = setup();
    connectPrimary();
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(snapshot("provider/first", "high", {
      "notifications.newPicklesNotifyMainOnCompletion": true,
      "notifications.newPicklesNotifyMacOSOnCompletion": false,
    }));
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
  });

  it("reads the notification defaults even when the snapshot carries no model or thinking level", () => {
    const { settings, connections, connectPrimary } = setup({ answers: false });
    connectPrimary();
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(JSON.stringify({
      type: "coreSettingsSnapshot",
      settings: { "notifications.newPicklesNotifyMainOnCompletion": true, "notifications.newPicklesNotifyMacOSOnCompletion": false },
    }));
    expect(settings.current()).toEqual({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
  });

  it("says once, until it reads them again, that the notification defaults could not be read", async () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    const { connections, connectPrimary } = setup({ log: (event) => logged.push(event) });
    connectPrimary(); // the primary answers with a snapshot that carries no notification defaults
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(snapshot("provider/first", "high"));
    expect(logged).toHaveLength(1);

    handlers.onMessage(snapshot("provider/first", "high", {
      "notifications.newPicklesNotifyMainOnCompletion": true,
      "notifications.newPicklesNotifyMacOSOnCompletion": true,
    }));
    expect(logged).toHaveLength(1);
    handlers.onMessage(snapshot("provider/first", "high"));
    expect(logged).toHaveLength(2);

    // A primary that does not answer within the bound leaves the defaults unknown as well.
    const silentLogged: string[] = [];
    const silent = setup({ answers: false, log: (event) => silentLogged.push(event) });
    silent.connectPrimary();
    const refreshed = silent.settings.refresh();
    await vi.advanceTimersByTimeAsync(500);
    await refreshed;
    expect(silentLogged).toHaveLength(1);
  });

  it("keeps the newest broadcast, and ignores the projection frames and garbage the primary also sends", () => {
    const { settings, connections, connectPrimary } = setup();
    connectPrimary();
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(JSON.stringify({ type: "sessionProjectionTransaction", settings: { "pickleAgent.model": "wrong" } }));
    handlers.onMessage("not json at all");
    handlers.onMessage(JSON.stringify({ type: "coreSettingsSnapshot", settings: { "pickleAgent.model": 5 } }));
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
    handlers.onMessage(snapshot("provider/second", "automatic"));
    expect(settings.current()).toEqual({ model: "provider/second" });
  });

  it("asks again when it has to reconnect, so a restarted primary's settings replace the old ones", () => {
    vi.useFakeTimers();
    const { settings, connections, connectPrimary, setValues } = setup();
    connectPrimary();
    setValues("provider/after-restart", "low");
    connections[0]?.handlers.onClose();
    vi.advanceTimersByTime(100);
    connections[1]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    expect(settings.current()).toEqual({ model: "provider/after-restart", thinkingLevel: "low" });
  });

  it("refresh waits for the primary's answer, so a change made a moment ago is in the value it returns", async () => {
    const { settings, connectPrimary, setValues } = setup();
    connectPrimary();
    setValues("provider/just-changed", "medium");
    await settings.refresh();
    expect(settings.current()).toEqual({ model: "provider/just-changed", thinkingLevel: "medium" });
  });

  it("refresh waits for a connection that is still opening, so the first Pickle after launch gets the primary's value", async () => {
    const { settings, connections } = setup();
    settings.start(); // no hello yet
    let done = false;
    const refreshed = settings.refresh().then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    connections[0]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    await refreshed;
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
  });

  it("refresh gives up after its bound when the primary does not answer, and at once when there is no connection", async () => {
    vi.useFakeTimers();
    const silent = setup({ answers: false });
    silent.connectPrimary();
    let done = false;
    void silent.settings.refresh().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);

    const unconnected = setup();
    await expect(unconnected.settings.refresh()).resolves.toBeUndefined();
  });

  it("stops reading when the Host stops it", () => {
    const { settings, connections, connectPrimary } = setup();
    connectPrimary();
    settings.stop();
    connections[0]?.handlers.onMessage(snapshot("provider/late", "low"));
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
  });
});

describe("the Host's client link to the primary", () => {
  const creationRequest = (fields: Record<string, unknown> = {}): string => JSON.stringify({
    id: "event-1", protocolVersion: "x", type: "pickleCreationRequested", requestId: "creation-1",
    context: { id: "context-1", cwd: "/work" }, title: "Review", instructions: "Look", cwd: "/work", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false,
    ...fields,
  });

  it("registers as a core client that holds pickleCreation on every connection, before it asks for the settings", () => {
    vi.useFakeTimers();
    const { connections, connectPrimary } = setup({ createPickle: async () => ({ sessionId: "s", title: "t" }) });
    connectPrimary();
    expect(connections[0]?.sent.map((command) => command.type)).toEqual(["registerAppCapabilities", "getCoreSettings"]);
    expect(connections[0]?.sent[0]).toMatchObject({ capabilities: ["pickleCreation"], profile: "core" });

    // A primary that restarted knows nothing of the earlier registration.
    connections[0]?.handlers.onClose();
    vi.advanceTimersByTime(100);
    connections[1]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    expect(connections[1]?.sent.map((command) => command.type)).toEqual(["registerAppCapabilities", "getCoreSettings"]);
  });

  it("registers nothing when it has no way to create a Pickle", () => {
    const { connections, connectPrimary } = setup();
    connectPrimary();
    expect(connections[0]?.sent.map((command) => command.type)).toEqual(["getCoreSettings"]);
  });

  it("hands the primary's request to the creator and answers it with the session the creator made", async () => {
    const created: unknown[] = [];
    const { connections, connectPrimary } = setup({
      createPickle: async (request) => {
        created.push(request);
        return { sessionId: "session-new", title: "Review", cwd: "/work", session: { id: "session-new", title: "Review", status: "running" } as never };
      },
    });
    connectPrimary();

    connections[0]?.handlers.onMessage(creationRequest());
    await vi.waitFor(() => expect(connections[0]?.sent.at(-1)?.type).toBe("completePickleCreation"));

    expect(created).toEqual([{ context: { id: "context-1", cwd: "/work" }, title: "Review", instructions: "Look", cwd: "/work", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false }]);
    expect(connections[0]?.sent.at(-1)).toMatchObject({ requestId: "creation-1", createdSessionId: "session-new", title: "Review", cwd: "/work", session: { id: "session-new" } });
  });

  it("passes a blank Pickle's request on as empty, and answers a creation that failed with its reason", async () => {
    const created: unknown[] = [];
    const { connections, connectPrimary } = setup({ createPickle: async (request) => { created.push(request); throw new Error("The daemon for this session could not be started: boom"); } });
    connectPrimary();

    connections[0]?.handlers.onMessage(creationRequest({ title: undefined, instructions: undefined, empty: true }));
    await vi.waitFor(() => expect(connections[0]?.sent.at(-1)?.type).toBe("completePickleCreation"));

    expect(created).toMatchObject([{ empty: true }]);
    expect(connections[0]?.sent.at(-1)).toMatchObject({ requestId: "creation-1", errorMessage: "The daemon for this session could not be started: boom" });
    expect(connections[0]?.sent.at(-1)).not.toHaveProperty("createdSessionId");
  });
});

describe("the user's default Pickle folder", () => {
  const withFolder = (folder: unknown): string => JSON.stringify({ id: "event", protocolVersion: "x", type: "coreSettingsSnapshot", settings: { "pickleAgent.model": "", "pickleAgent.thinkingLevel": "automatic", "pickleAgent.defaultCwd": folder }, unsetKeys: [], revision: 1 });

  it("is reported the first time it is read and whenever it changes, and not again while it stays the same", () => {
    const folders: string[] = [];
    const connections: Array<{ onMessage: (text: string) => void }> = [];
    const link = new PrimaryClientLink({
      connector: (_target, handlers) => { connections.push(handlers); return { send: () => {}, close: () => {} }; },
      primaryPort: () => 1000,
      onDefaultCwd: (cwd) => { folders.push(cwd); },
    });
    link.start();
    connections[0]!.onMessage(JSON.stringify({ type: "hello" }));

    connections[0]!.onMessage(withFolder("/work/one"));
    connections[0]!.onMessage(withFolder("/work/one"));
    connections[0]!.onMessage(withFolder("/work/two"));
    // A snapshot with no usable folder changes nothing.
    connections[0]!.onMessage(withFolder("  "));
    connections[0]!.onMessage(withFolder(7));

    expect(folders).toEqual(["/work/one", "/work/two"]);
  });
});

describe("the meeting summarizer over the primary link", () => {
  const request: MeetingSummaryRequest = { meetingId: "meeting-1", title: "Weekly sync", attendees: ["Minji Kim"], transcript: "[00:12] them: I will send the sheet.", keptActions: ["Book the room"] };
  const notes = { summary: "A short sync.", decisions: [], actions: [{ title: "Send the sheet", kind: "draft", evidenceMs: 12_000, quote: "I will send the sheet." }] };

  function summarizerSetup() {
    const connections: PrimaryConnection[] = [];
    const link = new PrimaryClientLink({
      connector: (_target, handlers) => {
        const connection: PrimaryConnection = { handlers, sent: [] };
        connections.push(connection);
        return { send: (text) => { connection.sent.push(JSON.parse(text) as PrimaryConnection["sent"][number]); }, close: () => {} };
      },
      primaryPort: () => 1000,
    });
    const summarizer = createMeetingSummarizer(link);
    const connect = (): PrimaryConnection => { link.start(); connections.at(-1)?.handlers.onMessage(JSON.stringify({ type: "hello" })); return connections.at(-1) as PrimaryConnection; };
    const answer = (connection: PrimaryConnection, commandId: string, body: Record<string, unknown>): void => {
      connection.handlers.onMessage(JSON.stringify({ id: "event", protocolVersion: "x", timestamp: "2026-11-05T09:00:00.000Z", type: "meetingSummaryResult", commandId, ...body }));
    };
    const askedIds = (connection: PrimaryConnection): string[] => connection.sent.filter((command) => command.type === "summarizeMeetingTranscript").map((command) => command.id as string);
    return { connections, summarizer, connect, answer, askedIds };
  }

  afterEach(() => { vi.useRealTimers(); });

  it("sends the request over the existing connection and resolves each caller with the answer carrying its own command id", async () => {
    const { summarizer, connect, answer, askedIds } = summarizerSetup();
    const connection = connect();
    const first = summarizer.summarize(request);
    const second = summarizer.summarize({ ...request, meetingId: "meeting-2" });
    const [firstId, secondId] = askedIds(connection) as [string, string];
    expect(connection.sent.find((command) => command.id === firstId)).toMatchObject({ meetingId: "meeting-1", transcript: request.transcript, keptActions: ["Book the room"], attendees: ["Minji Kim"] });
    expect(connection.sent.find((command) => command.id === secondId)).toMatchObject({ meetingId: "meeting-2" });

    answer(connection, "someone-elses-command", { ok: true, result: { summary: "ignored", decisions: [], actions: [] } });
    answer(connection, secondId, { ok: true, result: { ...notes, summary: "Second." } });
    answer(connection, firstId, { ok: true, result: notes });
    expect(await second).toMatchObject({ summary: "Second." });
    expect(await first).toEqual(notes);
  });

  it("rejects with the primary's reason when it answers ok: false", async () => {
    const { summarizer, connect, answer, askedIds } = summarizerSetup();
    const connection = connect();
    const pending = summarizer.summarize(request);
    answer(connection, askedIds(connection)[0] as string, { ok: false, error: "The model returned an error." });
    await expect(pending).rejects.toThrow("The model returned an error.");
  });

  it("rejects an answer that is not a valid result instead of handing it on", async () => {
    const { summarizer, connect, answer, askedIds } = summarizerSetup();
    const connection = connect();
    const pending = summarizer.summarize(request);
    answer(connection, askedIds(connection)[0] as string, { ok: true, result: { summary: "No actions list." } });
    await expect(pending).rejects.toThrow(/expected shape/);
  });

  it("rejects after the timeout, and an answer that comes later changes nothing", async () => {
    vi.useFakeTimers();
    const { summarizer, connect, answer, askedIds } = summarizerSetup();
    const connection = connect();
    const pending = summarizer.summarize(request);
    const settled = expect(pending).rejects.toThrow(/did not answer .* within 180 seconds/);
    await vi.advanceTimersByTimeAsync(DEFAULT_MEETING_SUMMARY_TIMEOUT_MS);
    await settled;
    expect(() => answer(connection, askedIds(connection)[0] as string, { ok: true, result: notes })).not.toThrow();
  });

  it("rejects at once while there is no connection to the primary", async () => {
    const { summarizer, connect, askedIds } = summarizerSetup();
    await expect(summarizer.summarize(request)).rejects.toThrow(/not reachable/);
    const connection = connect();
    expect(askedIds(connection)).toEqual([]);
  });

  it("rejects a request in flight when the connection drops, and a request on the next connection works", async () => {
    vi.useFakeTimers();
    const { connections, summarizer, connect, answer, askedIds } = summarizerSetup();
    const first = connect();
    const lost = summarizer.summarize(request);
    const rejected = expect(lost).rejects.toThrow(/connection to the primary closed/);
    first.handlers.onClose();
    await rejected;

    await vi.advanceTimersByTimeAsync(100);
    connections[1]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    const again = summarizer.summarize(request);
    answer(connections[1] as PrimaryConnection, askedIds(connections[1] as PrimaryConnection)[0] as string, { ok: true, result: notes });
    expect(await again).toEqual(notes);
  });

  it("stops waiting when the caller aborts", async () => {
    const { summarizer, connect } = summarizerSetup();
    connect();
    const controller = new AbortController();
    const pending = summarizer.summarize(request, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
  });
});

describe("the step 2 meeting links over the primary link", () => {
  function setupLinks() {
    const connections: PrimaryConnection[] = [];
    const link = new PrimaryClientLink({
      connector: (_target, handlers) => {
        const connection: PrimaryConnection = { handlers, sent: [] };
        connections.push(connection);
        return { send: (text) => { connection.sent.push(JSON.parse(text) as PrimaryConnection["sent"][number]); }, close: () => {} };
      },
      primaryPort: () => 1000,
    });
    link.start();
    const connection = connections[0] as PrimaryConnection;
    connection.handlers.onMessage(JSON.stringify({ type: "hello" }));
    const lastId = (type: string): string => connection.sent.filter((command) => command.type === type).at(-1)?.id as string;
    const answer = (type: string, commandId: string, body: Record<string, unknown>): void => {
      connection.handlers.onMessage(JSON.stringify({ id: "event", protocolVersion: "x", timestamp: "2026-11-05T09:00:00.000Z", type, commandId, ...body }));
    };
    return { link, connection, lastId, answer, calendar: createMeetingCalendar(link), briefer: createMeetingBriefer(link), finder: createMeetingCandidateFinder(link) };
  }
  const range = { from: "2026-11-05T00:00:00.000Z", to: "2026-11-12T00:00:00.000Z" };
  const event = { ref: "google:e1", title: "Sync", start: "2026-11-06T10:00:00+09:00", allDay: false, status: "confirmed", attendees: [{ name: "Minji Kim", self: false }] };
  const briefing = { meetingId: "m1", title: "Sync", start: "2026-11-06T10:00:00+09:00", attendees: ["Minji Kim"], pastMeetings: [] };
  const candidates = { meetingId: "m1", title: "Sync", attendees: [], recent: "[00:12] them: I will send it.", known: ["Book the room"] };

  afterEach(() => { vi.useRealTimers(); });

  it("lists the calendar: sends the range, and resolves with the validated events and the connected flag", async () => {
    const { connection, calendar, lastId, answer } = setupLinks();
    const pending = calendar.listEvents(range);
    expect(connection.sent.at(-1)).toMatchObject({ type: "listMeetingCalendarEvents", ...range });
    answer("meetingCalendarEventsResult", lastId("listMeetingCalendarEvents"), { ok: true, connected: true, events: [event] });
    expect(await pending).toEqual({ connected: true, events: [event] });

    const none = calendar.listEvents(range);
    answer("meetingCalendarEventsResult", lastId("listMeetingCalendarEvents"), { ok: true, connected: false, events: [] });
    expect(await none).toEqual({ connected: false, events: [] });
  });

  it("rejects a calendar answer with a malformed event and one without the connected flag", async () => {
    const { calendar, lastId, answer } = setupLinks();
    const bad = calendar.listEvents(range);
    answer("meetingCalendarEventsResult", lastId("listMeetingCalendarEvents"), { ok: true, connected: true, events: [{ ...event, status: "maybe" }] });
    await expect(bad).rejects.toThrow(/expected shape/);
    const missing = calendar.listEvents(range);
    answer("meetingCalendarEventsResult", lastId("listMeetingCalendarEvents"), { ok: true, events: [] });
    await expect(missing).rejects.toThrow(/expected shape/);
  });

  it("writes a briefing and finds candidates, each answered by its own command id and reply type", async () => {
    const { connection, briefer, finder, lastId, answer } = setupLinks();
    const brief = briefer.brief(briefing);
    const find = finder.find(candidates);
    expect(connection.sent.find((command) => command.type === "composeMeetingBriefing")).toMatchObject({ meetingId: "m1", attendees: ["Minji Kim"], pastMeetings: [] });
    expect(connection.sent.find((command) => command.type === "findMeetingActionCandidates")).toMatchObject({ recent: candidates.recent, known: ["Book the room"] });
    // An answer of the wrong type for a known command id is not an answer.
    answer("meetingBriefingResult", lastId("findMeetingActionCandidates"), { ok: true, result: { body: "wrong" } });
    answer("meetingCandidatesResult", lastId("findMeetingActionCandidates"), { ok: true, result: { candidates: [{ atMs: 12_000, title: "Send it" }] } });
    answer("meetingBriefingResult", lastId("composeMeetingBriefing"), { ok: true, result: { body: "**Who and when**" } });
    expect(await find).toEqual({ candidates: [{ atMs: 12_000, title: "Send it" }] });
    expect(await brief).toEqual({ body: "**Who and when**" });
  });

  it("reads a material's link: a page that was read and one that could not be are both answers, and ok: false rejects", async () => {
    const { link, connection, lastId, answer } = setupLinks();
    const reader = createMeetingMaterialReader(link);
    const request = { meetingId: "m1", url: "https://example.atlassian.net/browse/PAY-481", title: "Sync", attendees: ["Minji Kim"] };

    const read = reader.read(request);
    expect(connection.sent.at(-1)).toMatchObject({ type: "readMeetingMaterial", ...request });
    answer("meetingMaterialResult", lastId("readMeetingMaterial"), { ok: true, result: { title: "PAY-481", text: "- 15% to 10%" } });
    expect(await read).toEqual({ title: "PAY-481", text: "- 15% to 10%" });

    const unread = reader.read(request);
    answer("meetingMaterialResult", lastId("readMeetingMaterial"), { ok: true, result: { failure: "noTool" } });
    expect(await unread).toEqual({ failure: "noTool" });

    const failed = reader.read(request);
    answer("meetingMaterialResult", lastId("readMeetingMaterial"), { ok: false, error: "Meeting notes are not available on this daemon" });
    await expect(failed).rejects.toThrow("not available");
  });

  it("rejects with the primary's reason on ok: false, and on an empty briefing or too many candidates", async () => {
    const { briefer, finder, lastId, answer } = setupLinks();
    const failed = briefer.brief(briefing);
    answer("meetingBriefingResult", lastId("composeMeetingBriefing"), { ok: false, error: "The model's briefing was empty." });
    await expect(failed).rejects.toThrow("The model's briefing was empty.");
    const empty = briefer.brief(briefing);
    answer("meetingBriefingResult", lastId("composeMeetingBriefing"), { ok: true, result: { body: "" } });
    await expect(empty).rejects.toThrow(/expected shape/);
    const many = finder.find(candidates);
    answer("meetingCandidatesResult", lastId("findMeetingActionCandidates"), { ok: true, result: { candidates: Array.from({ length: 11 }, (_, index) => ({ atMs: 0, title: `t${index}` })) } });
    await expect(many).rejects.toThrow(/expected shape/);
  });

  it("gives up after 30 seconds for the calendar, 120 for a briefing, and 45 for candidates", async () => {
    vi.useFakeTimers();
    const { calendar, briefer, finder } = setupLinks();
    const settled = [
      expect(calendar.listEvents(range)).rejects.toThrow(/did not answer the calendar listing within 30 seconds/),
      expect(briefer.brief(briefing)).rejects.toThrow(/did not answer the meeting briefing within 120 seconds/),
      expect(finder.find(candidates)).rejects.toThrow(/did not answer the action candidate search within 45 seconds/),
    ];
    expect([DEFAULT_MEETING_CALENDAR_TIMEOUT_MS, DEFAULT_MEETING_BRIEFING_TIMEOUT_MS, DEFAULT_MEETING_CANDIDATES_TIMEOUT_MS]).toEqual([30_000, 120_000, 45_000]);
    await vi.advanceTimersByTimeAsync(DEFAULT_MEETING_BRIEFING_TIMEOUT_MS);
    await Promise.all(settled);
  });

  it("rejects at once while the primary is not connected, and when the connection drops mid-request", async () => {
    const down = new PrimaryClientLink({ connector: () => ({ send: () => {}, close: () => {} }), primaryPort: () => undefined });
    await expect(createMeetingCalendar(down).listEvents(range)).rejects.toThrow(/not reachable/);
    await expect(createMeetingBriefer(down).brief(briefing)).rejects.toThrow(/not reachable/);
    await expect(createMeetingCandidateFinder(down).find(candidates)).rejects.toThrow(/not reachable/);

    const { connection, briefer } = setupLinks();
    const lost = briefer.brief(briefing);
    const rejected = expect(lost).rejects.toThrow(/connection to the primary closed/);
    connection.handlers.onClose();
    await rejected;
  });
});
