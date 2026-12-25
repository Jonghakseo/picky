/** PickyTests/PickyConversationTalkMachineTests.swift: the counterexamples of tools/virtual-meeting/tla/VirtualTalk.tla and the rules around them. */
import { describe, expect, it } from "vitest";
import { ConversationMachine, type TalkEffect, type TalkEvent } from "./conversation-machine";

const text = (turn: number, index: number, words: string, generation = 1): TalkEvent => ({ type: "reply", chunk: { generation, turn, index, kind: "text", text: words } });
const over = (turn: number, kind: "done" | "error" = "done"): TalkEvent => ({ type: "reply", chunk: { generation: 1, turn, index: 0, kind } });
const say = (words: string, startMs = 0, endMs = 0): TalkEvent => ({ type: "userEnded", heard: { text: words, startMs, endMs } });
const listening = (turn = 0): ConversationMachine => {
  const machine = new ConversationMachine();
  machine.handle({ type: "start", generation: 1, turn, replyPending: false }, 0);
  return machine;
};
/** Asked, and the first sentence of the answer sounds since 200 ms. */
const answering = (): ConversationMachine => {
  const machine = listening();
  machine.handle(say("question"), 0);
  machine.handle(text(1, 0, "One."), 100);
  machine.handle({ type: "sentenceStarted" }, 200);
  return machine;
};
const messages = (effects: readonly TalkEffect[]): string[] => effects.flatMap((effect) => {
  if (effect.type === "spoken") return [`spoken ${effect.spoken.turn}${effect.spoken.interrupted ? " cut" : ""} ${effect.spoken.startMs}-${effect.spoken.endMs}`];
  if (effect.type === "cancelReply") return [`cancel ${effect.cancel.turn}`];
  return effect.type === "utterance" ? [`utter ${effect.utterance.turn}`] : [];
});
const speaks = (words: string, turn = 1): TalkEffect => ({ type: "speak", sentence: { turn, text: words } });

describe("no stale speech", () => {
  // parity: P23-287
  it("drops the reply to words the user has already gone past, and one of another run", () => {
    const machine = listening();
    machine.handle(say("Raise the price?"), 1_000);
    expect(messages(machine.handle(say("No, churn first."), 3_000))).toEqual(["cancel 1", "utter 2"]);
    expect(machine.handle(text(1, 0, "late"), 3_500)).toEqual([]);
    expect(machine.handle(text(2, 0, "of an earlier run", 0), 3_600)).toEqual([]);
    expect(machine.handle(text(2, 0, "Churn was 3%."), 4_000)).toEqual([speaks("Churn was 3%.", 2)]);
    expect(machine.handle(text(2, 0, "Churn was 3%."), 4_100)).toEqual([]);
  });
});

describe("nothing said stays unanswered", () => {
  // parity: P17-052, P23-284
  it("waits for a reply that is owed at the start and after a pause", () => {
    for (const turn of [0, 3]) {
      const machine = new ConversationMachine();
      machine.handle({ type: "start", generation: 1, turn, replyPending: true }, 0);
      expect([machine.phase, machine.handle(text(turn, 0, "Hello."), 10)]).toEqual(["thinking", [speaks("Hello.", turn)]]);
    }
    const machine = listening();
    machine.handle(say("question"), 1_000);
    machine.handle({ type: "pause" }, 1_200);
    expect(machine.handle(text(1, 0, "late"), 1_300)).toEqual([]);
    machine.handle({ type: "resume", turn: 1, replyPending: true }, 1_400);
    expect([machine.phase, machine.handle(text(1, 0, "again"), 1_500)]).toEqual(["thinking", [speaks("again")]]);
  });

  it("still waits when the resume was made before the last words reached the Host", () => {
    const machine = listening(3);
    expect(messages(machine.handle(say("one more thing"), 2_000))).toEqual(["utter 4"]);
    machine.handle({ type: "pause" }, 2_100);
    machine.handle({ type: "resume", turn: 3, replyPending: false }, 2_400);
    expect([machine.phase, machine.handle(text(4, 0, "Go on."), 2_600)]).toEqual(["thinking", [speaks("Go on.", 4)]]);
  });

  it("gives the floor back when the reply failed, and forgets the failure with the next words", () => {
    const machine = listening();
    machine.handle(say("question"), 0);
    expect(machine.handle(over(1, "error"), 10)).toEqual([{ type: "failure", failure: "reply" }]);
    expect(machine.phase).toBe("listening");
    expect(machine.handle(say("again"), 20)).toContainEqual({ type: "failure", failure: undefined });
  });
});

describe("what was heard is written", () => {
  // parity: P17-054, P23-288
  it("reports the sentence that an end, a pause, or the user cut, before anything else", () => {
    for (const type of ["stop", "pause"] as const) {
      const effects = answering().handle({ type }, 900);
      expect([effects[0], messages(effects)]).toEqual([{ type: "stopSpeaking" }, ["spoken 1 cut 200-900"]]);
    }
    expect(messages(answering().handle(say("the point, please", 600, 900), 900))).toEqual(["spoken 1 cut 200-900", "cancel 1", "utter 2"]);
    const machine = answering();
    expect(messages(machine.handle({ type: "userBegan" }, 700))).toEqual(["spoken 1 cut 200-700", "cancel 1"]);
    // A cough is nothing; words need no second cancel.
    expect(machine.handle({ type: "userEnded", heard: undefined }, 1_000)).toEqual([]);
    machine.handle({ type: "userBegan" }, 1_100);
    expect(messages(machine.handle(say("I disagree"), 1_500))).toEqual(["utter 2"]);
  });

  it("reports each sentence as it ends, and not one that never sounded", () => {
    const machine = listening();
    machine.handle(say("question"), 0);
    machine.handle(text(1, 0, "One."), 100);
    expect(machine.handle(text(1, 1, "Two."), 150)).toEqual([{ type: "prefetch", text: "Two." }]);
    machine.handle({ type: "sentenceStarted" }, 200);
    const ended = machine.handle({ type: "sentenceEnded", isPlayed: true }, 1_200);
    expect([messages(ended), ended.at(-1)]).toEqual([["spoken 1 200-1200"], speaks("Two.")]);
    expect(messages(machine.handle(say("wait"), 1_300))).toEqual(["cancel 1", "utter 2"]);
  });

  it("goes on after a sentence whose sound was dropped, or that no voice could say", () => {
    const machine = answering();
    machine.handle(over(1), 250);
    expect(messages(machine.handle({ type: "sentenceCut" }, 700))).toEqual(["spoken 1 cut 200-700"]);
    expect(machine.phase).toBe("listening");
    const mute = listening();
    mute.handle(say("question"), 0);
    mute.handle(text(1, 0, "One."), 100);
    mute.handle(text(1, 1, "Two."), 110);
    expect(mute.handle({ type: "sentenceEnded", isPlayed: false }, 300)).toEqual([{ type: "failure", failure: "voice" }, speaks("Two.")]);
  });
});

describe("whose turn it is", () => {
  it("comes back when the last sentence was heard, also after an error in the middle", () => {
    for (const kind of ["done", "error"] as const) {
      const machine = answering();
      machine.handle(over(1, kind), 220);
      expect(machine.phase).toBe("speaking");
      machine.handle({ type: "sentenceEnded", isPlayed: true }, 900);
      expect(machine.phase).toBe("listening");
    }
  });

  it("is the Host's to pause: nothing is said meanwhile, and a stray resume changes nothing", () => {
    const machine = listening();
    machine.handle({ type: "resume", turn: 5, replyPending: true }, 0);
    expect([machine.phase, machine.turn]).toEqual(["listening", 0]);
    machine.handle({ type: "pause" }, 0);
    expect(machine.handle(say("meanwhile"), 10)).toEqual([]);
    machine.handle({ type: "stop" }, 20);
    expect(machine.phase).toBe("off");
  });

  it("holds an answer back while the user speaks, and plays it when nothing was said", () => {
    const machine = listening();
    machine.handle(say("question"), 0);
    machine.handle({ type: "userBegan" }, 100);
    expect(machine.handle(text(1, 0, "One."), 200)).toEqual([{ type: "prefetch", text: "One." }]);
    expect(machine.handle({ type: "userEnded", heard: undefined }, 500)).toEqual([speaks("One.")]);
    // One that is still being made waits too, and its late start counts for nothing.
    expect(machine.handle({ type: "userBegan" }, 550)).toEqual([{ type: "stopSpeaking" }]);
    expect(machine.handle({ type: "sentenceStarted" }, 560)).toEqual([]);
    expect(machine.handle({ type: "userEnded", heard: undefined }, 700)).toEqual([speaks("One.")]);
  });
});
