import { describe, expect, it } from "vitest";
import { digestOf, writtenTransition, writtenVoiceTransition } from "./scenario/canonical";
import { comparable, generatedAnswers, portScenarios, recordsOf, sharedScenarios } from "./scenario/files";
import type { Scenario } from "./scenario/player";
import { playCursor, playInteraction } from "./scenario/player";

function expectRecorded(scenario: Scenario): void {
  const records = recordsOf(scenario);
  for (const [index, { expect: expected, orderedEffects = false }] of scenario.steps.entries()) {
    if (expected) expect(comparable(records[index], orderedEffects), `${scenario.name}, step ${index}`).toEqual(comparable(expected, orderedEffects));
  }
}

const shared = new Map(sharedScenarios().map((scenario) => [`${scenario.name}.${scenario.machine}`, scenario]));
const port = portScenarios();
const answers = generatedAnswers();
const proven = new Set<string>();

function play(scenarios: ReadonlyMap<string, Scenario>, name: string): void {
  const scenario = scenarios.get(name);
  if (!scenario) throw new Error(`no scenario ${name}`);
  proven.add(name);
  expectRecorded(scenario);
}

/** Replays scenarios of the shared first slice. */
function slice(what: string, ...names: string[]): void {
  it.each(names)(`${what}: %s`, (name) => play(shared, name));
}

/** Replays scenarios recorded from the Swift reducer tests, `-2` and so on included. */
function proves(what: string, suite: "Reducer" | "StateMachine" | "Cursor", ...tests: string[]): void {
  const file = suite === "Cursor" ? "PickyVoiceInteractionMachineTests.cursor" : `PickyInteraction${suite}Tests.interaction`;
  const names = tests.flatMap((test) => [...port.keys()].filter((name) => name.replace(/-\d+$/, "") === `${file}/${test}`));
  if (names.length < tests.length) throw new Error(`a scenario of "${what}" is missing`);
  it.each(names)(`${what}: %s`, (name) => play(port, name));
}

describe("a push-to-talk turn", () => {
  // parity: P14-037, P14-041, P14-047
  slice("a press starts listening, stops speech, and drops what waited", "01-press.interaction", "01-press.cursor", "08-press-while-speaking.interaction", "08-press-while-speaking.cursor");

  // parity: P14-038, P14-039, P14-049, P14-050
  slice("words lead to a capture and a request", "02-release.interaction", "02-release.cursor", "03-final-transcript.interaction", "03-final-transcript.cursor");

  // parity: P14-043, P14-044, P14-067
  slice(
    "replies are spoken in order and stay for at least 0.35 s",
    ...["04-reply-arrives", "05-second-reply-queues", "06-speech-ends-before-minimum-display", "07-minimum-display-timer-fires"].flatMap((name) => [`${name}.interaction`, `${name}.cursor`]),
  );

  // parity: P14-040
  proves("a hidden prompt stays hidden", "Cursor", "hiddenPromptPolicySurvivesLateFinalTranscriptForSameInput", "loadingStartedCanKeepTranscriptWhileHidingPromptBubble");

  // parity: P14-045
  proves("speech cut off from outside ends only speech", "Cursor", "speechInterruptedStopsActiveSpeechAndClearsQueue", "speechInterruptedWithoutSpeechIDClearsWhateverIsSpeaking", "speechInterruptedDuringLoadingIsIgnored");

  // parity: P14-046
  proves("a stop aborts the main agent and the target", "Cursor", "abortFromStandardLoadingCancelsMainAndTargetPickleThenReturnsIdle");

  // parity: P14-048
  proves("a press leaves the mascot with device control", "Reducer", "pressingToTalkDuringADeviceControlRunLeavesTheMascotWhereItIs");

  // parity: P14-049
  proves(
    "an older press that fails does not end the newer one",
    "StateMachine",
    "supersededTranscriptFailureRetiresOnlyOlderPendingInput",
    "supersededVoiceStartFailureDoesNotIdleNewerInput",
    "speakingPreemptedByTranscriptFailedEmitsStopSpeechAndIdles",
  );
});

describe("who asked", () => {
  // parity: P14-051
  proves("Quick Input takes over from the reply", "StateMachine", "speakingPreemptedByQuickInputTextSubmittedEmitsStopSpeechAndShowsWaiting", "speakingPreemptedByTextContextCapturedEmitsStopSpeech");
  // parity: P14-051
  proves("a new input drops the old reply's queue", "Reducer", "pendingSpeechQueueClearsWhenNewUserInputStarts", "textContextCapturedRecordsOwnershipBeforeSubmitEffect");

  // parity: P14-052
  proves("text from the conversation does not wait at the cursor", "StateMachine", "speakingNotPreemptedByPlainTextSubmittedThatLeavesOutputUnchanged");

  // parity: P14-053
  proves(
    "a failed text ends its wait and any speech",
    "StateMachine",
    "speakingPreemptedByQuickInputTextSubmissionFailedEmitsStopSpeechAndIdles",
    "speakingPreemptedByPlainTextSubmissionFailedAlsoEmitsStopSpeechAndIdles",
    "nonSpeakingPlainTextSubmissionFailedDoesNotForceOutputToIdle",
    "voiceReplyThenQuickInputPreemptionThenSubmissionFailureEndsAtIdleWithoutSpeakingOverlay",
  );

  // parity: P14-054
  proves("text to an armed Pickle ends the reply without a wait", "Reducer", "pickleInputSubmissionInterruptsSpokenReplyAndDropsQueuedSentences");

  // parity: P14-055
  proves(
    "a CLI request waits its turn",
    "Reducer",
    "externalContextCapturedRegistersCliOwnerAndEntersWaitingForAgent",
    "cliCursorOwnerMarksWaitingForCursorResponseProjection",
    "externalContextCapturedWhileVoiceListeningPreservesVoicePhase",
    "externalContextCapturedWhileVoiceFinalizingPreservesVoicePhase",
    "externalContextCapturedWhileVoiceSubmittingPreservesVoicePhase",
    "externalContextCapturedWhileSpeakingDoesNotPreemptInFlightTTS",
    "cliQuickReplyArrivingDuringSpeakingIsQueuedBehindCurrentTTS",
    "cliQuickReplyDuringActiveVoiceInputFallsBackToSilentTextReply",
    "cliOwnershipIsPreservedAcrossVoiceTurnSoLaterQuickReplyStillRoutesAsCli",
    "externalContextCapturedClearsQueuedRepliesOnlyWhenIdle",
  );

  // parity: P14-057
  proves(
    "a session that ends without a reply releases only its own wait",
    "Reducer",
    "sessionTerminatedDropsWaitingForAgentForCliSubmission",
    "sessionTerminatedDropsWaitingForAgentForQuickInputSubmission",
    "sessionTerminatedIgnoresUnknownSession",
    "sessionTerminatedClearsExternalAcceptedRequestWithoutInputID",
    "sessionTerminatedIsIdempotent",
    "sessionTerminatedAfterQuickReplyDoesNotRevertReply",
    "sessionTerminatedOnlyClearsWaitingForMatchingSession",
    "sessionTerminatedClearsPendingInputStateForAbortedSession",
  );

  // parity: P14-058
  proves("a new conversation ends the old turn for good", "Reducer", "mainSessionResetStopsSpeechAndTombstonesVisualTurn");

  // parity: P14-059, P14-106
  proves("cursor requests are answered at the cursor, typed ones are not", "Reducer", "quickReplyMainStillSpeaksOnQuickInputOwnership", "guideFollowUpReplyIsSpokenWhileAnUnownedTypedReplyIsNot", "completingAGuideStepWithdrawsTheStepsReplyAtOnce");

  // parity: P14-056, P14-060
  proves("finished work is announced, but not what the phone asked for", "Reducer", "notifyPickleCompletionQuickReplySpeaksEvenWhenSystemOriginated", "taskResultRequestedFromThePhoneStaysOffTheMac");

  // parity: P14-061
  proves("finished work stays quiet while the user speaks", "StateMachine", "speakingPreemptedByPickleCompletionDuringVoiceInputEmitsStopSpeechAndShowsSuppressedReply", "minDisplayTimerOnSuppressedReplyTransitionsToIdle");
});

describe("the reply", () => {
  // parity: P14-062, P14-063
  proves("grows sentence by sentence, and the final text is not read again", "Reducer", "streamedSentencesKeepTheRepliesBreaksSoTheFinalReplyChangesNothing", "narrationChunksQueueInOrderAndFinalReplyDoesNotRepeatThem");

  // parity: P14-064
  proves(
    "waits behind the reply being read, then shows whole",
    "Reducer",
    "taskResultWaitsForTheWholeReplyBeingSpokenWithFinalReplySpeech",
    "queuedReplyTakesOverTheBubbleWithItsFinalTextNotOnlyTheNarratedSentences",
    "streamedReplyAnotherReplyCutIntoComesBackWholeWhenItResumes",
    "streamedReplyThatFinishedWhileAnotherReplySpokeComesBackWhole",
    "replyOfAnotherRequestClearsThePreviousRequestsVisualNarration",
  );

  // parity: P14-065
  proves("is not cut off by a silent reply to another request", "Reducer", "silentReplyToAnotherRequestLeavesTheAnswerBeingHeardPlaying");
  // parity: P14-065
  proves("is not cut off by a silent reply, seen from the speaking phase", "StateMachine", "speakingKeepsPlayingWhenSilentReplyForAnotherRequestArrives", "speechFinishedAfterSilentReplyForAnotherRequestEndsTheSpeech");

  // parity: P14-066
  proves("progresses without a voice", "Reducer", "ttsDisabledNarrationKeepsSentenceStreamWithoutCreatingFinalSpeech", "ordinaryNarrationProjectsCompletedSentencesWithoutIncrementalTTS");

  // parity: P14-067
  proves("holds for 0.35 s even if its voice fails", "Reducer", "quickReplyImmediateSpeechFailureKeepsDisplayUntilMatchingTimerFires", "staleMinimumDisplayTimerIsIgnoredWhenNewReplyIsVisible");
  // parity: P14-067
  proves("holds until its own timer", "StateMachine", "speechFailedBeforeMinimumDisplaySetsFinishPendingTrue", "speechFailedAfterMinimumDisplayTransitionsSpeakingToIdle", "minDisplayTimerOnShowingTextReplyTransitionsToIdle");

  // parity: P14-068, P13-105
  proves("says which sentence is read and which follow", "Reducer", "readingPositionFollowsTheSentenceBeingSpoken");

  // parity: P14-070
  proves("closes without stopping the work", "Reducer", "dismissedReplyStaysSilentForTheRestOfItsTurnWhileTheNextTurnSpeaks", "replyDismissedWhileWaitingIsReleasedByItsSilentReply");

  // parity: P14-071
  proves("may be only drawings, which ends the wait too", "Reducer", "mainTurnSettledReleasesMatchingWaitingOutput");
});

describe("drawings", () => {
  // parity: P14-076, P14-078
  proves("appear at their place in the narration, in order", "Reducer", "annotationRequestsKeepDistinctNarrationOffsets", "outOfOrderAnnotationTimersRevealAndQueuePointersInArrivalOrder");

  // parity: P14-081
  proves("show with their own sentence and never early", "Reducer", "incrementalVisualNarrationWaitsForMatchingSpeechStartAndDoesNotRevealFutureSegmentEarly", "finalReplyArrivingDuringVisualNarrationShowsOnlyAfterTheNarrationEnds", "visualNarrationFinalReplyModeActivatesAndAccumulatesBySentence");

  // parity: P14-082
  proves("may arrive in any order", "Reducer", "visualNarrationJoinsSentenceBeforePrepareAndIgnoresDuplicateOrMismatchedIdentity", "incrementalSentenceThatStartedSpeakingBeforePrepareActivatesOnPrepare");

  // parity: P14-083
  proves("without words wait for the sentence before them", "Reducer", "emptyAnnotationSegmentsRevealInSourceOrderNotAllAtFirstCompletion", "emptyCommittedVisualRevealsWithoutBorrowingBubbleText");

  // parity: P14-084
  proves("of an interrupted turn stay away", "Reducer", "invalidatedVisualTurnRejectsFreshSegmentIDsAfterUserInput");

  // parity: P14-085
  proves("lose their caption when plain text is read", "Reducer", "ordinaryNarrationAfterVisualBarrierClearsVisualAtMatchingSpeechStart");

  // parity: P14-087
  proves(
    "are visited one after the other",
    "Reducer",
    "annotationPointerParksAcrossStreamGapThenHopsToNextShape",
    "annotationPointerReturnsOnlyWhenQuickReplyEndsParkedTurn",
    "annotationPointerReturnsOnlyWhenMainTurnSettledEndsParkedTurn",
    "annotationBuddyReturnsOnlyAfterSpeechDrainsWhenSettledMidSpeech",
    "turnEndKeepsShapesButDropsQueuedAnnotationVisitsAndReturnsToCursor",
    "turnEndWithoutActiveAnnotationPointerDoesNotRequestFlyBack",
  );

  // parity: P14-088
  proves("go when the user starts something new", "Reducer", "newTextInputClearsParkedAnnotationsAndRequestsFlyBack");

  // parity: P14-089
  proves("wait for a point the agent asked for", "Reducer", "standalonePointerCompletionStartsAQueuedAnnotationPointer", "sceneSuspensionDoesNotClearAnUnrelatedStandalonePointer");

  // parity: P14-090
  proves(
    "do not move the mascot while Picky operates an app",
    "Reducer",
    "anAgentPointerRequestDoesNotTakeTheMascotFromADeviceControlRun",
    "aNarratedPointDoesNotTakeTheMascotFromADeviceControlRunEither",
    "annotationsStayDrawnWhileDeviceControlHoldsTheMascotButTheMascotDoesNotVisitThem",
    "aDeviceControlTargetReplacesWhateverAgentPointerIsShownAndHopsBetweenTargets",
    "releasingTheDeviceControlPointerGivesTheMascotBackToAgentPointing",
    "theMascotWaitingBetweenRunsGivesWayToAnAgentPointerAndTheNextRunTakesItBack",
  );

  // parity: P14-094
  proves("hide while another screen is up, and the voice goes on", "Reducer", "sceneSuspensionKeepsActiveSpeechRunning", "sceneSuspensionImmediatelyCancelsAnActiveAnnotationPointer", "suspendedVisualAnnotationKeepsItsProgressiveBubbleWhileHidingGeometry");

  // parity: P14-091, P14-095
  proves("leave for good at the first change after the narration", "Reducer", "sceneMismatchAfterNarrationClearsImmediatelyWithoutRestore", "finalSpeechDrainWhileSuspendedClearsImmediately");
});

describe("every recorded scenario", () => {
  it("is replayed, also those no behavior above names", () => {
    for (const scenarios of [shared, port]) for (const name of scenarios.keys()) if (!proven.has(name)) play(scenarios, name);
    expect(proven.size).toBe(shared.size + port.size);
  });

  it("leaves the same whole state as in Swift", () => {
    const digests = Object.fromEntries([...port].map(([name, scenario]) => [name, digestOf(scenario.machine === "cursor" ? playCursor(scenario).map(writtenVoiceTransition) : playInteraction(scenario).map(writtenTransition))]));
    expect(digests).toEqual(answers.tests);
  });
});
