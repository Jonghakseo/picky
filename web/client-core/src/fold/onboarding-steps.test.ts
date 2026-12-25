/** The rules of first-run setup, from `PickyOnboardingTests.swift`; the names in quotes are its tests. */
import { describe, expect, it } from "vitest";
import { OnboardingSteps, type OnboardingProgress, type Readiness } from "./onboarding-steps";

const DATE = 821_692_800.123;
const ready = (...granted: boolean[]): Readiness => ({ model: { kind: "ready" }, permissions: (granted.length > 0 ? granted : [true, true]).map((isGranted) => ({ isGranted })) });

function setup(progress: OnboardingProgress = { practiceStarted: false }) {
  const saved: OnboardingProgress[] = [];
  const disk = { fails: false, presentations: 0 };
  const steps = new OnboardingSteps({
    save: async (next) => {
      if (disk.fails) throw new Error("no space");
      saved.push(next);
    },
    onChanged: () => {},
    onRequestPresentation: () => { disk.presentations += 1; },
  });
  steps.load(progress);
  return { steps, saved, disk };
}

function practice() {
  const at = setup();
  at.steps.updateReadiness(ready());
  at.steps.sampleOpened(false);
  return at;
}
const written = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("who sees setup, and which step", () => {
  // parity: P26-047
  it('"stepFollowsAccountThenPermissionsThenReady"', () => {
    const { steps } = setup();
    steps.updateReadiness({ ...ready(true, false), model: { kind: "missing" } });
    expect(steps.stage).toBe("account");
    steps.updateReadiness({ ...ready(true, false), model: { kind: "failed", message: "offline" } });
    expect(steps.stage).toBe("account");
    steps.updateReadiness(ready(true, false));
    expect(steps.stage).toBe("permissions");
    // Everything is allowed now, but the user moves on by hand.
    steps.updateReadiness(ready());
    expect(steps.stage).toBe("permissions");
    steps.confirmPermissions();
    expect(steps.stage).toBe("ready");
  });

  // parity: P26-048
  it('"alreadyPreparedMacGoesStraightToReady"', () => {
    const { steps } = setup();
    steps.updateReadiness(ready());
    expect(steps.stage).toBe("ready");
  });

  // parity: P26-049
  it('"briefModelRecheckDuringPracticeKeepsTheStepButLostAccountDoesNot"', () => {
    const { steps } = practice();
    steps.updateReadiness({ ...ready(), model: { kind: "checking" } });
    expect(steps.stage).toBe("practice");
    steps.updateReadiness({ ...ready(), model: { kind: "missing" } });
    expect(steps.stage).toBe("account");
  });

  // parity: P26-059
  it('"skippingIsIgnoredUntilTheMacIsReady", and the end says whether a reply came', async () => {
    const { steps, saved } = setup();
    steps.finish();
    steps.updateReadiness(ready(false));
    steps.finish();
    expect([steps.isPresented, steps.progress.completion]).toEqual([true, undefined]);
    steps.updateReadiness(ready());
    steps.confirmPermissions();
    steps.finish();
    await written();
    expect([steps.isPresented, steps.stage]).toEqual([false, "completed"]);
    expect(saved).toEqual([{ practiceStarted: false, completion: "skipped" }]);

    const replied = practice();
    replied.steps.began("a");
    replied.steps.captured("a", "ctx");
    replied.steps.replied("ctx", "three lines", DATE);
    replied.steps.finish();
    await written();
    expect(replied.saved.at(-1)).toEqual({ practiceStarted: true, firstReplyDate: DATE, completion: "firstReply" });
  });
});

describe("the practice request", () => {
  // parity: P26-086
  it('"practiceIsArmedOnlyByOpeningTheSamplePage"', () => {
    const { steps } = setup();
    steps.updateReadiness(ready());
    steps.began("a");
    steps.captured("a", "ctx");
    steps.replied("ctx", "hello", DATE);
    expect([steps.stage, steps.request.kind]).toEqual(["ready", "idle"]);
  });

  // parity: P26-085, P26-086
  it('"onlyTheMatchingRealReplyFinishesPractice", "replyThatBeatsTheTransportAckStaysReceived"', () => {
    const { steps } = practice();
    steps.began("a");
    expect(steps.request.kind).toBe("preparing");
    steps.captured("a", "ctx");
    expect(steps.request.kind).toBe("sending");
    steps.accepted("a");
    expect(steps.request.kind).toBe("waitingForReply");
    steps.replied("someone-else", "unrelated", DATE);
    steps.replied("ctx", "  \n", DATE);
    expect(steps.stage).toBe("practice");
    steps.began("b");
    steps.captured("b", "ctx-b");
    steps.replied("ctx-b", "fast", DATE);
    steps.accepted("b");
    steps.failed("b", { message: "late failure" });
    expect([steps.stage, steps.request.kind, steps.firstReplyText]).toEqual(["reply", "idle", "fast"]);
  });

  // parity: P26-088
  it('"retryForgetsFailedAttemptsSoOnlyTheNewRequestCanFinishPractice", "retryKeepsARequestThatIsStillWaitingForItsReply"', () => {
    const { steps } = practice();
    steps.began("waiting");
    steps.captured("waiting", "ctx-waiting");
    steps.accepted("waiting");
    steps.began("failed");
    steps.captured("failed", "ctx-failed");
    steps.failed("failed", { message: "offline" });
    expect(steps.request).toEqual({ kind: "failed", problem: { message: "offline" } });
    steps.sampleOpened(true);
    expect(steps.request.kind).toBe("waitingForReply");
    steps.replied("ctx-failed", "late", DATE);
    expect(steps.stage).toBe("practice");
    steps.replied("ctx-waiting", "answer", DATE);
    expect(steps.stage).toBe("reply");
  });

  it('"failedRequestStaysRetryableAndRetryFinishesOnTheSameInput"', () => {
    const { steps } = practice();
    steps.began("a");
    steps.captured("a", "ctx");
    steps.failed("a", { message: "offline" });
    steps.began("a");
    expect(steps.request.kind).toBe("preparing");
    steps.captured("a", "ctx");
    steps.replied("ctx", "ok", DATE);
    expect(steps.stage).toBe("reply");
  });
});

describe("after a restart", () => {
  // parity: P26-089
  it('"unfinishedPracticeRestoresAsRetryableAndIgnoresOldReplies"', () => {
    const { steps } = setup({ practiceStarted: true });
    steps.updateReadiness({ model: { kind: "checking" }, permissions: [] });
    steps.updateReadiness(ready());
    expect([steps.stage, steps.request.kind]).toEqual(["practice", "idle"]);
    steps.replied("ctx-before-quit", "old", DATE);
    expect(steps.stage).toBe("practice");
  });

  // parity: P26-091
  it('"firstReplySurvivesRelaunchAndReopensFromTheConversation"', () => {
    const { steps, saved } = setup({ practiceStarted: true, firstReplyDate: DATE });
    steps.updateReadiness(ready());
    expect([steps.stage, steps.firstReplyText]).toEqual(["reply", undefined]);
    steps.restoreReply([{ text: "another", date: DATE + 0.002 }]);
    expect(steps.firstReplyText).toBeUndefined();
    steps.restoreReply([{ text: "three lines", date: DATE + 0.0005 }, { text: "another", date: DATE + 60 }]);
    expect(steps.firstReplyText).toBe("three lines");
    expect(JSON.stringify(saved)).not.toContain("three lines");
  });
});

describe("a user who finished setup", () => {
  // parity: P26-057, P26-058
  it('"finishedUserSeesOnlyWhatIsMissingAndLeavesWhenItIsBack", "legacyUserWithoutAnAccountGetsTheAccountStepAndCanContinueLater"', () => {
    const { steps, disk, saved } = setup({ practiceStarted: false, completion: "skipped" });
    steps.updateReadiness(ready(true, false));
    expect([steps.isPresented, disk.presentations], "a change alone opens nothing").toEqual([false, 0]);
    steps.requestPresentation();
    expect([steps.isPresented, steps.isRepairing, steps.stage, disk.presentations]).toEqual([true, true, "permissions", 1]);
    steps.updateReadiness(ready());
    expect([steps.isPresented, steps.stage]).toEqual([false, "completed"]);

    steps.updateReadiness({ ...ready(), model: { kind: "missing" } });
    steps.requestPresentation();
    expect(steps.stage).toBe("account");
    steps.endRepair();
    expect(steps.isPresented).toBe(false);
    expect(saved).toEqual([]);
  });
});

describe("saving", () => {
  // parity: P26-055
  it('"failedSaveIsReportedWhileSetupKeepsWorking", and writes keep their order', async () => {
    const { steps, disk, saved } = setup();
    steps.updateReadiness(ready());
    disk.fails = true;
    steps.sampleOpened(false);
    expect([steps.stage, steps.saveFailed], "the screen does not wait").toEqual(["practice", false]);
    await written();
    expect([steps.stage, steps.saveFailed]).toEqual(["practice", true]);
    disk.fails = false;
    steps.retrySave();
    steps.finish();
    await written();
    expect(saved).toEqual([{ practiceStarted: true }, { practiceStarted: true, completion: "skipped" }]);
    expect(steps.saveFailed).toBe(false);
  });

  // parity: P26-056
  it('"failedFinalSaveKeepsSetupOpenUntilRetriedOrAcknowledged", "continuingAfterAFailedSaveClosesSetupWithoutReplayingIt"', async () => {
    const { steps, disk, saved } = setup();
    steps.updateReadiness(ready());
    disk.fails = true;
    steps.finish();
    await written();
    expect([steps.isPresented, steps.stage]).toEqual([true, "completed"]);
    steps.acknowledgeSaveFailure();
    expect([steps.isPresented, steps.progress.completion, steps.saveFailed]).toEqual([false, "skipped", true]);
    steps.retrySave();
    await written();
    expect(steps.isPresented, "a write that fails again is told again").toBe(true);
    disk.fails = false;
    steps.retrySave();
    await written();
    expect([steps.isPresented, saved.length]).toEqual([false, 1]);
  });
});
