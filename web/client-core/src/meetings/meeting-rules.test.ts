/** The rules of live words and of listening, without a computer (PickyConversationTimingTests, PickyMeetingUpcomingAndCandidatesTests, PickyMeetingCaptureTests). */
import { describe, expect, it } from "vitest";
import { ConversationLines } from "./conversation-lines";
import { LiveTextBatches, LiveTranscript } from "./live-transcript";
import { SilenceClock, TurnDetector } from "./turn-detector";

describe("live words", () => {
  const started = () => {
    const time = { now: 0 };
    return { time, live: new LiveTranscript(() => time.now) };
  };

  // parity: P17-037, P17-038
  it("tells no sound from sound without words, and room noise from both", () => {
    const { time, live } = started();
    live.receive({ type: "level", db: -46 });
    time.now = 19.9;
    expect(live.health).toBe("listening");
    time.now = 20;
    expect(live.health).toBe("silent");
    for (; time.now <= 40; time.now += 1) live.receive({ type: "level", db: -20 });
    time.now = 39.9;
    expect(live.health).toBe("listening");
    time.now = 40;
    expect(live.health).toBe("stalled");
    live.receive({ type: "text", text: "hello", isFinal: false });
    expect(live.health).toBe("listening");
    // More than five quiet seconds begin a new stretch.
    live.receive({ type: "level", db: -20 });
    time.now = 46;
    live.receive({ type: "level", db: -20 });
    time.now = 61;
    live.receive({ type: "level", db: -20 });
    expect(live.health).toBe("listening");
    live.receive({ type: "liveUnavailable", reason: "no recognizer" });
    expect(live.health).toBe("unavailable");
  });

  // parity: P17-039, P17-040
  it("replaces what is not settled, stamps a line with its first moment, and keeps the last 50", () => {
    const { live } = started();
    live.receive({ type: "elapsed", ms: 4_000 });
    live.receive({ type: "text", text: "the price", isFinal: false });
    live.receive({ type: "elapsed", ms: 6_000 });
    live.receive({ type: "text", text: " ", isFinal: true });
    live.receive({ type: "text", text: " The price list. ", isFinal: true, speaker: "me" });
    live.receive({ type: "text", text: "next", isFinal: false });
    expect(live.lines).toEqual([{ id: 0, text: "The price list.", isFinal: true, speaker: "me", atMs: 4_000 }, { id: 1, text: "next", isFinal: false, atMs: 6_000 }]);
    for (let index = 0; index < 60; index += 1) live.receive({ type: "text", text: `line ${index}`, isFinal: true });
    expect([live.lines.length, live.lines.at(-1)?.text]).toEqual([50, "line 59"]);
  });

  it("go to the Host every two minutes, sooner when there are many, each line once", () => {
    const line = (id: number, isFinal = true, text = `l${id}`) => ({ id, text, isFinal, atMs: id * 1_000 });
    const batches = new LiveTextBatches(0);
    expect(batches.next([line(0)], 119)).toBeUndefined();
    expect(batches.next([line(0), line(1, false)], 120)).toEqual([{ atMs: 0, text: "l0" }]);
    expect(batches.next([line(0), line(1)], 200)).toBeUndefined();
    expect(batches.next(Array.from({ length: 41 }, (_, id) => line(id)), 201)).toHaveLength(40);
    expect(batches.next([line(50, true, "x".repeat(3_000))], 400)![0]!.text).toHaveLength(2_000);
  });
});

describe("the end of the user's words in hands-free", () => {
  const heard = (text: string, isFinal: boolean, startMs?: number, endMs?: number, heardAtMs = 0) => ({ text, isFinal, heardAtMs, ...(startMs === undefined ? {} : { startMs }), ...(endMs === undefined ? {} : { endMs }) });

  // parity: P17-076
  it("is a settled result and 1.2 quiet seconds; unsettled words keep it open", () => {
    const detector = new TurnDetector();
    expect(detector.observe(heard("the", false, 10_000, 10_400), 100)).toBe(true);
    expect(detector.observe(heard("the price", true, 10_000, 11_500), 100.8)).toBe(false);
    detector.observe(heard("and", false, 11_600, 11_800), 101);
    expect([detector.check(103), detector.hearing]).toEqual([undefined, "the price and"]);
    detector.observe(heard("and the date", true, 11_600, 12_400), 103.2);
    expect(detector.check(104.3)).toBeUndefined();
    expect(detector.check(104.5)).toEqual({ text: "the price and the date", startMs: 10_000, endMs: 12_400 });
    expect(detector.check(110)).toBeUndefined();
  });

  // parity: P17-077
  it("gives up words that never settle after eight seconds", () => {
    const detector = new TurnDetector();
    detector.observe(heard("uh", false), 0);
    expect([detector.check(5), detector.check(7.9), detector.check(8)]).toEqual([undefined, undefined, null]);
  });

  // parity: P17-078
  it("takes a lone full stop for nothing said", () => {
    const detector = new TurnDetector();
    expect([detector.observe(heard(".", false, 0, 200), 0), detector.observe(heard(" ? ", true, 0, 200), 0.1), detector.check(5)]).toEqual([false, false, undefined]);
    expect(detector.observe(heard("right", true, 6_000, 6_300), 6)).toBe(true);
    detector.observe(heard("?", true, 6_300, 6_500), 6.4);
    expect(detector.check(8)).toMatchObject({ text: "right", endMs: 6_500 });
  });

  // parity: P17-081
  it("starts an utterance at its settled words, or shortly before the first ones arrived", () => {
    const detector = new TurnDetector();
    detector.observe(heard("now", false, 25_440, 51_400, 51_500), 0);
    detector.observe(heard("now we", true, 50_460, 57_600, 58_000), 0.5);
    expect(detector.check(3)).toMatchObject({ startMs: 50_460, endMs: 57_600 });
    detector.observe(heard("now", false, 25_440, 51_400, 51_500), 4);
    expect(detector.finishNow()).toEqual({ text: "now", startMs: 50_000, endMs: 51_400 });
    expect(detector.finishNow()).toBeUndefined();
  });
});

// parity: P17-053
it("five quiet minutes are told once, and the other side's time is not quiet", () => {
  const clock = new SilenceClock(0);
  expect([clock.check(240, false), clock.check(539, true), clock.check(540, true), clock.check(900, true)]).toEqual([false, false, true, false]);
  clock.activity(1_000);
  expect([clock.check(1_299, true), clock.check(1_300, true)]).toEqual([false, true]);
});

describe("the words on a conversation's card", () => {
  // parity: P17-073
  it("are the last 80, one line for one reply, with unsettled words at the end", () => {
    const words = new ConversationLines();
    const texts = () => words.lines.map(({ text, isFinal }) => (isFinal ? text : `${text}…`));
    words.showSpoken("One.", 0);
    words.showSpoken("Two.", 0);
    words.showHearing("I th", 1);
    words.showHearing("I think", 1);
    words.showUtterance("typed", 1, true);
    words.showSpoken("Three.", 1);
    expect(texts()).toEqual(["One. Two.", "typed", "Three.", "I think…"]);
    words.showUtterance("I think so", 2, false);
    expect(texts().at(-1)).toBe("I think so");
    for (let turn = 3; turn < 100; turn += 1) words.showSpoken(`r${turn}`, turn);
    expect([words.lines.length, words.lines.at(-1)?.text]).toEqual([80, "r99"]);
  });

  // parity: P17-074
  it("lose words that led to nothing", () => {
    const words = new ConversationLines();
    words.showHearing("uh", 1);
    words.clearHearing();
    expect(words.lines).toEqual([]);
  });
});
