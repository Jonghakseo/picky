import { describe, expect, it } from "vitest";
import { sceneFingerprint } from "./annotation-scene-policy";
import { firstGuideTarget, INITIAL_GUIDE_STATE, reduceGuide } from "./guide-session";
import { InteractionCoordinator } from "./interaction-coordinator";
import type { AgentAnnotation } from "./interaction-state";
import { decodeInteractionEvent } from "./scenario/codec";

const DISPLAY = { x: 0, y: 0, width: 100, height: 100 };

function drawing(id: string, shape: AgentAnnotation["shape"], rect?: AgentAnnotation["rect"]): AgentAnnotation {
  return { id, shape, displayFrame: DISPLAY, rect, spotlight: false, visualStyle: { palette: "actionBlue", keyline: "light" } };
}

describe("guide targets", () => {
  // parity: P14-101
  it("take the first guide mark of a reply that has its ring, and start one step with it", () => {
    const rect = { x: 10, y: 10, width: 20, height: 20 };
    const target = firstGuideTarget([drawing("box", "rect", rect), drawing("broken", "target"), drawing("click", "target", rect), drawing("later", "hover", rect)]);
    expect(target).toEqual({ annotationID: "click", kind: "click", rect, label: undefined });
    const { state } = reduceGuide(INITIAL_GUIDE_STATE, { type: "visibleTargetsChanged", targets: target ? [target] : [], goal: "send it" }, 0);
    expect(state).toMatchObject({ phase: { type: "awaitingUser", target: { annotationID: "click" } }, goal: "send it" });
  });

  it("start a step that has no spot, and nothing for plain drawings", () => {
    expect(firstGuideTarget([drawing("scroll", "step")])).toEqual({ annotationID: "scroll", kind: "step", label: undefined });
    expect(firstGuideTarget([drawing("line", "line")])).toBeUndefined();
  });
});

describe("the coordinator", () => {
  // parity: P14-073
  it("applies what an effect reports after the event that caused it, and what comes later after both", () => {
    const order: string[] = [];
    let ids = 0;
    const coordinator = new InteractionCoordinator({
      now: () => 0,
      makeID: () => `id-${(ids += 1)}`,
      publish: (projection, sequence) => order.push(`published ${sequence} ${projection.state.output.type}`),
      run: (effects) => {
        for (const effect of effects) {
          order.push(effect.type);
          if (effect.type === "captureTextContext") {
            coordinator.accept({ type: "textContextCaptured", inputID: "a", context: { id: "context" } }, { source: "text" });
            coordinator.accept({ type: "mainAgentSessionReset" }, { source: "system" }, () => order.push("in the reset's turn"));
          }
        }
      },
      trace: ({ sequence, journal }) => order.push(`traced ${sequence} ${journal.at(-1)?.kind}`),
    });
    coordinator.accept({ type: "textSubmitted", text: "hello", inputID: "a" }, { inputID: "a", source: "text" });
    expect(order).toEqual([
      "published 1 idle", "traced 1 stateChanged", "captureTextContext",
      "published 2 waitingForAgent", "traced 2 stateChanged", "recordContextOwnership", "submitText",
      "published 3 idle", "traced 3 stateChanged", "in the reset's turn",
    ]);
  });
});

describe("recorded events", () => {
  it("are read with the metadata older recordings lack or spell otherwise", () => {
    const read = (fields: object): unknown => decodeInteractionEvent({ quickReply: { contextId: "ctx", text: "hello", ...fields } });
    const reply = (originSource: string, replyKind: string): object => ({ type: "quickReply", contextID: "ctx", text: "hello", originSource, replyKind });
    expect(read({})).toEqual(reply("unknown", "unknown"));
    expect(read({ originSource: "wat", replyKind: "nope" })).toEqual(reply("unknown", "unknown"));
    expect(read({ originSource: "voice-follow-up", replyKind: "pickle-completion" })).toEqual(reply("voiceFollowUp", "pickleCompletion"));
    expect(read({ source: "voice" })).toEqual(reply("voice", "unknown"));
    expect(read({ source: "main" })).toEqual(reply("unknown", "main"));
    expect(decodeInteractionEvent({ narrationChunk: { contextID: "ctx", text: "hello" } })).toEqual({ type: "narrationChunk", contextID: "ctx", text: "hello", shouldSpeak: true, shouldSpeakFinalReply: false, leadingBreak: "space" });
  });
});

it("refuses a fingerprint whose pixels do not fill its size", () => {
  expect(sceneFingerprint(2, 2, new Uint8Array(3))).toBeUndefined();
});
