/** The scenarios of the composed turn (`../interaction/turn.test.ts` plays them on the pure function), from the ports to the overlay. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ScenarioRecord } from "../interaction/scenario/record";
import type { TurnScenario } from "../interaction/scenario/turn-player";
import { playThroughRuntime } from "./testing/turn-scenario";
import { VOICE_TEXTS } from "./voice-text";

const FILE = new URL("../../../../contracts/voice/turn/companion-manager-tests.turn.json", import.meta.url);
const { scenarios } = JSON.parse(readFileSync(FILE, "utf8")) as { readonly scenarios: readonly TurnScenario[] };

/** The pure player writes notices as their names, and failures as it likes. */
const SPOKEN_AS: Readonly<Record<string, string>> = {
  "[preparingResponse]": VOICE_TEXTS["agent.summary.preparingResponse"].ko,
  "[sentToPickle]": VOICE_TEXTS["directMessage.steerDelivered"].ko,
  "[voiceTargetRemoved]": VOICE_TEXTS["error.voice.targetRemoved"].ko,
  "[newConversation]": VOICE_TEXTS["agent.summary.newConversation"].ko,
  "[contextEmpty]": VOICE_TEXTS["error.directMessage.contextEmpty"].ko,
  "보내지 못했어요: 디스크": VOICE_TEXTS["error.directMessage.deliverFailed"].ko.replace("%@", "디스크"),
};

function inRealWords(value: unknown): unknown {
  if (typeof value === "string") return SPOKEN_AS[value] ?? value;
  return Array.isArray(value) ? value.map(inRealWords) : value;
}

/**
 * The Swift tests hand words and failures to `CompanionManager` past its recorder, which stays idle. These five need that: with a working
 * recorder a release goes on as "finalizing" until the words are there, an utterance without words fails before it is sent, and a press
 * during that time starts nothing (P13-039). All others record.
 */
const PAST_THE_RECORDER: ReadonlySet<string> = new Set([
  "voiceInputAbortDoesNotTouchPickleWhenNoResponseIsInFlight",
  "emptyVoiceFollowUpReceiptClearsProcessingState",
  "idleVoicePresentationDoesNotClearPressedHoverIDBeforeSubmit",
  "newerPTTPressKeepsOlderSnapshotUntilItsEffectSettles",
  "staleDictationErrorOnlyRetiresItsOwnSnapshot",
]);

describe("the composed turn's scenarios through the runtime", () => {
  it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", async (name, scenario) => {
    const records = await playThroughRuntime(scenario, PAST_THE_RECORDER.has(name));
    for (const [index, { at, expect: expected }] of scenario.steps.entries()) {
      if (!expected) continue;
      const { reveals, ...rest } = expected as ScenarioRecord & { readonly reveals?: readonly number[] };
      const words = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, inRealWords(value)]));
      expect(records[index], `step ${index} at ${at} s`).toMatchObject(words);
      if (reveals) expect(records[index].reveals).toEqual(expect.arrayContaining([...reveals]));
    }
  });
});
