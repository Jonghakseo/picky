/**
 * One virtual meeting end to end with real processes (mock runtime, Node only): the Host, its primary's mock conversation and notes,
 * and a Node client that is the app's meeting worker the way PickyMeetingCoordinator is (docs/virtual-meeting-implementation.md 2, 6.6).
 * The worker plays every sentence it is sent at once and reports it heard; there is no audio, recognizer, or speech here. The second
 * test runs the `picky` CLI itself, which finds the Host through the connection file in the support folder.
 */
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type Frame, type Peer, type RealHost } from "./__tests__/real-host.js";

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.resolve(here, "..", "cli.ts");
const tsxBin = path.resolve(here, "..", "..", "node_modules", ".bin", "tsx");

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

type Detail = {
  id: string; folder: string; status: string; generation: number; title: string;
  virtual?: { personaName: string; mode: string }; persona?: { id?: string; description: string; opens: string; feedback: string };
  notes?: { summary: string; feedback?: string };
};

async function meetingCommand(peer: Peer, command: Record<string, unknown>): Promise<Frame> {
  const reply = await peer.requestRaw(command, 60_000);
  if (reply.type !== "meetingCommandResult") throw new Error(`${String(command.type)} failed: ${JSON.stringify(reply)}`);
  return reply;
}

async function later<T>(check: () => T | Promise<T>, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

/** The app's side: it is told what to capture and what the persona says, and reports what was said and heard. */
class Worker {
  private clock = 0;
  private generation = 0;

  constructor(readonly peer: Peer, readonly meetingId: string) {}

  captures(): Frame[] {
    return this.peer.frames.filter((frame) => frame.type === "meetingCaptureRequested" && frame.meetingId === this.meetingId);
  }

  async capture(action: string, index: number): Promise<Frame> {
    const frame = await later(() => {
      const found = this.captures()[index];
      if (!found) throw new Error(`no capture request ${index} yet`);
      return found;
    });
    expect(frame.action).toBe(action);
    this.generation = frame.generation as number;
    return frame;
  }

  async report(state: string, fields: Record<string, unknown> = {}): Promise<void> {
    await meetingCommand(this.peer, { type: "reportMeetingCapture", meetingId: this.meetingId, generation: this.generation, state, ...fields });
  }

  /** Waits for the reply to `turn` to end, then reports each of its sentences heard, in order. Returns the sentences. */
  async hear(turn: number): Promise<string[]> {
    const chunks = await later(() => {
      const ofTurn = this.peer.frames.filter((frame) => frame.type === "meetingReplyChunk" && frame.meetingId === this.meetingId && frame.turn === turn);
      const end = ofTurn.find((frame) => frame.kind !== "text");
      if (!end) throw new Error(`the reply to turn ${turn} has not ended`);
      expect(end.kind).toBe("done");
      return ofTurn;
    });
    const sentences = chunks.filter((frame) => frame.kind === "text").map((frame) => String(frame.text));
    expect(chunks.map((frame) => frame.index)).toEqual(chunks.map((_, index) => index));
    for (const text of sentences) {
      this.clock += 1_000;
      await meetingCommand(this.peer, { type: "reportMeetingSpoken", meetingId: this.meetingId, generation: this.generation, turn, text, startMs: this.clock, endMs: this.clock + 800 });
    }
    return sentences;
  }

  async say(turn: number, text: string): Promise<void> {
    this.clock += 1_000;
    await meetingCommand(this.peer, { type: "submitMeetingUtterance", meetingId: this.meetingId, generation: this.generation, turn, text, startMs: this.clock, endMs: this.clock + 800 });
  }
}

describe("a virtual meeting through the real Host and the mock primary", () => {
  it("seeds, opens with the persona, talks, pauses and resumes, ends, and is summarized with feedback", async () => {
    host = await startRealHost();
    const app = await host.open();
    await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "meetings", "meetingWorker"], profile: "desktop" }, 60_000);

    const seeded = await meetingCommand(app, {
      type: "seedMeetingPersonas",
      personas: [{ name: "면접관", description: "시니어 채용 면접관. 답의 근거를 파고든다.", opens: "persona", feedback: "답의 구조를 봐 줘" }],
    });
    const persona = (seeded.personas as Array<{ id: string; name: string }>)[0]!;
    expect(persona.name).toBe("면접관");

    const started = await meetingCommand(app, {
      type: "startVirtualMeeting", title: "백엔드 면접 연습", personaId: persona.id, contextText: "다음 주 2차 면접", mode: "pushToTalk",
    });
    const meeting = started.meeting as Detail;
    expect(meeting).toMatchObject({ status: "recording", virtual: { personaName: "면접관", mode: "pushToTalk" } });
    const worker = new Worker(app, meeting.id);

    // The persona opens: the capture starts waiting for turn 0, whose reply is already being written.
    const start = await worker.capture("start", 0);
    expect(start.conversation).toMatchObject({ mode: "pushToTalk", personaName: "면접관", turn: 0, replyPending: true, offsetMs: 0 });
    await worker.report("started", { startedAt: new Date().toISOString() });
    const opening = await worker.hear(0);
    expect(opening).toEqual(["Mock opening on 백엔드 면접 연습.", "What would you like to start with?"]);

    await worker.say(1, "결제 시스템을 재설계했어요.");
    const answer = await worker.hear(1);
    expect(answer).toEqual(['Mock reply to "결제 시스템을 재설계했어요.".', "What else is on your mind?"]);

    await meetingCommand(app, { type: "pauseMeetingRecording", meetingId: meeting.id });
    await worker.capture("pause", 1);
    await worker.report("paused");
    await meetingCommand(app, { type: "resumeMeetingRecording", meetingId: meeting.id });
    // Every utterance was answered, so the app listens again instead of waiting.
    expect((await worker.capture("resume", 2)).conversation).toMatchObject({ turn: 1, replyPending: false });
    await worker.report("resumed");

    await meetingCommand(app, { type: "stopMeetingRecording", meetingId: meeting.id });
    await worker.capture("stop", 3);
    const mic = path.join(meeting.folder, "audio", "mic.m4a");
    const system = path.join(meeting.folder, "audio", "system.m4a");
    await writeFile(mic, "my voice");
    await writeFile(system, "persona voice");
    await worker.report("finished", {
      endedAt: new Date().toISOString(),
      files: [{ role: "mic", path: mic, bytes: 8, durationMs: 9_000 }, { role: "system", path: system, bytes: 13, durationMs: 9_000 }],
    });

    const done = await later(async () => {
      const detail = (await meetingCommand(app, { type: "getMeeting", meetingId: meeting.id })).meeting as Detail;
      expect(detail.status).toBe("ready");
      return detail;
    }, 90_000);
    expect(done).toMatchObject({
      title: "백엔드 면접 연습",
      persona: { id: persona.id, description: "시니어 채용 면접관. 답의 근거를 파고든다.", opens: "persona", feedback: "답의 구조를 봐 줘" },
      notes: { summary: "Mock summary of 5 transcript lines.", feedback: "Mock feedback on 5 transcript lines." },
    });

    const transcript = await meetingCommand(app, { type: "getMeetingTranscript", meetingId: meeting.id });
    const lines = (transcript.segments as Array<{ speaker: string; voice?: number; text: string }>)
      .map((segment) => `${segment.speaker === "me" ? "me" : `voice-${String(segment.voice)}`}: ${segment.text}`);
    expect(lines).toEqual([
      "voice-1: Mock opening on 백엔드 면접 연습.",
      "voice-1: What would you like to start with?",
      "me: 결제 시스템을 재설계했어요.",
      'voice-1: Mock reply to "결제 시스템을 재설계했어요.".',
      "voice-1: What else is on your mind?",
    ]);
    expect(transcript.voiceNames).toEqual([{ voice: 1, name: "면접관" }]);
  }, 240_000);
});

async function picky(real: RealHost, args: string[]): Promise<string> {
  try {
    const result = await execFileAsync(tsxBin, [cliEntry, ...args], { env: { ...process.env, PICKY_APP_SUPPORT_DIR: real.supportDir } });
    return result.stdout;
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    throw new Error(`picky ${args.join(" ")} exited ${String(failure.code)}: ${failure.stderr ?? ""}${failure.stdout ?? ""}`);
  }
}

describe("the virtual meeting CLI against the real Host", () => {
  it("saves, changes, lists, and removes personas, starts a meeting with a named one-time persona, and shows it with its feedback", async () => {
    host = await startRealHost();
    const real = host;
    const app = await real.open();
    await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "meetings", "meetingWorker"], profile: "desktop" }, 60_000);

    await picky(real, ["meeting-persona-save", "면접관", "--description", "근거를 파고든다", "--opens", "me"]);
    // Changing it by name sends its id as `personaId`: the list keeps one persona, changed.
    await picky(real, ["meeting-persona-save", "면접관", "--id", "면접관", "--feedback", "답의 구조를 봐 줘"]);
    const listed = JSON.parse(await picky(real, ["meeting-personas", "--json"])) as { personas: Array<{ name: string; description: string; opens: string; feedback: string }> };
    expect(listed.personas).toMatchObject([{ name: "면접관", description: "근거를 파고든다", opens: "me", feedback: "답의 구조를 봐 줘" }]);
    expect(await picky(real, ["meeting-personas"])).toContain("면접관  (the user opens)");

    const started = JSON.parse(await picky(real, [
      "meeting-virtual-start", "가격 가설", "--persona-prompt", "깐깐한 CFO. 숫자를 따진다.", "--persona-name", "CFO", "--persona-feedback", "숫자를 얼마나 지켜 냈는지 봐 줘",
      "--context", "Pro를 15달러로 올린다", "--json",
    ])) as { meeting: Detail & { context?: string } };
    expect(started.meeting).toMatchObject({ status: "recording", context: "Pro를 15달러로 올린다", virtual: { personaName: "CFO", mode: "pushToTalk" }, persona: { description: "깐깐한 CFO. 숫자를 따진다.", opens: "persona" } });
    expect(started.meeting.persona?.id).toBeUndefined();
    const meetingId = started.meeting.id;

    const worker = new Worker(app, meetingId);
    await worker.capture("start", 0);
    await worker.report("started");
    await worker.hear(0);
    await worker.say(1, "이탈은 2% 이내일 거예요.");
    await worker.hear(1);
    await picky(real, ["meeting-record-stop", meetingId]);
    await worker.capture("stop", 1);
    const mic = path.join(started.meeting.folder, "audio", "mic.m4a");
    await writeFile(mic, "my voice");
    await worker.report("finished", { files: [{ role: "mic", path: mic, bytes: 8, durationMs: 6_000 }] });

    const shown = await later(async () => {
      const text = await picky(real, ["meeting-show", meetingId]);
      expect(text).toContain("feedback:");
      return text;
    }, 90_000);
    expect(shown).toContain("talking with: CFO");
    expect(shown).toContain("Mock feedback on 5 transcript lines.");

    await picky(real, ["meeting-persona-remove", "면접관"]);
    expect(JSON.parse(await picky(real, ["meeting-personas", "--json"]))).toMatchObject({ personas: [] });
    // The meeting keeps the persona it was held with.
    expect(await picky(real, ["meeting-show", meetingId])).toContain("talking with: CFO");
  }, 240_000);
});
