/** Cases of `PickyConversationTalkMachineTests`. The random conversations that Swift answered are in `../interaction/generated.test.ts`. */
import { describe, expect, it } from "vitest";
import type { TalkEffect, TalkInput, TalkReplyChunk, TalkState } from "./talk-machine";
import { INITIAL_TALK_STATE, reduceTalk } from "./talk-machine";

const start: TalkInput = { type: "start", generation: 1, turn: 0, replyPending: false };
const say = (text: string, at: number): TalkInput => ({ type: "userEnded", heard: { text, startMs: at, endMs: at + 100, typed: false } });
const chunk = (index: number, text: string, turn = 1): TalkInput => ({ type: "reply", chunk: { generation: 1, turn, index, kind: "text", text } });
const end = (kind: TalkReplyChunk["kind"], turn = 1): TalkInput => ({ type: "reply", chunk: { generation: 1, turn, index: 9, kind } });
const started: TalkInput = { type: "sentenceStarted" };
const ended: TalkInput = { type: "sentenceEnded", played: true };
const began: TalkInput = { type: "userBegan" };

/** Plays one input every 100 ms and returns what the last one did. */
function play(...inputs: readonly TalkInput[]): { readonly state: TalkState; readonly last: readonly TalkEffect[]; readonly all: readonly TalkEffect[] } {
  let state = INITIAL_TALK_STATE;
  let last: readonly TalkEffect[] = [];
  const all: TalkEffect[] = [];
  for (const [index, input] of [start, ...inputs].entries()) {
    ({ state, effects: last } = reduceTalk(state, input, index * 100));
    all.push(...last);
  }
  return { state, last, all };
}

const types = (effects: readonly TalkEffect[]): string[] => effects.map(({ type }) => type);

// parity: P17-063
it("makes the user's words a turn and thinks until the reply comes", () => {
  const { state, last } = play(say("안녕", 0));
  expect([state.phase, state.turn, last]).toEqual(["thinking", 1, [{ type: "utterance", generation: 1, turn: 1, text: "안녕", startMs: 0, endMs: 100, typed: false }, { type: "clearFailure" }]]);
});

// parity: P17-064, P17-065
it("says the first sentence, prepares the next, and shows one when it sounds", () => {
  const { all } = play(say("안녕", 0), chunk(0, "하나."), chunk(1, "둘."), started, ended);
  expect(types(all).slice(3)).toEqual(["speak", "prefetch", "showSpoken", "spoken", "speak"]);
});

describe("what counts as heard", () => {
  // parity: P17-066
  it("is each finished sentence with its times", () => {
    expect(play(say("안녕", 0), chunk(0, "하나."), started, ended).last).toEqual([{ type: "spoken", generation: 1, turn: 1, text: "하나.", startMs: 300, endMs: 400, interrupted: false }]);
  });

  // parity: P17-066, P17-067
  it("is a sentence up to where the user spoke over it, and the rest of the reply is dropped", () => {
    const { state, last } = play(say("안녕", 0), chunk(0, "하나."), chunk(1, "둘."), started, began);
    expect(last).toEqual([{ type: "stopSpeaking" }, { type: "spoken", generation: 1, turn: 1, text: "하나.", startMs: 400, endMs: 500, interrupted: true }, { type: "cancelReply", generation: 1, turn: 1 }]);
    expect(state).toMatchObject({ phase: "listening", queue: [] });
  });

  // parity: P17-066
  it("is nothing of a sentence that was cut before any sound", () => {
    expect(types(play(say("안녕", 0), chunk(0, "하나."), { type: "stopRequested" }).last)).toEqual(["stopSpeaking"]);
  });
});

// parity: P17-068
it("holds a sentence that is still being made while the user speaks, and says it if nothing was understood", () => {
  const held = play(say("안녕", 0), chunk(0, "하나."), began);
  expect([types(held.last), held.state.holding]).toEqual([["stopSpeaking"], true]);
  expect(types(play(say("안녕", 0), chunk(0, "하나."), began, { type: "userEnded" }).last)).toEqual(["speak"]);
  expect(types(play(say("안녕", 0), chunk(0, "하나."), began, say("잠깐", 300)).last)).toEqual(["stopSpeaking", "cancelReply", "utterance", "clearFailure"]);
});

// parity: P17-069
it("never says a sentence of another turn, of an older generation, or twice", () => {
  const older: TalkInput = { type: "reply", chunk: { generation: 0, turn: 1, index: 0, kind: "text", text: "옛말" } };
  expect(play(say("안녕", 0), chunk(0, "늦은 말", 0), older).state.queue).toEqual([]);
  expect(play(say("안녕", 0), chunk(0, "하나."), chunk(0, "하나.")).state.queue).toHaveLength(1);
});

// parity: P17-070
it("still says what came of a reply that failed, then gives the floor back", () => {
  const { state, all } = play(say("안녕", 0), chunk(0, "하나."), end("error"), started, ended);
  expect(types(all).slice(3)).toEqual(["speak", "replyFailed", "showSpoken", "spoken"]);
  expect(state.phase).toBe("listening");
  expect(types(play(say("안녕", 0), end("error"), say("다시", 300)).last)).toContain("clearFailure");
});

// parity: P17-071
it("skips a sentence that no voice can say", () => {
  expect(types(play(say("안녕", 0), chunk(0, "하나."), chunk(1, "둘."), { type: "sentenceEnded", played: false }).last)).toEqual(["voiceFailed", "speak"]);
});

// parity: P17-100
it("goes on with the next sentence when the device dropped one", () => {
  const { last } = play(say("안녕", 0), chunk(0, "하나."), chunk(1, "둘."), started, { type: "sentenceCut" });
  expect(last).toMatchObject([{ type: "spoken", interrupted: true }, { type: "speak", sentence: { text: "둘." } }]);
});

// parity: P17-072, P08-159
it("takes a typed line like a spoken one, and no blank one", () => {
  const typed = (text: string): TalkInput => ({ type: "userEnded", heard: { text, startMs: 5, endMs: 5, typed: true } });
  expect(types(play(say("안녕", 0), chunk(0, "하나."), started, typed("그만")).last)).toEqual(["stopSpeaking", "spoken", "cancelReply", "utterance", "clearFailure"]);
  expect(play(say("안녕", 0), chunk(0, "하나."), started, typed("  ")).last).toEqual([]);
});

// parity: P17-062
it("pauses and resumes where the Host says it was", () => {
  const paused = play(say("안녕", 0), { type: "pauseRequested" });
  expect(paused.state.phase).toBe("paused");
  const resume = (turn: number, replyPending: boolean): TalkState => reduceTalk(paused.state, { type: "resumeRequested", turn, replyPending }, 900).state;
  expect([resume(1, false).phase, resume(1, true).phase, resume(0, false)]).toMatchObject(["listening", "thinking", { phase: "thinking", turn: 1 }]);
});
