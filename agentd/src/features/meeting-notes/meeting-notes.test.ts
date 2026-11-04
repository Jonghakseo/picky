import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { MeetingSummaryResultSchema, type MeetingSummaryRequest } from "../../domain/meeting.js";
import type { EventPayload } from "../slice-contract.js";
import { meetingNotesCommandHandlers, MEETING_NOTES_UNAVAILABLE } from "./handlers.js";
import { mockMeetingNotesCompleter } from "./mock-completer.js";
import { MeetingNotesService, type MeetingNotesCompleter } from "./summary-service.js";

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
    actions: [{ title: "Send the pricing sheet to Minji by Friday", kind: "draft", time: "00:12", quote: "I will send the pricing sheet to Minji by Friday." }],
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
async function ask(service: MeetingNotesService | undefined, socket = new FakeSocket(), memos?: string[]): Promise<EventPayload[]> {
  const sent: EventPayload[] = [];
  const handlers = meetingNotesCommandHandlers({
    socket: socket as unknown as WebSocket,
    ...(service ? { meetingNotes: service } : {}),
    send: (_socket, event) => { sent.push(event); },
  });
  await handlers.summarizeMeetingTranscript({
    id: "cmd-1", protocolVersion: "2026-08-25", type: "summarizeMeetingTranscript",
    meetingId: REQUEST.meetingId, title: REQUEST.title, attendees: REQUEST.attendees, transcript: REQUEST.transcript, keptActions: REQUEST.keptActions,
    ...(memos ? { memos } : {}),
  });
  return sent;
}

describe("summarizeMeetingTranscript", () => {
  it("answers the asking socket with validated notes, an action's evidence taken from the line it quotes", async () => {
    const [event, ...rest] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      // The model's time is wrong; the quote really is on the 00:12 line, so that line's time wins.
      { title: "Send the pricing sheet to Minji by Friday", kind: "draft", time: "09:99", quote: "I will send the pricing sheet to Minji by Friday." },
    ] })) }));
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ type: "meetingSummaryResult", commandId: "cmd-1", ok: true });
    const result = MeetingSummaryResultSchema.parse((event as { result: unknown }).result);
    expect(result.actions).toEqual([{ title: "Send the pricing sheet to Minji by Friday", kind: "draft", evidenceMs: 12_000, quote: "I will send the pricing sheet to Minji by Friday." }]);
    expect(result.suggestedTitle).toBeUndefined();
  });

  it("keeps an action whose quote is not in the transcript, but drops the invented quote", async () => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      { title: "Send the pricing sheet", kind: "pickle", time: "1:02:03", quote: "Something nobody said." },
    ] })) }));
    expect((event as { result: { actions: unknown[] } }).result.actions).toEqual([{ title: "Send the pricing sheet", kind: "pickle", evidenceMs: 3_723_000 }]);
  });

  it("does not repeat an action the Host already keeps, even when the model lists it again", async () => {
    const [event] = await ask(new MeetingNotesService({ completer: fixedCompleter(notes({ actions: [
      { title: "book the review  room", kind: "mine", time: "01:30", quote: "Please book the review room for next week." },
      { title: "Send the pricing sheet", kind: "draft", time: null, quote: null },
    ] })) }));
    expect((event as { result: { actions: Array<{ title: string }> } }).result.actions.map((action) => action.title)).toEqual(["Send the pricing sheet"]);
  });

  it.each([
    ["prose instead of tool arguments", "Here are your notes!", /not valid JSON/],
    ["an action kind outside the contract", notes({ actions: [{ title: "Do it", kind: "email", time: null, quote: null }] }), /expected shape/],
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

  it("gets the user's memos, as sent with the command, apart from the transcript and told to weigh them", async () => {
    const seen: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }), new FakeSocket(), ["[00:40] Minji owns the budget", "Send the deck to Joon"]);
    const prompt = seen[0]?.prompt ?? "";
    const memoSection = prompt.slice(0, prompt.indexOf("Transcript:"));
    expect(memoSection).toContain("- [00:40] Minji owns the budget");
    expect(memoSection).toContain("- Send the deck to Joon");
    expect(prompt).toContain(TRANSCRIPT);
  });

  it("caps the memo section by count and by characters and says how many were left out", async () => {
    const many = Array.from({ length: 45 }, (_, index) => `memo number ${index + 1}`);
    const seenCount: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seenCount) }), new FakeSocket(), many);
    const byCount = seenCount[0]?.prompt ?? "";
    expect(byCount).toContain("- memo number 30\n");
    expect(byCount).not.toContain("memo number 31");
    expect(byCount).toContain("15 later memos omitted");

    const long = ["a".repeat(6000), "b".repeat(6000), "c".repeat(100)];
    const seenChars: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seenChars) }), new FakeSocket(), long);
    const byChars = seenChars[0]?.prompt ?? "";
    const section = byChars.slice(byChars.indexOf("The user's own notes"), byChars.indexOf("Transcript:"));
    expect(section).toContain("a".repeat(6000));
    expect(section).not.toContain("c".repeat(100));
    expect(section.length).toBeLessThan(8400);
    expect(section).toContain("1 later memo omitted");
  });

  it("has no memo section when there are no memos", async () => {
    const seen: Array<{ prompt: string }> = [];
    await ask(new MeetingNotesService({ completer: fixedCompleter(notes(), seen) }));
    expect(seen[0]?.prompt).not.toContain("memos");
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
});

describe("the mock runtime's notes", () => {
  it("are the same for the same transcript and carry the action lines with their time and quote", async () => {
    const service = new MeetingNotesService({ completer: mockMeetingNotesCompleter });
    const request = { ...REQUEST, keptActions: [], transcript: "[00:05] me: hello\n[02:10] them: action: send the deck" };
    const first = await service.summarize(request);
    expect(await service.summarize(request)).toEqual(first);
    expect(first.actions).toEqual([{ title: "send the deck", kind: "mine", evidenceMs: 130_000, quote: "action: send the deck" }]);
  });
});
