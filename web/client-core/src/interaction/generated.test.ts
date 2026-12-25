/** Random sequences answered by Swift (contracts/voice/README.md, "Generated sequences"). A failure names the seeds of the batch. */
import { describe, expect, it } from "vitest";
import { digestOf } from "./scenario/canonical";
import { generatedAnswers } from "./scenario/files";
import { GENERATED_SETS, SEQUENCES_PER_DIGEST, batchDigests } from "./scenario/generated-sets";

const answers = generatedAnswers();
/** The whole interaction set took 85 s on the Windows VM beside another test file, and the next longest 19 s. */
const LIMIT_MS = 120_000;
const INTERACTION_PARTS = 4;

/** `part` of `parts` equal ones: a long set as several tests, so that none of them blocks its worker for a minute. */
function expectSwiftAnswers(set: string, part = 0, parts = 1): void {
  const { count, make } = GENERATED_SETS[set];
  const recorded = answers.sets[set];
  expect({ sequencesPerDigest: answers.sequencesPerDigest, sequences: recorded.sequences }).toEqual({ sequencesPerDigest: SEQUENCES_PER_DIGEST, sequences: count });
  const batches = recorded.digests.length / parts;
  const [firstBatch, first] = [part * batches, part * batches * SEQUENCES_PER_DIGEST];
  expect(Number.isInteger(batches)).toBe(true);
  const mine = batchDigests(Array.from({ length: Math.min(batches * SEQUENCES_PER_DIGEST, count - first) }, (_, index) => digestOf(make(first + index + 1).answers)));
  expect(mine).toHaveLength(batches);
  const wrong = mine.flatMap((digest, index) => {
    const batch = firstBatch + index;
    return digest === recorded.digests[batch] ? [] : [`seeds ${batch * SEQUENCES_PER_DIGEST + 1} to ${(batch + 1) * SEQUENCES_PER_DIGEST}`];
  });
  expect(wrong).toEqual([]);
}

describe("generated sequences", { timeout: LIMIT_MS }, () => {
  // parity: P14-069, P14-072, P14-073, P14-079, P14-080, P14-086
  it.each(Array.from({ length: INTERACTION_PARTS }, (_, part) => part + 1))(`move the interaction machine through the same states as in Swift, part %i of ${INTERACTION_PARTS}`, (part) => expectSwiftAnswers("interaction", part - 1, INTERACTION_PARTS));

  // parity: P14-079, P14-084
  it("forget the oldest closed replies, ended turns and steps as in Swift", () => expectSwiftAnswers("crowded"));

  // parity: P14-042
  it("move the cursor machine through the same states as in Swift", () => expectSwiftAnswers("cursor"));

  // parity: P14-031, P14-032, P14-033, P14-034, P14-035, P14-036, P13-052
  it("are read aloud, weighed and previewed as in Swift", () => expectSwiftAnswers("text"));

  // parity: P14-077
  it("weigh every kind of character as in Swift", () => expectSwiftAnswers("weight"));

  // parity: P14-102, P14-103, P14-104, P14-105
  it("lead a guide through the same steps as in Swift", () => expectSwiftAnswers("guide"));

  // parity: P14-107
  it("settle the screen after a guide step at the same sample as in Swift", () => expectSwiftAnswers("settle"));

  // parity: P14-092, P14-093, P14-099
  it("show and hide drawings after the same samples as in Swift", () => expectSwiftAnswers("stability"));

  // parity: P14-096, P14-097, P14-098
  it("compare screens as in Swift", () => expectSwiftAnswers("scene"));

  // parity: P15-135, P15-136, P15-137, P16-089
  it("color the strokes for the same screenshots as in Swift", () => expectSwiftAnswers("palette"));

  // parity: P16-096, P16-097, P16-098, P16-099
  it("read the look of covered text off the same pixels as in Swift", () => expectSwiftAnswers("replaceText"));

  // parity: P13-108
  it("drop the same repeated replies as in Swift", () => expectSwiftAnswers("repeat"));

  // parity: P17-066, P17-067, P17-068, P17-069
  it("hold a spoken conversation as in Swift", () => expectSwiftAnswers("talk"));

  // parity: P13-138, P13-148, P13-149, P13-154, P13-155, P13-156, P13-157, P13-160, P13-161, P14-002
  it("treat the texts around the speech services as in Swift", () => expectSwiftAnswers("services"));

  // parity: P14-037
  it("give the cursor the same look for every claim on it as in Swift", () => expectSwiftAnswers("policy"));
});
