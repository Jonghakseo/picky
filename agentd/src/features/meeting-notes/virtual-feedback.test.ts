import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import type { EventPayload } from "../slice-contract.js";
import { meetingNotesCommandHandlers } from "./handlers.js";
import { mockMeetingNotesCompleter } from "./mock-completer.js";
import { MeetingNotesService, type MeetingNotesCompleter } from "./summary-service.js";
import type { MeetingSummaryTool } from "./summary-prompt.js";

// The notes of a virtual meeting carry feedback (docs/virtual-meeting-implementation.md 6.2); other meetings' notes are unchanged.

const TRANSCRIPT = [
  "[00:05] speaker-1: 자기소개 부탁드립니다.",
  "[00:12] me: 결제 시스템 이전을 이끌었습니다. 다음 주에 회고 문서를 팀에 공유하겠습니다.",
  "[01:30] speaker-1: 롤백 계획은 어땠나요? 제가 자료를 보내 드리죠.",
].join("\n");

const VIRTUAL = { personaName: "면접관", description: "까다로운 채용 담당자. 꼬리 질문을 한다.", feedback: "답변마다 구체성과 근거를 평가한다." };

interface Seen { system: string; prompt: string; tool?: MeetingSummaryTool }

function completer(reply: Record<string, unknown>, seen: Seen[]): MeetingNotesCompleter {
  return {
    complete: async (input) => {
      seen.push({ system: input.system, prompt: input.prompt, ...(input.tool ? { tool: input.tool } : {}) });
      return JSON.stringify({ suggestedTitle: null, summary: "면접 연습.", decisions: [], actions: [], ...reply });
    },
  };
}

async function summarize(service: MeetingNotesService, virtual?: typeof VIRTUAL): Promise<EventPayload[]> {
  const sent: EventPayload[] = [];
  const handlers = meetingNotesCommandHandlers({
    socket: new EventEmitter() as unknown as WebSocket,
    meetingNotes: service,
    send: (_socket, event) => { sent.push(event); },
  });
  await handlers.summarizeMeetingTranscript({
    id: "cmd-1", protocolVersion: "2026-08-25", type: "summarizeMeetingTranscript", meetingId: "meeting-1", title: "모의 면접",
    attendees: [], keptActions: [], transcript: TRANSCRIPT, voiceNames: [{ voice: 1, name: "면접관" }],
    ...(virtual ? { virtual } : {}),
  });
  return sent;
}

describe("a virtual meeting's notes", () => {
  it("ask the model for feedback as the persona's instructions say, with the role, and return it with the notes", async () => {
    const seen: Seen[] = [];
    const service = new MeetingNotesService({ completer: completer({ feedback: "- [00:12] 숫자가 없어 근거가 약했습니다." }, seen) });
    const [answer] = await summarize(service, VIRTUAL);
    expect(answer).toMatchObject({ type: "meetingSummaryResult", ok: true, result: { feedback: "- [00:12] 숫자가 없어 근거가 약했습니다." } });
    const asked = seen[0] as Seen;
    expect(asked.tool?.parameters.required).toContain("feedback");
    expect(asked.prompt).toContain("까다로운 채용 담당자. 꼬리 질문을 한다.");
    expect(asked.prompt).toContain("답변마다 구체성과 근거를 평가한다.");
    expect(asked.system).toContain("Virtual meeting");
    expect(asked.system).toContain("what it says it will do is never an action");
  });

  it("carry no feedback when the persona gives no feedback instructions, even when a model adds some", async () => {
    const seen: Seen[] = [];
    const service = new MeetingNotesService({ completer: completer({ feedback: "Good start." }, seen) });
    const [answer] = await summarize(service, { ...VIRTUAL, feedback: " " });
    expect(answer).toMatchObject({ ok: true });
    expect((answer as { result?: Record<string, unknown> }).result).not.toHaveProperty("feedback");
    expect(seen[0]?.tool?.parameters.required).not.toContain("feedback");
    expect(seen[0]?.system).toContain("Virtual meeting");
    expect(seen[0]?.system).not.toContain("Feedback");
    expect(seen[0]?.prompt).not.toContain("Feedback instructions");
  });

  it("drop the field's own tag a model wrapped or closed the feedback with", async () => {
    const closed = new MeetingNotesService({ completer: completer({ feedback: "- [00:12] 숫자가 없어 근거가 약했습니다.</feedback>" }, []) });
    expect((await summarize(closed, VIRTUAL))[0]).toMatchObject({ ok: true, result: { feedback: "- [00:12] 숫자가 없어 근거가 약했습니다." } });
    const wrapped = new MeetingNotesService({ completer: completer({ feedback: "<feedback>\n- 근거 <b>하나</b>가 빠졌습니다.\n</feedback>\n" }, []) });
    expect((await summarize(wrapped, VIRTUAL))[0]).toMatchObject({ ok: true, result: { feedback: "- 근거 <b>하나</b>가 빠졌습니다." } });
  });

  it("come from the mock runtime with feedback too", async () => {
    const [answer] = await summarize(new MeetingNotesService({ completer: mockMeetingNotesCompleter }), VIRTUAL);
    expect(answer).toMatchObject({ ok: true, result: { feedback: "Mock feedback on 3 transcript lines." } });
  });
});

describe("a recorded meeting's notes", () => {
  it("are asked and read as before: no feedback in the tool, the prompt, or the result, even when a model adds one", async () => {
    const seen: Seen[] = [];
    const service = new MeetingNotesService({ completer: completer({ feedback: "Unasked feedback." }, seen) });
    const [answer] = await summarize(service);
    expect(answer).toMatchObject({ ok: true });
    expect((answer as { result?: Record<string, unknown> }).result).not.toHaveProperty("feedback");
    expect(seen[0]?.tool?.parameters.required).not.toContain("feedback");
    expect(seen[0]?.system).not.toContain("Virtual meeting");
    expect(seen[0]?.prompt).not.toContain("feedback");
  });
});
