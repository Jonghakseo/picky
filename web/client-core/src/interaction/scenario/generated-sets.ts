/** The generated sequences whose Swift answers are kept as digests in `contracts/voice/port/generated.json`, twenty sequences to a digest. */
import { digestOf, writtenTransition, writtenVoiceTransition } from "./canonical";
import { crowdedInteraction, generatedCursor, generatedInteraction } from "./generate";
import type { PureCase } from "./generate-pure";
import { guideCase, paletteCase, policyCase, repeatCase, replaceTextCase, sceneCase, settleCase, stabilityCase, textCase, weightCase } from "./generate-pure";
import { servicesCase, talkCase } from "../../voice/scenario/generate-voice";
import { playCursor, playInteraction } from "./player";

export const SEQUENCES_PER_DIGEST = 20;

const WEIGHED_CHARACTERS = Array.from({ length: 0x3400 }, (_, code) => code).concat(Array.from({ length: 700 }, (_, index) => 0x3400 + index * 73).filter((code) => code < 0xd800 || code > 0xdfff));

function interactionCase(sequence: ReturnType<typeof generatedInteraction>): PureCase {
  return { input: { machine: "interaction", ...sequence }, answers: playInteraction(sequence).map(writtenTransition) };
}

function cursorCase(seed: number): PureCase {
  const sequence = generatedCursor(seed);
  return { input: { machine: "cursor", ...sequence }, answers: playCursor(sequence).map(writtenVoiceTransition) };
}

/** `count` seeds from 1. */
export const GENERATED_SETS: Readonly<Record<string, { readonly count: number; readonly make: (seed: number) => PureCase }>> = {
  interaction: { count: 4000, make: (seed) => interactionCase(generatedInteraction(seed)) },
  crowded: { count: 3, make: (sort) => interactionCase(crowdedInteraction(sort)) },
  cursor: { count: 2000, make: cursorCase },
  text: { count: 1000, make: textCase },
  guide: { count: 600, make: guideCase },
  settle: { count: 400, make: settleCase },
  stability: { count: 400, make: stabilityCase },
  scene: { count: 600, make: sceneCase },
  repeat: { count: 100, make: repeatCase },
  palette: { count: 1000, make: paletteCase },
  replaceText: { count: 1000, make: replaceTextCase },
  policy: { count: 1, make: policyCase },
  talk: { count: 1500, make: talkCase },
  services: { count: 500, make: servicesCase },
  weight: { count: 1, make: () => weightCase(WEIGHED_CHARACTERS) },
};

/** The first seed of each batch, and its digest from the digests of its sequences. */
export function batchDigests(sequenceDigests: readonly string[]): string[] {
  const digests: string[] = [];
  for (let first = 0; first < sequenceDigests.length; first += SEQUENCES_PER_DIGEST) digests.push(digestOf(sequenceDigests.slice(first, first + SEQUENCES_PER_DIGEST)));
  return digests;
}
