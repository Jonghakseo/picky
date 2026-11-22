import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeMeeting, formatMeetingDetail, registerMeetingCommands } from "./meeting-cli.js";
import { MeetingCommandSchema } from "../host/meeting-protocol.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { MeetingDetail, MeetingPersona, MeetingSummary } from "../domain/meeting.js";

const NOW = "2026-11-22T06:00:00.000Z";
const PERSONAS: MeetingPersona[] = [
  { id: "p_devil", name: "Devil's advocate", description: "Takes the other side and asks for evidence.", opens: "persona", feedback: "", createdAt: NOW, updatedAt: NOW },
  { id: "p_interviewer", name: "면접관", description: "까다로운 채용 담당자.", opens: "persona", feedback: "답변마다 근거를 평가한다.", createdAt: NOW, updatedAt: NOW },
];

const SUMMARY: MeetingSummary = {
  id: "m_v1", title: "Pricing hypothesis", source: "virtual", status: "recording", startedAt: NOW, interrupted: false, attendees: [],
  actionCounts: { total: 0, open: 0, handing: 0, running: 0, done: 0 }, bytes: 0, autoRecord: false, notesUnread: false, hasNotes: false,
  liveCandidates: [], createdAt: NOW, updatedAt: NOW, virtual: { personaName: "Devil's advocate", mode: "pushToTalk" },
};
const DETAIL = { ...SUMMARY, audio: [], folder: "/f", actions: [], runs: [], materials: [] } as unknown as MeetingDetail;

afterEach(() => vi.restoreAllMocks());

/** Runs argv through the meeting commands; the Host answers each frame type with `answers[type]`. */
async function runCli(argv: string[], answers: Record<string, Record<string, unknown>> = {}) {
  const frames: Array<{ type: string; [key: string]: unknown }> = [];
  const failures: Array<{ message: string; code: number }> = [];
  const out: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (out.push(String(chunk)), true));
  const program = new Command().exitOverride();
  registerMeetingCommands(program, {
    send: async (frame, match) => {
      // Whatever the CLI sends must be a command the Host's schema accepts.
      expect(MeetingCommandSchema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...frame }).success, JSON.stringify(frame)).toBe(true);
      frames.push(frame);
      const result = match({ id: "e1", protocolVersion: PROTOCOL_VERSION, timestamp: NOW, type: "meetingCommandResult", commandId: "c1", ...answers[frame.type] }, "c1");
      if (!result) throw new Error("the answer was not a meetingCommandResult");
      return result;
    },
    run: async (action) => action(),
    fail: (message, code) => {
      failures.push({ message, code });
      throw new Error(`exit ${code}`);
    },
  });
  const error = await program.parseAsync(["node", "picky", ...argv]).then(() => undefined, (caught: Error) => caught);
  return { frames, failures, out: out.join(""), error };
}

describe("picky meeting-virtual-start", () => {
  it("starts with Picky as itself by default, push-to-talk, carrying the context and materials", async () => {
    const run = await runCli(
      ["meeting-virtual-start", "Pricing hypothesis", "--context", "We plan to raise Pro to 15 dollars.", "--material", "https://example.com/churn", "--material", "Last raise: churn +2%"],
      { startVirtualMeeting: { meeting: { ...DETAIL, virtual: { personaName: "Picky", mode: "pushToTalk" } } } },
    );
    expect(run.frames).toEqual([{
      type: "startVirtualMeeting", title: "Pricing hypothesis", contextText: "We plan to raise Pro to 15 dollars.",
      materials: ["https://example.com/churn", "Last raise: churn +2%"], mode: "pushToTalk",
    }]);
    expect(run.out).toContain("Virtual meeting started (m_v1) with Picky, push-to-talk");
    expect(run.out).toContain("meeting-record-stop");
  });

  it("finds a saved persona by its name, then starts with its id", async () => {
    const run = await runCli(["meeting-virtual-start", "Pricing", "--persona", "devil's  ADVOCATE", "--mode", "handsfree"], {
      listMeetingPersonas: { personas: PERSONAS },
      startVirtualMeeting: { meeting: DETAIL },
    });
    expect(run.frames.map((frame) => frame.type)).toEqual(["listMeetingPersonas", "startVirtualMeeting"]);
    expect(run.frames[1]).toMatchObject({ personaId: "p_devil", mode: "handsFree" });
  });

  it("says which personas there are when the name matches none, and starts nothing", async () => {
    const run = await runCli(["meeting-virtual-start", "Pricing", "--persona", "CFO"], { listMeetingPersonas: { personas: PERSONAS } });
    expect(run.frames.map((frame) => frame.type)).toEqual(["listMeetingPersonas"]);
    expect(run.error?.message).toContain("Devil's advocate, 면접관");
  });

  it("sends a persona for this meeting only, or keeps it under a name with --save-persona", async () => {
    const once = await runCli(["meeting-virtual-start", "Mock interview", "--persona-prompt", "A strict CFO"], { startVirtualMeeting: { meeting: DETAIL } });
    expect(once.frames[0]).toMatchObject({ persona: { description: "A strict CFO" } });
    expect(once.frames[0]).not.toHaveProperty("savePersona");

    const named = await runCli(["meeting-virtual-start", "Mock interview", "--persona-prompt", "A strict CFO", "--persona-name", "CFO"], { startVirtualMeeting: { meeting: DETAIL } });
    expect(named.frames[0]).toMatchObject({ persona: { description: "A strict CFO", name: "CFO" } });
    expect(named.frames[0]).not.toHaveProperty("savePersona");

    const saved = await runCli(["meeting-virtual-start", "Mock interview", "--persona-prompt", "A strict CFO", "--save-persona", "CFO"], { startVirtualMeeting: { meeting: DETAIL } });
    expect(saved.frames[0]).toMatchObject({ persona: { description: "A strict CFO", name: "CFO" }, savePersona: true });

    const judged = await runCli(["meeting-virtual-start", "Mock interview", "--persona-prompt", "A strict CFO", "--persona-feedback", "How well each number was defended"], { startVirtualMeeting: { meeting: DETAIL } });
    expect(judged.frames[0]).toMatchObject({ persona: { description: "A strict CFO", feedback: "How well each number was defended" } });
  });

  it("exits 64 and sends nothing for a mistake in its flags", async () => {
    for (const argv of [
      ["meeting-virtual-start", "x", "--persona", "a", "--persona-prompt", "b"],
      ["meeting-virtual-start", "x", "--save-persona", "a"],
      ["meeting-virtual-start", "x", "--persona-name", "a"],
      ["meeting-virtual-start", "x", "--persona", "a", "--persona-feedback", "b"],
      ["meeting-virtual-start", "x", "--persona-prompt", "b", "--persona-name", "a", "--save-persona", "c"],
      ["meeting-virtual-start", "x", "--mode", "loud"],
      ["meeting-virtual-start", "   "],
      ["meeting-virtual-start", "x", "--context", "a".repeat(4001)],
    ]) {
      const run = await runCli(argv);
      expect(run.frames, argv.join(" ")).toEqual([]);
      expect(run.failures[0]?.code, argv.join(" ")).toBe(64);
    }
  });
});

describe("picky meeting-virtual-continue and the persona commands", () => {
  it("continues a finished virtual meeting, in the mode asked for", async () => {
    const run = await runCli(["meeting-virtual-continue", "latest", "--mode", "ptt"], { continueVirtualMeeting: { meeting: DETAIL } });
    expect(run.frames).toEqual([{ type: "continueVirtualMeeting", meetingId: "latest", mode: "pushToTalk" }]);
    expect(run.out).toBe("Virtual meeting continued (m_v1)\n");
  });

  it("lists personas with who opens and what the feedback looks at", async () => {
    const run = await runCli(["meeting-personas"], { listMeetingPersonas: { personas: PERSONAS } });
    expect(run.out).toContain("p_devil  Devil's advocate  (it opens)\n    Takes the other side and asks for evidence.");
    expect(run.out).toContain("feedback: 답변마다 근거를 평가한다.");
  });

  it("adds a persona, and changes one by name keeping what was not given", async () => {
    const added = await runCli(["meeting-persona-save", "CFO", "--description", "Presses on numbers.", "--opens", "me"], { saveMeetingPersona: { personas: PERSONAS } });
    expect(added.frames).toEqual([{ type: "saveMeetingPersona", persona: { name: "CFO", description: "Presses on numbers.", opens: "me", feedback: "" } }]);

    const changed = await runCli(["meeting-persona-save", "면접관", "--id", "면접관", "--opens", "me"], {
      listMeetingPersonas: { personas: PERSONAS }, saveMeetingPersona: { personas: PERSONAS },
    });
    expect(changed.frames[1]).toEqual({
      type: "saveMeetingPersona", personaId: "p_interviewer",
      persona: { name: "면접관", description: "까다로운 채용 담당자.", opens: "me", feedback: "답변마다 근거를 평가한다." },
    });

    const missing = await runCli(["meeting-persona-save", "CFO"]);
    expect(missing.failures[0]?.code).toBe(64);
    expect(missing.frames).toEqual([]);
  });

  it("removes a persona named by its name", async () => {
    const run = await runCli(["meeting-persona-remove", "면접관"], { listMeetingPersonas: { personas: PERSONAS }, deleteMeetingPersona: { personas: [PERSONAS[0]] } });
    expect(run.frames[1]).toEqual({ type: "deleteMeetingPersona", personaId: "p_interviewer" });
    expect(run.out).toContain("Persona removed");
  });
});

describe("virtual meetings in meeting-list and meeting-show", () => {
  it("names the other side and the talk mode, and says when it paused for silence", () => {
    expect(describeMeeting(SUMMARY)).toContain("[virtual with Devil's advocate, push-to-talk]");
    expect(describeMeeting({ ...SUMMARY, status: "paused", virtual: { personaName: "면접관", mode: "handsFree", pausedBySilence: true } }))
      .toContain("[virtual with 면접관, hands-free]  [paused: nobody spoke for a while]");
  });

  it("shows the persona the meeting had and the feedback of its notes, between the decisions and the actions", () => {
    const text = formatMeetingDetail({
      ...DETAIL, status: "ready",
      persona: { id: "p_interviewer", description: "까다로운 채용 담당자.", opens: "persona", feedback: "답변마다 근거를 평가한다." },
      notes: { summary: "면접 연습.", decisions: ["회고 문서를 먼저 쓴다."], feedback: "- 숫자로 답하세요.", runId: "run-v", createdAt: NOW },
      actions: [{ meetingId: "m_v1", number: 1, title: "회고 문서 공유", owner: "me", status: "open", updatedAt: NOW }],
    } as MeetingDetail);
    expect(text).toContain("talking with: Devil's advocate (persona p_interviewer), push-to-talk, it opens");
    expect(text).toContain("role:\n    까다로운 채용 담당자.");
    expect(text).not.toContain("speakers:");
    expect(text.indexOf("feedback:\n- 숫자로 답하세요.")).toBeGreaterThan(text.indexOf("decisions:"));
    expect(text.indexOf("feedback:\n- 숫자로 답하세요.")).toBeLessThan(text.indexOf("actions:"));
  });
});

describe("picky meeting-record-stop on a virtual meeting", () => {
  it("says the conversation ended instead of promising a transcription", async () => {
    const run = await runCli(["meeting-record-stop"], { stopMeetingRecording: { meeting: { ...DETAIL, status: "transcribing" } } });
    expect(run.out).toContain("Virtual meeting ended (m_v1)");
    expect(run.out).not.toContain("transcription");

    const recorded = await runCli(["meeting-record-stop"], { stopMeetingRecording: { meeting: { ...DETAIL, source: "recorded", virtual: undefined } } });
    expect(recorded.out).toContain("Recording stopped; transcription follows (m_v1)");
  });
});
