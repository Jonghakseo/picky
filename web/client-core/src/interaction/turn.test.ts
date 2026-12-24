/**
 * The composed turn against what the Swift tests of `CompanionManager` assert. Unlike the machines, this wiring was not run in Swift:
 * each scenario was read from the test it names, and holds only what that test checks.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Random } from "./scenario/random";
import type { TurnScenario } from "./scenario/turn-player";
import { playTurn } from "./scenario/turn-player";
import { composeTurn, viewTurn } from "./turn-composition";
import type { TurnContext, TurnEffect, TurnInput, TurnTimer } from "./turn-state";
import { initialTurnState } from "./turn-state";

const FILE = new URL("../../../../contracts/voice/turn/companion-manager-tests.turn.json", import.meta.url);
const recorded = JSON.parse(readFileSync(FILE, "utf8")) as { readonly scenarios: readonly TurnScenario[] };
const scenarios = new Map(recorded.scenarios.map((scenario) => [scenario.name, scenario]));
const proven = new Set<string>();

function replay(scenario: TurnScenario): void {
  const records = playTurn(scenario);
  for (const [index, { at, expect: expected }] of scenario.steps.entries()) if (expected) expect(records[index], `${scenario.name}, step ${index} at ${at} s`).toMatchObject(expected);
}

function proves(what: string, ...names: string[]): void {
  it.each(names)(`${what}: %s`, (name) => {
    const scenario = scenarios.get(name);
    if (!scenario) throw new Error(`no scenario ${name}`);
    proven.add(name);
    replay(scenario);
  });
}

describe("a voice request", () => {
  // parity: P13-046
  proves("goes to the main agent without an armed Pickle", "pttWithoutArmedTargetSubmitsToMainAgent");

  // parity: P13-047, P13-057
  proves(
    "goes to the Pickle armed at the press, which is then disarmed at that revision only",
    "productionPTTWithScreenContextTargetSendsFollowUpWhenConfigured",
    "idleVoicePresentationDoesNotClearPressedHoverIDBeforeSubmit",
    "rearmingSamePickleDuringVoiceTurnPreservesNewerTargetRevision",
  );

  // parity: P13-053, P13-054, P13-055
  proves(
    "thinks for at least a second before its receipt shows",
    "emptyNewVoiceTaskReceiptKeepsWaitingForAgentEvents",
    "emptyVoiceFollowUpReceiptClearsProcessingState",
    "recognizedVoiceFollowUpReceiptKeepsPromptVisibleUntilMinimumDisplayDuration",
    "recognizedVoiceSteerReceiptKeepsPromptVisibleUntilMinimumDisplayDuration",
    "quickReplyDoesNotEndVoiceProcessingBeforeMinimumDisplayDuration",
  );

  // parity: P13-056
  proves("drops a receipt that waits when its Pickle ends", "terminalUpdateCancelsDeferredVoiceFollowUpReceiptAfterTargetWasCleared");

  // parity: P13-058
  proves("that heard nothing keeps the Pickle armed", "voiceInputFailingBeforeTranscriptKeepsArmedTarget", "discardedVoiceInputRetiresCurrentSnapshotWithoutClearingArmedTarget");

  // parity: P13-059
  proves("is not touched by an older one", "staleDictationErrorOnlyRetiresItsOwnSnapshot", "newerPTTPressKeepsOlderSnapshotUntilItsEffectSettles");

  // parity: P13-060
  proves(
    "for a deleted Pickle goes nowhere",
    "projectionBootstrapEventInvalidatesCapturedPTTTargetWithoutRoutingTranscriptToMain",
    "projectionRemovalClearsTombstoneAfterLateContextCaptureSettles",
    "unrelatedAndDuplicateProjectionRemovalPreserveCapturedPTTTarget",
  );

  // parity: P13-062
  proves("whose capture failed says so", "voiceInputWithUnrecognizedCaptureErrorUsesLocalizedContextFailure");
});

describe("interrupting and stopping", () => {
  // parity: P13-065
  proves(
    "a press ends the old turn at once",
    "voiceInputInterruptsSpokenResponseImmediately",
    "pttPressDuringSpokenResponseKeepsListeningThroughAsyncCleanup",
    "voiceInputAbortPrecedesNewTaskSubmission",
    "projectionSnapshotToCancelledAfterPTTInterruptIsIdempotent",
  );

  // parity: P13-066
  proves("a press aborts a Pickle only while its answer is due", "voiceInputAbortAlsoAbortsInFlightPickleFollowUpTarget", "voiceInputAbortDoesNotTouchPickleWhenNoResponseIsInFlight");

  // parity: P13-067
  proves(
    "a late answer to a stop leaves the newer turn alone",
    "staleBargeInCancellationDoesNotResetHeldVoiceMachineInput",
    "lateMainTurnCancellationDoesNotSettleANewerSubmission",
    "noScreenshotArmedSubmissionPreventsLateCancellationFromSettlingTheNextArmedTurn",
  );

  // parity: P13-068
  proves("a stop shows when the daemon accepted it", "successfulMainTurnCancelSettlesWaitingCursorProjection", "mainTurnCancelDispatchesPickleAbortBeforeMainAbortCompletes");

  // parity: P13-069
  proves("a refused stop can be tried again", "rejectedMainTurnCancelKeepsWaitingProjectionForRetry", "disconnectDuringCancellationKeepsTheTurnRetryableUntilTheAttemptResolves");

  // parity: P13-070, P13-091
  proves("a message a Pickle has taken is not stopped", "deliveredQuickInputSurvivesMainTurnCancellation", "latePickleDeliveryDoesNotReleaseNewerPendingDispatch");

  // parity: P13-071
  proves("a message still being captured is not sent after a stop", "cancelDuringArmedPickleCapturePreventsLateFollowUpDispatch", "unrelatedMainTurnSettledPreservesArmedPickleAbortTarget");

  // parity: P13-075
  proves("a closed reply still ends the wait", "dismissedQuickInputReplyStillEndsTheWaitWithoutShowingIt");
});

describe("typed requests", () => {
  // parity: P13-084
  proves("from Quick Input wait and are answered at the cursor", "quickInputMessageShowsCursorLoadingAndSpeaksQuickReply", "voiceReplyPreemptedByQuickInputSubmissionClearsVoiceStateViaSafetyNet");
  // parity: P13-085
  proves("from the conversation are not spoken", "directMessageRoutesTypedContextAndDoesNotSpeakQuickReply");
  proves("that fail show why", "textRequestWithUnrecognizedCaptureErrorKeepsDeliveryFailureMessage");
  // parity: P13-094
  proves("of an old conversation do not write into the new one", "resetSummaryIsNotReplacedByAReplyThatWasAlreadyOnItsWay");
  // parity: P13-096
  proves("from the CLI wait at the cursor", "externalSubmitMainFlipsCursorIntoWaitingForAgent");
});

describe("replies", () => {
  // parity: P13-102
  proves("are read sentence by sentence under a growing bubble", "incrementalNarrationQueuesSentencesAndDoesNotRepeatFinalReply", "incrementalNarrationKeepsCumulativeBubbleWhenNextSentenceHasSameLineCount");
  // parity: P13-103
  proves("are read whole by a voice that cannot stream", "unsupportedIncrementalProviderFallsBackToFinalQuickReply", "nonIncrementalVisualNarrationShowsSentencesProgressivelyAndSpeaksFinalReplyOnce");
  // parity: P13-104
  proves("each bring their own bubble", "secondCompletionReplyForTheSameSessionShrinksTheBubbleToItsOwnText");
  // parity: P13-106
  proves("replace the recognized words", "recognizedVoicePromptStaysVisibleUntilSpokenResponseStarts");
  // parity: P13-107
  proves("of finished work wait for the one being read", "taskResultArrivingMidSpeechPlaysAfterTheAnswerAndThenTakesOverTheBubble", "silentReplyDuringPickleCompletionSpeechLetsItFinishThenReturnsToIdle");
  // parity: P13-109
  proves("may stay out: the wait of that turn ends", "mainTurnSettledClearsOnlyMatchingWaitingTurnAndIsIdempotent");
  // parity: P13-184
  proves("draw with their sentences", "incrementalVisualNarrationKeepsFutureSegmentBufferedUntilItsSpeechStarts", "incrementalPickleVisualNarrationSpeaksAndRevealsItsAnnotationTogether", "unsupportedIncrementalProviderKeepsAnnotationOffsetsForFinalReplyTTS");
});

describe("the voice that reads", () => {
  // parity: P13-116
  proves("waits for the microphone to close", "voiceQuickReplyDuringFinalizingDefersSpeechUntilSuppressionClears");
  // parity: P13-117
  proves("skips a sentence with nothing to say", "incrementalNarrationSkipsStandaloneParentheticalURLChunk");
  // parity: P13-119
  proves("is given up by the watchdog", "interactionSpeechWatchdogClearsRespondingWhenProviderNeverFinishes");
  // parity: P13-120
  proves("may refuse to start", "interactionSpeechStartFailureClearsRespondingState");
  // parity: P13-121
  proves("stops when its settings change", "voiceSettingsChangeSettlesInterruptedReplyBeforeLaterProjection");
  // parity: P13-126
  proves("yields to a virtual meeting without ending the turn", "aVirtualMeetingThatStartsStopsTheMainPickysSpokenReply");
});

it("replays every scenario, also those no behavior above names", () => {
  for (const [name, scenario] of scenarios) if (!proven.has(name)) replay(scenario);
  expect(scenarios.size).toBeGreaterThan(0);
});

// Rules of the Swift source that no Swift test pins down as a scenario.
describe("limits read from the Swift source", () => {
  const press: TurnInput = { type: "voicePressed", inputID: "a" };
  const spoken: TurnInput = { type: "transcriptRecognized", text: "부탁" };

  // parity: P13-048
  it("takes a blank target for none", () => {
    const target = { sessionID: "  ", isSticky: false, revision: 1, mode: "steer" } as const;
    const records = playTurn({ name: "", swiftTest: "", steps: [{ at: 0, input: { ...press, target } }, { at: 1, input: { type: "voiceReleased" } }, { at: 2, input: spoken }] });
    expect(records.at(-1)).toMatchObject({ sent: ["abort main", "main: 부탁"] });
  });

  // parity: P13-051
  it("hides the recognized words after three seconds, though the agent still works", () => {
    const steps = [{ at: 0, input: press }, { at: 1, input: { type: "voiceReleased" } }, { at: 2, input: spoken }, { at: 4.9, input: { type: "wait" } }, { at: 5, input: { type: "wait" } }] as const;
    const [, , , before, after] = playTurn({ name: "", swiftTest: "", steps });
    expect([before, after]).toMatchObject([{ prompt: "부탁", cursor: "processing" }, { prompt: null, cursor: "processing" }]);
  });

  // parity: P13-063
  it("says that a request could not be delivered", () => {
    const failed: TurnInput = { type: "voiceDeliveryFailed", inputID: "a", message: "refused" };
    const steps = [{ at: 0, input: press }, { at: 1, input: { type: "voiceReleased" } }, { at: 2, input: spoken }, { at: 3, input: failed }] as const;
    expect(playTurn({ name: "", swiftTest: "", world: { holdsDelivery: true }, steps }).at(-1)).toMatchObject({ bubble: "[voiceNotDelivered]", spoken: ["[voiceNotDelivered]"], input: null });
  });

  // parity: P13-064
  it("drops the capture of a request the user has spoken over", () => {
    const captured: TurnInput = { type: "voiceContextCaptured", inputID: "a", context: { id: "late", hasScreenshots: true } };
    const steps = [{ at: 0, input: press }, { at: 1, input: { type: "voiceReleased" } }, { at: 2, input: spoken }, { at: 3, input: { ...press, inputID: "b" } }, { at: 4, input: captured }] as const;
    expect(playTurn({ name: "", swiftTest: "", world: { holdsCapture: true }, steps }).at(-1)).toMatchObject({ sent: ["abort main", "abort main"], input: "b", inputs: ["b"], cursor: "listening" });
  });

  // parity: P13-108
  it("does not say a reply again that arrives twice within a second", () => {
    const again: TurnInput = { type: "quickReply", contextID: "c", text: "완료", originSource: "system", replyKind: "pickleCompletion" };
    const steps = [{ at: 0, input: again }, { at: 0.9, input: again }, { at: 1, input: { type: "voiceEnds" } }, { at: 3, input: again }] as const;
    const records = playTurn({ name: "", swiftTest: "", steps });
    expect(records.map(({ spoken: said }) => said)).toEqual([["완료"], ["완료"], ["완료"], ["완료", "완료"]]);
  });

  it("never shows a single sentence of a streamed reply, not even before its voice has started", () => {
    let ids = 0;
    const env = { now: 0, makeID: () => `id-${(ids += 1)}`, notice: (notice: string) => notice };
    const chunk = (text: string): TurnInput => ({ type: "narrationChunk", contextID: "c", text, originSource: "voice", leadingBreak: "space" });
    let state = initialTurnState({ isEnabled: true, isIncremental: true, isSystemVoice: false });
    for (const input of [chunk("하나."), chunk("둘.")]) ({ state } = composeTurn(state, input, env));
    const { state: next, effects } = composeTurn(state, { type: "speechEnded", speechID: state.activeSpeech?.id ?? "", didFinish: true }, { ...env, now: 2 });
    expect(effects).toContainEqual(expect.objectContaining({ type: "speak", text: "둘." }));
    expect(viewTurn(next).bubble.text).toBe("하나. 둘.");
  });

  // parity: P13-116
  it("gives a reply's speech up when the microphone stays open for two seconds, and keeps its text", () => {
    const steps = [
      { at: 0, input: { type: "dictationChanged", phase: "finalizing", isComposerListening: false } },
      { at: 0, input: { type: "quickReply", contextID: "c", text: "답", originSource: "voice", replyKind: "main" } },
      { at: 1.9, input: { type: "wait" } },
      { at: 2.2, input: { type: "wait" } },
      { at: 3, input: { type: "dictationChanged", phase: "idle", isComposerListening: false } },
    ] as const;
    const records = playTurn({ name: "", swiftTest: "", steps });
    expect(records[2]).toMatchObject({ cursor: "responding" });
    expect(records.at(-1)).toMatchObject({ cursor: "idle", spoken: [], bubble: "답" });
  });

  // parity: P13-181
  it("draws only for the newest context and capture", () => {
    const drawings = (contextID: string, generation: number | undefined, id: string): TurnInput => ({
      type: "overlayRequested", contextID, generation,
      event: { type: "agentAnnotationsRequested", mode: "append", annotations: [{ id, shape: "step", displayFrame: { x: 0, y: 0, width: 1, height: 1 }, spotlight: false, visualStyle: { palette: "actionBlue", keyline: "light" } }] },
    });
    const submitted: TurnInput = { type: "externalSubmitted", inputID: "a", text: "x", context: { id: "new", hasScreenshots: true }, from: "cli" };
    const inputs = [submitted, drawings("old", 5, "other context"), drawings("new", 2, "taken"), drawings("new", 1, "older capture"), drawings("new", undefined, "unnumbered"), { type: "mainTurnSettled", contextID: "new" }] as const;
    expect(playTurn({ name: "", swiftTest: "", steps: inputs.map((input, at) => ({ at, input })) }).at(-1)).toMatchObject({ drawings: ["taken"] });
  });
});

describe("any order of events", () => {
  const CONTEXT: TurnContext = { id: "context", hasScreenshots: true };

  /** One input that is possible at any moment, late answers to old inputs, stops and utterances included. */
  function anyInput(random: Random, timers: readonly TurnTimer[], effects: readonly TurnEffect[]): TurnInput {
    const inputID = random.pick(["a", "b", "c"]);
    const contextID = random.pick(["context", "other"]);
    const [speech] = effects.filter((effect) => effect.type === "speak").slice(-1 - random.below(2));
    const stop = effects.filter((effect) => effect.type === "abortTurn").at(-1);
    const reply = { contextID, text: random.pick(["답변입니다.", "(괄호)", "다음 문장."]), originSource: random.pick(["voice", "text", undefined] as const), replyKind: random.pick(["main", "pickleCompletion"] as const) };
    const inputs: (TurnInput | undefined)[] = [
      { type: "transcriptRecognized", text: random.pick(["부탁", ""]) },
      { type: "voiceContextCaptured", inputID, context: CONTEXT },
      { type: "voiceContextFailed", inputID, message: "x" },
      { type: "voiceDelivered", inputID, contextID, sessionID: "s", message: random.pick(["", "네"]) },
      { type: "voiceDeliveryFailed", inputID, message: "x" },
      { type: "voiceInputFailed", inputID, message: random.pick([undefined, "x"]) },
      { type: "quickReply", ...reply, didStreamNarration: random.chance(0.5) },
      { type: "narrationChunk", ...reply, leadingBreak: "space" },
      { type: "externalSubmitted", inputID: "e", text: "x", context: CONTEXT, from: "cli" },
      { type: "mainTurnSettled", contextID },
      { type: "sessionEnded", sessionID: "s" },
      { type: "sessionsRemoved", sessionIDs: ["pickle"] },
      { type: "disconnected" },
      { type: "stopRequested" },
      { type: "replyDismissed" },
      speech && { type: "speechStarted", speechID: speech.speechID },
      speech && { type: "speechEnded", speechID: speech.speechID, didFinish: random.chance(0.8) },
      stop && { type: "stopAnswered", token: stop.token, isAccepted: random.chance(0.8) },
      timers.length > 0 ? { type: "timerFired", timer: random.pick(timers) } : undefined,
    ];
    return random.pick(inputs.filter((input) => input !== undefined));
  }

  // parity: P13-064, P13-115
  it("cannot take the cursor or the loudspeaker from a user who holds the key", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = new Random(seed);
      let state = initialTurnState({ isEnabled: true, isIncremental: random.chance(0.5), isSystemVoice: false });
      let now = 0;
      let ids = 0;
      const timers: TurnTimer[] = [];
      const effects: TurnEffect[] = [];
      const apply = (input: TurnInput): readonly TurnEffect[] => {
        const transition = composeTurn(state, input, { now, makeID: () => `id-${(ids += 1)}`, notice: (notice) => notice });
        ({ state } = transition);
        effects.push(...transition.effects);
        for (const effect of transition.effects) if (effect.type === "startTimer") timers.push(effect.timer);
        return transition.effects;
      };
      const target = { sessionID: "pickle", isSticky: false, revision: 1, mode: "steer" } as const;
      for (const inputID of ["a", "b", "c"]) {
        apply({ type: "voicePressed", inputID, target: random.pick([undefined, target]) });
        for (let step = 0; step < 12; step += 1) {
          now += random.pick([0, 0.1, 0.4, 3]);
          const caused = apply(anyInput(random, timers, effects));
          expect(viewTurn(state).cursor, `seed ${seed}`).toBe("listening");
          expect(caused.filter(({ type }) => type === "speak"), `seed ${seed}`).toEqual([]);
        }
        apply({ type: "voiceReleased" });
        for (let step = 0; step < 12; step += 1) {
          now += random.pick([0, 0.1, 0.4, 3]);
          apply(anyInput(random, timers, effects));
        }
      }
    }
  });
});
