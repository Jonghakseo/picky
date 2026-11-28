import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { MeetingSummaryResultSchema, type CalendarEvent, type MeetingSummaryRequest } from "../../domain/meeting.js";
import type { EventPayload } from "../slice-contract.js";
import { meetingNotesCommandHandlers, MEETING_NOTES_UNAVAILABLE } from "./handlers.js";
import { mockMeetingNotesCompleter } from "./mock-completer.js";
import { MeetingNotesService, type MeetingNotesCompleter, type MeetingWorkerTasks } from "./summary-service.js";

const TRANSCRIPT = [
  "[00:05] me: Thanks for joining, everyone.",
  "[00:12] them: I will send the pricing sheet to Minji by Friday.",
  "[01:30] me: Please book the review room for next week.",
].join("\n");

const REQUEST: MeetingSummaryRequest = {
  meetingId: "meeting-1",
  title: "Weekly sync",
  attendees: ["Minji Kim"],
  transcript: TRANSCRIPT,
  keptActions: ["Book the review room"],
};

/** The model's tool arguments, as strict providers send them: optional fields are present and null. */
function notes(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    suggestedTitle: null,
    summary: "Pricing and the review room.",
    decisions: ["Share pricing by Friday."],
    actions: [{ title: "Send the pricing sheet to Minji by Friday", owner: "me", ownerName: null, time: "00:12", quote: "I will send the pricing sheet to Minji by Friday." }],
    ...overrides,
  });
}

function fixedCompleter(reply: string | Error, seen: Array<{ prompt: string; signal?: AbortSignal }> = []): MeetingNotesCompleter {
  return {
    complete: async (input) => {
      seen.push({ prompt: input.prompt, ...(input.signal ? { signal: input.signal } : {}) });
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

class FakeSocket extends EventEmitter {}

/** Runs the command through the slice's handler and returns what the asking socket was sent. */
async function ask(service: MeetingNotesService | undefined, socket = new FakeSocket(), memo?: string): Promise<EventPayload[]> {
  const sent: EventPayload[] = [];
  const handlers = meetingNotesCommandHandlers({
    socket: socket as unknown as WebSocket,
    ...(service ? { meetingNotes: service } : {}),
    send: (_socket, event) => { sent.push(event); },
  });
  await handlers.summarizeMeetingTranscript({
    id: "cmd-1", protocolVersion: "2026-08-25", type: "summarizeMeetingTranscript",
    meetingId: REQUEST.meetingId, title: REQUEST.title, attendees: REQUEST.attendees, transcript: REQUEST.transcript, keptActions: REQUEST.keptActions,
    ...(memo ? { memo } : {}),
  });
  return sent;
}

describe("summarizeMeetingTranscript", () => {
  it("answers the asking socket with validated notes, an action's evidence taken from the line it quotes", async () => {
    const [event, ...rest] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      // The model's time is wrong; the quote really is on the 00:12 line, so that line's time wins.
      { title: "Send the pricing sheet to Minji by Friday", owner: "me", time: "09:99", quote: "I will send the pricing sheet to Minji by Friday." },
    ] })) }));
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ type: "meetingSummaryResult", commandId: "cmd-1", ok: true });
    const result = MeetingSummaryResultSchema.parse((event as { result: unknown }).result);
    expect(result.actions).toEqual([{ title: "Send the pricing sheet to Minji by Friday", owner: "me", evidenceMs: 12_000, quote: "I will send the pricing sheet to Minji by Friday." }]);
    expect(result.suggestedTitle).toBeUndefined();
  });

  it("keeps an action whose quote is not in the transcript, but drops the invented quote", async () => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      { title: "Send the pricing sheet", owner: "unknown", time: "1:02:03", quote: "Something nobody said." },
    ] })) }));
    expect((event as { result: { actions: unknown[] } }).result.actions).toEqual([{ title: "Send the pricing sheet", owner: "unknown", evidenceMs: 3_723_000 }]);
  });

  it("keeps who does each action: a name only for someone else, and an owner outside the contract as not known", async () => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      { title: "Send the pricing sheet", owner: "other", ownerName: " Minji ", time: null, quote: null },
      { title: "Book the venue", owner: "me", ownerName: "Minji", time: null, quote: null },
      { title: "Check the budget", owner: "email", ownerName: null, time: null, quote: null },
      { title: "Call the vendor", owner: "other", ownerName: null, time: null, quote: null },
    ] })) }));
    expect((event as { result: { actions: unknown[] } }).result.actions).toEqual([
      { title: "Send the pricing sheet", owner: "other", ownerName: "Minji" },
      { title: "Book the venue", owner: "me" },
      { title: "Check the budget", owner: "unknown" },
      { title: "Call the vendor", owner: "other" },
    ]);
  });

  it("does not repeat an action the Host already keeps, even when the model lists it again", async () => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      { title: "book the review  room", owner: "me", time: "01:30", quote: "Please book the review room for next week." },
      { title: "Send the pricing sheet", owner: "me", time: null, quote: null },
    ] })) }));
    expect((event as { result: { actions: Array<{ title: string }> } }).result.actions.map((action) => action.title)).toEqual(["Send the pricing sheet"]);
  });

  it.each([
    ["prose instead of tool arguments", "Here are your notes!", /not valid JSON/],
    ["a reply without a summary", JSON.stringify({ decisions: [], actions: [] }), /expected shape/],
  ])("answers ok: false for %s", async (_name, reply, message) => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(reply) }));
    expect(event).toMatchObject({ type: "meetingSummaryResult", commandId: "cmd-1", ok: false });
    expect((event as { error: string }).error).toMatch(message);
    expect(event).not.toHaveProperty("result");
  });

  it("answers ok: false with the model's own error text when the completion fails", async () => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(new Error("The model returned an error.")) }));
    expect(event).toMatchObject({ ok: false, error: "The model returned an error." });
  });

  it("answers ok: false on a daemon that has no summarizer", async () => {
    expect(await ask(undefined)).toEqual([{ type: "meetingSummaryResult", commandId: "cmd-1", ok: false, error: MEETING_NOTES_UNAVAILABLE }]);
  });

  it("stops the model call when the asking socket closes", async () => {
    const seen: Array<{ prompt: string; signal?: AbortSignal }> = [];
    const socket = new FakeSocket();
    const pending = ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }), socket);
    socket.emit("close");
    await pending;
    expect(seen[0]?.signal?.aborted).toBe(true);
    expect(socket.listenerCount("close")).toBe(0);
  });

  it("answers an empty transcript with empty notes and no model call", async () => {
    const seen: Array<{ prompt: string }> = [];
    const result = await new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }).summarize({ ...REQUEST, transcript: "  \n" });
    expect(result).toEqual({ summary: "", decisions: [], actions: [] });
    expect(seen).toEqual([]);
  });
});

describe("what the model is asked", () => {
  it("gets the attendees, the kept actions, and the whole transcript when it fits the budget", async () => {
    const seen: Array<{ prompt: string }> = [];
    await new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }).summarize(REQUEST);
    const prompt = seen[0]?.prompt ?? "";
    expect(prompt).toContain("- Minji Kim");
    expect(prompt).toContain("- Book the review room");
    expect(prompt).toContain(TRANSCRIPT);
    expect(prompt).not.toContain("omitted");
  });

  it("gets the user's memo document as it is, apart from the transcript, with the time convention told", async () => {
    const seen: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }), new FakeSocket(), "# Budget\n- 00:40 Minji owns the budget\n- [x] Send the deck to Joon");
    const prompt = seen[0]?.prompt ?? "";
    const memoSection = prompt.slice(0, prompt.indexOf("Transcript:"));
    expect(memoSection).toContain("The user's own memo (Markdown; a line that starts with mm:ss was written at that time of the recording)");
    expect(memoSection).toContain("# Budget\n- 00:40 Minji owns the budget\n- [x] Send the deck to Joon");
    expect(prompt).toContain(TRANSCRIPT);
  });

  it("cuts a very long memo and says the rest was cut, keeping the start", async () => {
    const seen: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }), new FakeSocket(), `- first line\n${"가".repeat(9_000)}\n- last line`);
    const prompt = seen[0]?.prompt ?? "";
    const section = prompt.slice(prompt.indexOf("The user's own memo"), prompt.indexOf("Transcript:"));
    expect(section).toContain("- first line");
    expect(section).not.toContain("last line");
    expect(section).toContain("the rest of the memo was cut");
    expect(section.length).toBeLessThan(8400);
  });

  it("gets the user's context and the memories about its people and names, as background apart from the transcript", async () => {
    const seen: Array<{ prompt: string }> = [];
    const entry = (memoryId: string, title: string, content: string) => ({ memoryId, scope: "user", projectId: null, topic: "misc", title, content, tier: "note" }) as const;
    const entries = [
      entry("a", "Minji", "Minji Kim owns the budget."),
      entry("b", "Altos", "Altos is a payments customer; their PM is Joon."),
      entry("c", "Tea", "Likes green tea."),
    ];
    const service = new MeetingNotesService({ completer: fixedCompleter(notes(), seen), memory: { list: async () => ({ entries: [...entries] }) } });

    await service.summarize({ ...REQUEST, context: "Altos, 결제 연동 B안\nJoon is their PM" });

    const prompt = seen[0]!.prompt;
    const background = prompt.slice(0, prompt.indexOf("Transcript:"));
    expect(background).toContain("<context>\nAltos, 결제 연동 B안\nJoon is their PM\n</context>");
    expect(background).toContain("- Minji: Minji Kim owns the budget.");
    expect(background).toContain("- Altos: Altos is a payments customer");
    expect(prompt).not.toContain("green tea");
  });

  it("writes without context or memories when there are none or memory cannot be read", async () => {
    const seen: Array<{ prompt: string }> = [];
    await new MeetingNotesService({ completer: fixedCompleter(notes(), seen), memory: { list: async () => { throw new Error("unreadable"); } } }).summarize(REQUEST);
    expect(seen[0]!.prompt).not.toContain("<context>");
    expect(seen[0]!.prompt).not.toContain("user's memory says");
  });

  it("gets the meeting's materials with their text, apart from the transcript, and none when there are none", async () => {
    const seen: Array<{ prompt: string }> = [];
    const service = new MeetingNotesService({ completer: fixedCompleter(notes(), seen) });
    await service.summarize({ ...REQUEST, materials: [{ title: "가격 인상안 v3", url: "https://www.notion.so/price-plan", text: "- 연간 12% 인상" }, { title: "계약 조건", text: "갱신일 2027-01-15" }] });
    const prompt = seen[0]!.prompt;
    expect(prompt).toContain("<materials>");
    expect(prompt).toContain("1. 가격 인상안 v3 (https://www.notion.so/price-plan)\n   - 연간 12% 인상");
    expect(prompt).toContain("2. 계약 조건\n   갱신일 2027-01-15");
    expect(prompt.indexOf("<materials>")).toBeLessThan(prompt.indexOf("<transcript>"));

    await service.summarize(REQUEST);
    expect(seen[1]!.prompt).not.toContain("<materials>");
  });

  it("has no memo section when there is no memo", async () => {
    const seen: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }));
    expect(seen[0]?.prompt).not.toContain("own memo");
  });

  it("keeps the start and the end of a long transcript, samples the middle, and says so", async () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `[${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}] them: line ${index} ${"x".repeat(40)}`);
    const seen: Array<{ prompt: string }> = [];
    await new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [] }), seen), transcriptTokenBudget: 3_000 }).summarize({ ...REQUEST, transcript: lines.join("\n") });
    const prompt = seen[0]?.prompt ?? "";
    expect(prompt).toContain("line 0 ");
    expect(prompt).toContain("line 1999 ");
    expect(prompt).toContain("lines omitted");
    expect(prompt).toMatch(/cut to \d+ of 2000 lines/);
    // Some middle lines survive, most do not, and the whole prompt stays near the budget (2 chars per token).
    const kept = (prompt.match(/line \d+ x/g) ?? []).length;
    expect(kept).toBeGreaterThan(40);
    expect(kept).toBeLessThan(400);
    expect(prompt.length).toBeLessThan(3_000 * 2 + 4_000);
  });

  // A small model wrote an English meeting's notes in Spanish until it had to name the language first (language.ts).
  it("names the language of what it read before anything else, whichever tool it fills, and its answer reads the same with that field", async () => {
    const tools: Array<{ name: string; required: unknown; first: string | undefined }> = [];
    const answering = (reply: string): MeetingNotesCompleter => ({
      complete: async (input) => {
        const parameters = input.tool?.parameters as { required?: unknown; properties?: Record<string, unknown> } | undefined;
        tools.push({ name: input.tool?.name ?? "", required: parameters?.required, first: Object.keys(parameters?.properties ?? {})[0] });
        return reply;
      },
    });
    const named = (reply: string): string => JSON.stringify({ language: "English", ...(JSON.parse(reply) as object) });

    const plain = await new MeetingNotesService({ completer: fixedCompleter(notes()) }).summarize(REQUEST);
    expect(await new MeetingNotesService({ completer: answering(named(notes())) }).summarize(REQUEST)).toEqual(plain);
    await new MeetingNotesService({ completer: answering(named(notes({ feedback: "Say the number first." }))) })
      .summarize({ ...REQUEST, virtual: { personaName: "Coach", description: "A sales coach.", feedback: "Look at how I open." } });
    const found = await new MeetingNotesService({ completer: answering(named(JSON.stringify({ candidates: [{ time: "00:12", title: "Send the pricing sheet" }] }))) })
      .findCandidates({ meetingId: "meeting-1", title: "Weekly sync", attendees: [], recent: TRANSCRIPT, known: [] });
    expect(found).toEqual({ candidates: [{ atMs: 12_000, title: "Send the pricing sheet" }] });
    const briefing = await new MeetingNotesService({ completer: answering(named(JSON.stringify({ body: "Minji, Friday at 10." }))) })
      .writeBriefing({ meetingId: "meeting-1", title: "Pricing review", start: "2026-11-06T10:00:00+09:00", attendees: ["Minji Kim"], pastMeetings: [] });
    expect(briefing).toEqual({ body: "Minji, Friday at 10." });

    expect(tools.map((tool) => tool.name)).toEqual(["submit_meeting_notes", "submit_meeting_notes", "submit_action_candidates", "submit_meeting_briefing"]);
    for (const tool of tools) {
      expect(tool.first).toBe("language");
      expect((tool.required as string[])[0]).toBe("language");
    }
  });
});

describe("the mock runtime's notes", () => {
  it("are the same for the same transcript and carry the action lines with their time and quote", async () => {
    const service = new MeetingNotesService({ completer: mockMeetingNotesCompleter });
    const request = { ...REQUEST, keptActions: [], transcript: "[00:05] me: hello\n[02:10] them: action: send the deck" };
    const first = await service.summarize(request);
    expect(await service.summarize(request)).toEqual(first);
    expect(first.actions).toEqual([{ title: "send the deck", owner: "unknown", evidenceMs: 130_000, quote: "action: send the deck" }]);
  });
});

/** Runs a step 2 command through the slice's handler and returns what the asking socket was sent. */
async function askStep2(service: MeetingNotesService | undefined, command: Record<string, unknown> & { type: string }, socket = new FakeSocket()): Promise<EventPayload[]> {
  const sent: EventPayload[] = [];
  const handlers = meetingNotesCommandHandlers({
    socket: socket as unknown as WebSocket,
    ...(service ? { meetingNotes: service } : {}),
    send: (_socket, event) => { sent.push(event); },
  }) as unknown as Record<string, (command: unknown) => Promise<void>>;
  await handlers[command.type]!({ id: "cmd-2", protocolVersion: "2026-08-25", ...command });
  return sent;
}

const BRIEFING = {
  type: "composeMeetingBriefing", meetingId: "meeting-1", title: "가격 검토", start: "2026-11-06T10:00:00+09:00", attendees: ["Minji Kim", "Jonghak Seo"],
  description: "Walk through the pricing sheet.",
  pastMeetings: [{ title: "주간 싱크", date: "2026-10-30", summary: "가격표와 회의실.", openActions: ["민지가 금요일까지 가격표 공유"] }],
};

describe("listMeetingCalendarEvents", () => {
  const event: CalendarEvent = { ref: "google:e1", title: "Sync", start: "2026-11-06T10:00:00+09:00", allDay: false, status: "confirmed", attendees: [] };

  it("answers with the calendar's events and whether a calendar is connected", async () => {
    const listEvents = async () => ({ connected: true, events: [event] });
    const service = new MeetingNotesService({ completer: fixedCompleter("{}"), calendar: { listEvents } });
    expect(await askStep2(service, { type: "listMeetingCalendarEvents", from: "2026-11-05T00:00:00.000Z", to: "2026-11-12T00:00:00.000Z" }))
      .toEqual([{ type: "meetingCalendarEventsResult", commandId: "cmd-2", ok: true, connected: true, events: [event] }]);
  });

  it("answers connected: false, not an error, on a daemon that has no calendar connector", async () => {
    const service = new MeetingNotesService({ completer: fixedCompleter("{}") });
    expect(await askStep2(service, { type: "listMeetingCalendarEvents", from: "2026-11-05T00:00:00.000Z", to: "2026-11-12T00:00:00.000Z" }))
      .toEqual([{ type: "meetingCalendarEventsResult", commandId: "cmd-2", ok: true, connected: false, events: [] }]);
  });

  it("answers ok: false with the reason when the calendar read fails, and says so on a daemon without the service", async () => {
    const service = new MeetingNotesService({ completer: fixedCompleter("{}"), calendar: { listEvents: async () => { throw new Error("Google API error 500: boom"); } } });
    const command = { type: "listMeetingCalendarEvents", from: "2026-11-05T00:00:00.000Z", to: "2026-11-12T00:00:00.000Z" };
    expect(await askStep2(service, command)).toEqual([{ type: "meetingCalendarEventsResult", commandId: "cmd-2", ok: false, error: "Google API error 500: boom" }]);
    expect(await askStep2(undefined, command)).toEqual([{ type: "meetingCalendarEventsResult", commandId: "cmd-2", ok: false, error: MEETING_NOTES_UNAVAILABLE }]);
  });
});

describe("composeMeetingBriefing", () => {
  it("answers with the model's briefing and gives it the people, the earlier meetings, and their open actions", async () => {
    const seen: Array<{ prompt: string }> = [];
    const [event] = await askStep2(new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "  **누가·언제**\n민지와 금요일 10시.  " }), seen) }), BRIEFING);
    expect(event).toEqual({ type: "meetingBriefingResult", commandId: "cmd-2", ok: true, result: { body: "**누가·언제**\n민지와 금요일 10시." } });
    const prompt = seen[0]?.prompt ?? "";
    expect(prompt).toContain("Meeting title: 가격 검토");
    expect(prompt).toContain("- Minji Kim");
    expect(prompt).toContain("주간 싱크 (2026-10-30)");
    expect(prompt).toContain("- 민지가 금요일까지 가격표 공유");
    expect(prompt).toContain("Walk through the pricing sheet.");
  });

  it("adds only the memories that name an attendee or the meeting, and still writes when memory cannot be read", async () => {
    const seen: Array<{ prompt: string }> = [];
    const entries = [
      { memoryId: "a", scope: "user", projectId: null, topic: "people", title: "Minji", content: "Minji Kim prefers short pre-reads.", tier: "profile" },
      { memoryId: "b", scope: "user", projectId: null, topic: "misc", title: "Tea", content: "Likes green tea.", tier: "note" },
    ] as const;
    await askStep2(new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "ok" }), seen), memory: { list: async () => ({ entries: [...entries] }) } }), BRIEFING);
    expect(seen[0]?.prompt).toContain("prefers short pre-reads");
    expect(seen[0]?.prompt).not.toContain("green tea");

    const [event] = await askStep2(new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "ok" })), memory: { list: async () => { throw new Error("unreadable"); } } }), BRIEFING);
    expect(event).toMatchObject({ ok: true, result: { body: "ok" } });
  });

  it("does not pull in memories that share only a first name or part of a name with the meeting", async () => {
    const seen: Array<{ prompt: string }> = [];
    const entry = (memoryId: string, title: string, content: string) => ({ memoryId, scope: "user", projectId: null, topic: "misc", title, content, tier: "note" }) as const;
    const entries = [
      entry("first", "Kim", "Kim from accounting only answers email."),
      entry("inside", "Names", "Minjikim is a different person."),
      entry("whole", "Minji", "Minji Kim, the partner lead, prefers short pre-reads."),
      entry("title", "Review", "Last time the 가격 검토 ran long."),
      entry("particle", "People", "Jonghak Seo님은 오전 회의를 선호해요."),
    ] as const;
    await askStep2(new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "ok" }), seen), memory: { list: async () => ({ entries: [...entries] }) } }), BRIEFING);
    const prompt = seen[0]?.prompt ?? "";
    expect(prompt).toContain("prefers short pre-reads");
    expect(prompt).toContain("Last time the 가격 검토 ran long");
    expect(prompt).toContain("오전 회의를 선호해요");
    expect(prompt).not.toContain("only answers email");
    expect(prompt).not.toContain("different person");
  });

  it("tells the model the place and the call link when the event has them", async () => {
    const seen: Array<{ prompt: string }> = [];
    await askStep2(new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "ok" }), seen) }), { ...BRIEFING, location: "3층 회의실", conferenceUrl: "https://meet.example.com/abc" });
    expect(seen[0]?.prompt).toContain("Place: 3층 회의실");
    expect(seen[0]?.prompt).toContain("Call link: https://meet.example.com/abc");
  });

  it.each([
    ["prose instead of tool arguments", "Here is your briefing"],
    ["an empty body", JSON.stringify({ body: "  " })],
  ])("answers ok: false for %s", async (_name, reply) => {
    const [event] = await askStep2(new MeetingNotesService({ completer: fixedCompleter(reply) }), BRIEFING);
    expect(event).toMatchObject({ type: "meetingBriefingResult", commandId: "cmd-2", ok: false });
    expect(event).not.toHaveProperty("result");
  });

  describe("when the user gave it something to work from", () => {
    const MEMO = "- 가격 인상안 https://www.notion.so/price-plan";
    type Run = Parameters<MeetingWorkerTasks["run"]>[0];
    type Outcome = Awaited<ReturnType<MeetingWorkerTasks["run"]>>;
    const done = (summary: string, artifacts: string[] = []): Outcome => ({ status: "success", summary, artifacts, blockers: [] });
    function tasks(answer: Outcome | Error, seen: Run[] = []): MeetingWorkerTasks {
      return {
        run: async (request) => {
          seen.push(request);
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
    }

    it("has a Task gather for it and answers with what the Task wrote, giving it the user's documents and materials with the meeting's facts", async () => {
      const seen: Run[] = [];
      const calls: Array<{ prompt: string }> = [];
      const service = new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "모델이 쓴 브리핑" }), calls), tasks: tasks(done("  **읽은 자료에서**\n인상 폭 5% (가격 인상안)  "), seen) });
      const [event] = await askStep2(service, {
        ...BRIEFING, memo: MEMO, context: "민지는 구매 담당", instructions: "주간 회의는 #growth를 훑어 줘", note: "더 짧게",
        materials: [{ title: "가격 인상안 v3", url: "https://www.notion.so/price-plan", text: "- 연간 12% 인상" }, { title: "example.atlassian.net/browse/PAY-481", url: "https://example.atlassian.net/browse/PAY-481" }],
      });

      expect(event).toEqual({ type: "meetingBriefingResult", commandId: "cmd-2", ok: true, result: { body: "**읽은 자료에서**\n인상 폭 5% (가격 인상안)" } });
      expect(calls).toEqual([]);
      expect(seen).toHaveLength(1);
      // The meeting is the key, so its next briefing is a revision of the same Task.
      expect(seen[0]).toMatchObject({ key: "meeting-1", title: "가격 검토" });
      const material = seen[0]!.material;
      for (const part of ["Meeting title: 가격 검토", "- 민지가 금요일까지 가격표 공유", MEMO, "민지는 구매 담당", "주간 회의는 #growth를 훑어 줘", "더 짧게", "- 연간 12% 인상"]) expect(material).toContain(part);
      // A link that is not read yet is named as such, so the worker opens it itself.
      expect(material).toMatch(/PAY-481\)\n\s+\(not read yet\)/);
      // A later run of the same meeting is told what the user asked just now.
      expect(seen[0]!.revisionInstruction).toContain("더 짧게");
    });

    it("answers with the documents the Task opened by itself, and passes over artifacts that are not one", async () => {
      const artifacts = [
        '{"url": "https://www.notion.so/team/pricing-faq", "title": "가격 정책 FAQ", "summary": "인상 공지는 30일 전에 메일로 보냄"}',
        "https://example.com/just-a-link",
        '{"url": "not a link", "title": "x", "summary": "y"}',
        '{"url": "https://www.notion.so/team/pricing-faq", "title": "같은 문서", "summary": "다시"}',
      ];
      const service = new MeetingNotesService({ completer: fixedCompleter("{}"), tasks: tasks(done("브리핑", artifacts)) });
      const [event] = await askStep2(service, { ...BRIEFING, memo: MEMO });
      expect(event).toMatchObject({ ok: true, result: { body: "브리핑", sources: [{ url: "https://www.notion.so/team/pricing-faq", title: "가격 정책 FAQ", text: "인상 공지는 30일 전에 메일로 보냄" }] } });
    });

    it.each([
      ["fails", new Error("The Task did not finish in time.")],
      ["reports that it is blocked", { status: "blocked", summary: "막혔어요", artifacts: [], blockers: ["Nothing could be read."] } as Outcome],
    ])("writes the plain briefing from the same material when the Task %s, so one still arrives", async (_name, answer) => {
      const calls: Array<{ prompt: string }> = [];
      const logs: string[] = [];
      const service = new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "모델이 쓴 브리핑" }), calls), tasks: tasks(answer), log: (event) => logs.push(event) });
      const [event] = await askStep2(service, { ...BRIEFING, memo: MEMO });

      expect(event).toMatchObject({ ok: true, result: { body: "모델이 쓴 브리핑" } });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.prompt).toContain(MEMO);
      expect(logs).toContain("meeting briefing task failed, writing without it");
    });

    it("stops instead of writing the plain briefing when the asking socket closed", async () => {
      const calls: Array<{ prompt: string }> = [];
      const socket = new FakeSocket();
      const service = new MeetingNotesService({
        completer: fixedCompleter(JSON.stringify({ body: "모델이 쓴 브리핑" }), calls),
        tasks: { run: (_request, signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("The run was cancelled.")))) },
      });
      const asking = askStep2(service, { ...BRIEFING, memo: MEMO }, socket);
      await new Promise((resolve) => setTimeout(resolve, 0));
      socket.emit("close");

      expect(await asking).toMatchObject([{ ok: false, error: "The run was cancelled." }]);
      expect(calls).toEqual([]);
    });

    it("asks no Task for a meeting the user wrote nothing on, and a Task for one that has only materials", async () => {
      const seen: Run[] = [];
      const service = new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ body: "모델이 쓴 브리핑" })), tasks: tasks(done("Task가 쓴 브리핑"), seen) });
      const [plain] = await askStep2(service, { ...BRIEFING, memo: "   " });
      expect(plain).toMatchObject({ ok: true, result: { body: "모델이 쓴 브리핑" } });
      expect(seen).toEqual([]);

      const [gathered] = await askStep2(service, { ...BRIEFING, materials: [{ title: "계약 조건", text: "갱신일 2027-01-15" }] });
      expect(gathered).toMatchObject({ ok: true, result: { body: "Task가 쓴 브리핑" } });
    });
  });

  it("is deterministic with the mock runtime", async () => {
    const service = new MeetingNotesService({ completer: mockMeetingNotesCompleter });
    const [first] = await askStep2(service, BRIEFING);
    expect(await askStep2(service, BRIEFING)).toEqual([first]);
    expect(first).toMatchObject({ ok: true, result: { body: "Mock briefing for 가격 검토: 1 earlier meetings." } });
  });
});

describe("readMeetingMaterial", () => {
  const READ = { type: "readMeetingMaterial", meetingId: "meeting-1", url: "https://example.atlassian.net/browse/PAY-481", title: "가격 검토", attendees: ["Minji Kim"] };
  type Run = Parameters<MeetingWorkerTasks["run"]>[0];
  type Outcome = Awaited<ReturnType<MeetingWorkerTasks["run"]>>;
  const service = (answer: Outcome | Error, seen: Run[] = []) => new MeetingNotesService({
    completer: fixedCompleter("{}"),
    tasks: { run: async (request) => { seen.push(request); if (answer instanceof Error) throw answer; return answer; } },
  });

  it("has a Task open the link, whatever its source, and answers with the page's title and the boiled-down text", async () => {
    const seen: Run[] = [];
    const [event] = await askStep2(service({ status: "success", summary: "# PAY-481 연간 결제 할인\n- 할인율 15%에서 10%로\n- 담당: 민지", artifacts: [], blockers: [] }, seen), READ);
    expect(event).toEqual({ type: "meetingMaterialResult", commandId: "cmd-2", ok: true, result: { title: "PAY-481 연간 결제 할인", text: "- 할인율 15%에서 10%로\n- 담당: 민지" } });
    // One Task per read, with no key, and nothing in the request that names a source.
    expect(seen[0]).not.toHaveProperty("key");
    expect(seen[0]!.material).toContain("Link: https://example.atlassian.net/browse/PAY-481");
    expect(seen[0]!.material).toContain("The meeting it is for: 가격 검토");
  });

  it.each([
    ["no_tool: nothing here opens Jira", "noTool"],
    ["`no_access`: sign-in needed", "noAccess"],
    ["not_found: 404", "notFound"],
    ["other: the page was empty", "failed"],
    ["I could not read it.", "failed"],
  ])("answers a link the worker could not read (%s) with why, not with an error", async (blocker, failure) => {
    const [event] = await askStep2(service({ status: "failed", summary: "읽지 못했어요", artifacts: [], blockers: [blocker] }), READ);
    expect(event).toEqual({ type: "meetingMaterialResult", commandId: "cmd-2", ok: true, result: { failure } });
  });

  it("says a read that ran out of time timed out, a report with no text failed, and a daemon without workers has no tool", async () => {
    const timeout = Object.assign(new Error("The Task did not finish in time."), { name: "MeetingTaskTimeoutError" });
    expect(await askStep2(service(timeout), READ)).toMatchObject([{ ok: true, result: { failure: "timedOut" } }]);
    expect(await askStep2(service(new Error("The worker exited.")), READ)).toMatchObject([{ ok: true, result: { failure: "failed" } }]);
    expect(await askStep2(service({ status: "success", summary: "# Title only", artifacts: [], blockers: [] }), READ)).toMatchObject([{ ok: true, result: { failure: "failed" } }]);
    expect(await askStep2(new MeetingNotesService({ completer: fixedCompleter("{}") }), READ)).toMatchObject([{ ok: true, result: { failure: "noTool" } }]);
  });
});

describe("findMeetingActionCandidates", () => {
  const FIND = {
    type: "findMeetingActionCandidates", meetingId: "meeting-1", title: "Weekly sync", attendees: ["Minji Kim"], known: ["Book the review room"],
    recent: "[00:05] me: Hi.\n[00:12] them: I will send the pricing sheet by Friday.\n[75:03] them: Joon, please book the room.",
  };

  it("answers with candidates timed by their line, dropping repeats of what is known, made-up times, and anything past ten", async () => {
    const reply = JSON.stringify({ candidates: [
      { time: "00:12", title: "Minji sends the pricing sheet by Friday" },
      { time: "[75:03]", title: "Joon books the room" },
      { time: "00:12", title: "minji sends the  pricing sheet by friday" },
      { time: "00:13", title: "A line that is not in the new lines" },
      { time: "00:12", title: "Book the review room" },
      { time: "00:12", title: "   " },
    ] });
    const [event] = await askStep2(new MeetingNotesService({ completer: fixedCompleter(reply) }), FIND);
    expect(event).toEqual({ type: "meetingCandidatesResult", commandId: "cmd-2", ok: true, result: { candidates: [
      { atMs: 12_000, title: "Minji sends the pricing sheet by Friday" },
      { atMs: 4_503_000, title: "Joon books the room" },
    ] } });

    const many = JSON.stringify({ candidates: Array.from({ length: 14 }, (_, index) => ({ time: "00:12", title: `Task ${index}` })) });
    const [capped] = await askStep2(new MeetingNotesService({ completer: fixedCompleter(many) }), FIND);
    expect((capped as { result: { candidates: unknown[] } }).result.candidates).toHaveLength(10);
  });

  it("uses the cheap completer when one is given, with a short reply budget, and asks nothing when there are no new lines", async () => {
    const main: Array<{ prompt: string }> = [];
    const cheap: Array<{ prompt: string }> = [];
    const budgets: Array<number | undefined> = [];
    const service = new MeetingNotesService({
      completer: fixedCompleter(JSON.stringify({ candidates: [] }), main),
      candidateCompleter: { complete: async (input) => { cheap.push({ prompt: input.prompt }); budgets.push(input.maxTokens); return JSON.stringify({ candidates: [] }); } },
    });
    await askStep2(service, FIND);
    expect(main).toEqual([]);
    expect(cheap[0]?.prompt).toContain("- Book the review room");
    expect(budgets[0]).toBeLessThanOrEqual(2000);
    expect(await askStep2(service, { ...FIND, recent: "  " })).toEqual([{ type: "meetingCandidatesResult", commandId: "cmd-2", ok: true, result: { candidates: [] } }]);
    expect(cheap).toHaveLength(1);
  });

  it("answers ok: false for a reply without a candidate list", async () => {
    const [event] = await askStep2(new MeetingNotesService({ completer: fixedCompleter(JSON.stringify({ items: [] })) }), FIND);
    expect(event).toMatchObject({ type: "meetingCandidatesResult", ok: false });
  });

  it("finds the action lines with the mock runtime", async () => {
    const [event] = await askStep2(new MeetingNotesService({ completer: mockMeetingNotesCompleter }), { ...FIND, recent: "[02:10] them: action: send the deck" });
    expect(event).toMatchObject({ ok: true, result: { candidates: [{ atMs: 130_000, title: "send the deck" }] } });
  });
});
