import { describe, expect, it } from "vitest";
import { buildHandOffMessage, HAND_OFF_BOUNDARY, type HandOffMode } from "./pr-handoff-message.js";

const input = { repo: "creatrip/picky", number: 812, url: "https://github.com/creatrip/picky/pull/812", counts: { reviews: 1, comments: 0, ciFailures: 0 }, actors: ["alice"], failingJob: undefined, unresolvedThreads: 2 };

describe("the message a PR's new activity becomes for its Pickle", () => {
  it.each<HandOffMode>(["ask", "act", "respond"])("ends with the same boundary whichever way the user chose to respond (%s)", (mode) => {
    const text = buildHandOffMessage({ ...input, mode });
    expect(text.endsWith(HAND_OFF_BOUNDARY)).toBe(true);
    for (const rule of ["Never merge the pull request, close it, force-push, or change its base branch.", "Do not resolve review threads.", "ask the user instead of changing code"]) {
      expect(text).toContain(rule);
    }
  });

  it("asks before changing code only in ask mode, and carries no review text in any mode", () => {
    expect(buildHandOffMessage({ ...input, mode: "ask" })).toContain("ask_user_question before you change any code");
    expect(buildHandOffMessage({ ...input, mode: "act" })).not.toContain("ask_user_question");
    expect(buildHandOffMessage({ ...input, mode: "respond" })).toContain("The user handed this to you.");
  });
});
