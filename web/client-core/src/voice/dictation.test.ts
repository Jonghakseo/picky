import { beforeEach, describe, expect, it } from "vitest";
import { Dictation } from "./dictation";
import type { DictationSource } from "./dictation";
import { CaptureProblem } from "./ports";
import { FakeClock, settle } from "./testing/fake-clock";
import { FakeMicrophone, FakeRecognizer, tone } from "./testing/fake-ports";
import type { Transcriber } from "./transcription";
import { OnDeviceTranscriber } from "./transcription";

let clock: FakeClock;
let microphone: FakeMicrophone;
let recognizer: FakeRecognizer;
let told: string[];
let transcriber: Transcriber;
let dictation: Dictation;

function makeDictation(capture = microphone): Dictation {
  return new Dictation({
    capture,
    clock,
    log: () => {},
    transcriber: () => transcriber,
    hints: () => ({ agentName: "Picky", contextTerms: [] }),
    noSpeechMessage: () => "no speech",
    listener: {
      phaseChanged: (phase) => told.push(phase),
      transcript: (id, text) => told.push(`${id} said ${text}`),
      failed: (id, message) => told.push(`${id} failed: ${message}`),
      discarded: (id) => told.push(`${id} discarded`),
    },
  });
}

beforeEach(() => {
  clock = new FakeClock();
  microphone = new FakeMicrophone();
  recognizer = new FakeRecognizer();
  transcriber = new OnDeviceTranscriber(recognizer);
  told = [];
  dictation = makeDictation();
});

async function record(seconds = 1.5, source: DictationSource = "shortcut"): Promise<void> {
  dictation.start("a", source);
  await settle();
  microphone.hear(tone(0.1));
  await clock.pass(seconds);
  dictation.stop(source);
  await settle();
}

describe("a voice input", () => {
  it("goes from the open microphone to its words", async () => {
    await record();
    expect([microphone.isOpen, recognizer.isFinishing]).toEqual([false, true]);
    recognizer.listener?.final(" 설정 열어 줘 ");
    expect(told).toEqual(["preparing", "recording", "finalizing", "idle", "a said 설정 열어 줘"]);
    await clock.pass(30);
    expect(told).toHaveLength(5);
  });

  // parity: P13-058, P20-137
  it("under a second is a slip", async () => {
    await record(0.9);
    expect(told.slice(-2)).toEqual(["idle", "a discarded"]);
    expect(microphone.isOpen).toBe(false);
  });

  // parity: P20-138
  it("whose key comes up before the microphone is open is a slip too, and the microphone closes", async () => {
    dictation.start("a", "shortcut");
    dictation.stop("shortcut");
    await settle();
    expect(told).toEqual(["preparing", "idle", "a discarded"]);
    expect(microphone).toMatchObject({ opened: 1, isOpen: false });
  });

  // parity: P20-139
  it("does not disturb the next one when it opens its microphone late", async () => {
    const opened: string[] = [];
    let openLate = (): void => {};
    const quick = microphone.open.bind(microphone);
    microphone.open = (listener) => new Promise((resolve) => { openLate = () => resolve({ close: async () => void opened.push("a closed") }); microphone.open = quick; void listener; });
    dictation.start("a", "shortcut");
    await settle();
    dictation.stop("shortcut");
    await settle();
    dictation.start("b", "shortcut");
    await settle();
    openLate();
    await settle();
    expect([opened, microphone.isOpen, dictation.phase]).toEqual([["a closed"], true, "recording"]);
    await clock.pass(1.5);
    dictation.stop("shortcut");
    await settle();
    recognizer.listener?.final("다시");
    expect(told.at(-1)).toBe("b said 다시");
  });

  // parity: P13-146, P20-144
  it("without words says so", async () => {
    await record();
    recognizer.listener?.final("");
    expect(told.at(-1)).toBe("a failed: no speech");
  });

  // parity: P13-143, P20-142
  it("goes on with what it has when the last word does not come", async () => {
    await record();
    recognizer.listener?.partial("설정 열어");
    await clock.pass(1.7);
    expect(told.at(-1)).toBe("finalizing");
    await clock.pass(0.1);
    expect(told.at(-1)).toBe("a said 설정 열어");
    recognizer.listener?.final("설정 열어 줘");
    expect(told.at(-1)).toBe("a said 설정 열어");
  });

  // parity: P17-089
  it("keeps what is said before the service is ready, in order", async () => {
    const heard: number[] = [];
    let open = (): void => {};
    transcriber = {
      start: () => new Promise((resolve) => {
        open = () => resolve({ fallbackSeconds: 12, append: (pcm) => heard.push(pcm.length, pcm[0]), finish: () => heard.push(-1), cancel: () => {} });
      }),
    };
    dictation.start("a", "shortcut");
    await settle();
    const reused = new Uint8Array(2).fill(1);
    microphone.hear(reused);
    reused.fill(9);
    microphone.hear(new Uint8Array(4).fill(2));
    await clock.pass(1);
    microphone.lastFrames = new Uint8Array(6).fill(3);
    dictation.stop("shortcut");
    await settle();
    expect(heard).toEqual([]);
    open();
    await settle();
    expect(heard).toEqual([2, 1, 4, 2, 6, 3, -1]);
  });

  it("does not wait for a microphone that never closes", async () => {
    microphone.close = () => new Promise(() => {});
    await record();
    expect(recognizer.isFinishing).toBe(false);
    await clock.pass(0.3);
    expect(recognizer.isFinishing).toBe(true);
  });

  // parity: P13-039, P20-140
  it("keeps a second one from starting", async () => {
    dictation.start("a", "composer");
    dictation.start("b", "shortcut");
    dictation.stop("shortcut");
    await settle();
    expect([microphone.opened, told]).toEqual([1, ["preparing", "recording"]]);
  });
});

describe("a voice input that fails", () => {
  it.each([
    ["accessDenied", "microphone permission is required for push to talk."],
    ["noDevice", "couldn't find a microphone."],
    ["deviceBusy", "another app is using the microphone."],
  ] as const)("to open the microphone (%s) says why", async (code, message) => {
    microphone.problem = new CaptureProblem(code);
    dictation.start("a", "shortcut");
    await settle();
    expect(told).toEqual(["preparing", "idle", `a failed: ${message}`]);
  });

  it("because the device went away says so once", async () => {
    dictation.start("a", "shortcut");
    await settle();
    microphone.fail(new CaptureProblem("deviceLost"));
    recognizer.listener?.failed("late");
    expect(told.at(-1)).toBe("a failed: couldn't recover from audio device change.");
    expect(told).toHaveLength(4);
  });

  it("because the service is not set up closes the microphone", async () => {
    transcriber = { start: () => Promise.reject(new Error("Groq speech recognition is missing: api key.")) };
    dictation.start("a", "shortcut");
    await settle();
    expect(told.at(-1)).toBe("a failed: Groq speech recognition is missing: api key.");
    expect(microphone.isOpen).toBe(false);
  });
});

describe("the composer's microphone", () => {
  // parity: P20-145
  it("that hears nothing ends without a failure", async () => {
    await record(1.5, "composer");
    recognizer.listener?.final(" ");
    expect(told.at(-1)).toBe("a discarded");
  });

  // parity: P13-166
  it("that is called off reports nothing later", async () => {
    await record(1.5, "composer");
    dictation.cancel();
    recognizer.listener?.final("늦은 말");
    expect(told.slice(-2)).toEqual(["idle", "a discarded"]);
  });
});
