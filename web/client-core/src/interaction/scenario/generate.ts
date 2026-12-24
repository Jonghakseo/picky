/**
 * Random but meaningful event sequences for both implementations. Ids come from small pools, so events meet, repeat and arrive late;
 * most steps answer what the machine just did (end this speech, fire that timer), the rest are anything at any time.
 */
import type { InteractionState } from "../interaction-state";
import { pointerTargetOf } from "../interaction-state";
import { InteractionPlayer } from "./player";
import type { Scenario, ScenarioStep } from "./player";
import { Random } from "./random";

type Encoded = Record<string, unknown>;

const TEXTS = ["첫 문장입니다.", " Second one. ", "**굵은** 글 `code` 3개.", "경로는 ~/Library/x 이고 (괄호) 끝.", "| a | b |", "", "   ", "漢字とかな!", "[link](https://a.io/b) now", "Done"];
const SESSIONS = ["session-1", "session-2"];
const DISPLAY = [[0, 0], [1440, 900]];
const ORIGINS = ["voice", "text", "voiceFollowUp", "textFollowUp", "system", "cli", "unknown"];
const KINDS = ["main", "main", "main", "pickleCompletion", "taskCompletion", "error"];
const REASONS = ["cursorPreferenceEnabled", "activeVoiceInput", "waitingForVoiceResponse", "speakingResponse", "activePointerAnimation", "activeAgentAnnotations", "activeInkCapture"];

function id(kind: number, index: number): string {
  return `${kind}0000000-0000-0000-0000-${String(index).padStart(12, "0")}`;
}

class Events {
  constructor(private readonly random: Random) {}

  input = (): string => id(0, 1 + this.random.below(4));
  speech = (): string => id(2, 1 + this.random.below(8));
  private readonly session = (): string => this.random.pick(SESSIONS);
  private readonly text = (): string => this.random.pick(TEXTS);
  private readonly contextID = (): string => `ctx-${1 + this.random.below(4)}`;

  private context(): Encoded {
    return { id: this.contextID(), source: "voice", capturedAt: "2027-01-15T08:00:02Z", transcript: "x", cwd: "/tmp" };
  }

  private reply(): Encoded {
    const { random } = this;
    return {
      contextID: this.contextID(),
      text: this.text(),
      originSource: random.maybe(0.8, () => random.pick(ORIGINS)),
      replyKind: random.maybe(0.8, () => random.pick(KINDS)),
      sessionID: random.maybe(0.4, this.session),
    };
  }

  private point(): [number, number] {
    return [this.random.below(1500) - 20, this.random.below(1000) / 2];
  }

  private rect(): [number, number][] {
    return [this.point(), [this.random.below(300), this.random.below(200) + 0.5]];
  }

  private annotation(): Encoded {
    const { random } = this;
    const shape = random.pick(["rect", "rect", "line", "path", "target", "hover", "step"]);
    const hasGeometry = random.chance(0.9);
    const commands = [
      { move: { _0: this.point() } },
      { line: { _0: this.point() } },
      { cubic: { to: this.point(), control1: this.point(), control2: this.point() } },
      ...random.times(random.below(3), () => (random.chance(0.3) ? { move: { _0: this.point() } } : { line: { _0: this.point() } })),
    ];
    return {
      id: `shape-${random.below(6)}`,
      shape,
      displayFrame: DISPLAY,
      rect: hasGeometry && shape !== "line" && shape !== "path" ? this.rect() : undefined,
      point: hasGeometry && shape === "line" ? this.point() : undefined,
      endPoint: shape === "line" ? this.point() : undefined,
      pathCommands: shape === "path" ? commands.slice(random.below(2)) : undefined,
      spotlight: random.chance(0.4),
      label: random.maybe(0.5, this.text),
      replaceAppearance: random.maybe(0.1, () => ({ pending: {} })),
    };
  }

  pointer(): Encoded {
    const { random } = this;
    return {
      id: `pointer-${random.below(3)}`,
      source: random.pick(["agent", "agent", "system", "deviceControl", "deviceControlWaiting"]),
      screenLocation: this.point(),
      displayFrame: DISPLAY,
      bubbleText: random.maybe(0.5, this.text),
      duration: 1,
      returnsToCursor: true,
      parksAtTarget: false,
    };
  }

  private segment(): Encoded {
    const ordinal = this.random.below(5);
    const turn = this.random.chance(0.85) ? 0 : this.random.below(3);
    const isOdd = this.random.chance(0.04);
    return { contextId: `ctx-${1 + turn}`, contextGeneration: 1, turnToken: this.random.chance(0.95) ? "turn" : "other", segmentId: `segment-${isOdd ? 0 : ordinal}`, ordinal };
  }

  private scene(): Encoded {
    return { contextID: "ctx-1", generation: 1, token: id(5, this.random.chance(0.85) ? 1 : 2) };
  }

  /** Any event, by name. */
  private readonly makers: Readonly<Record<string, () => Encoded>> = {
    voicePressed: () => ({ targetSessionID: this.random.maybe(0.3, this.session) }),
    voiceStartFailed: () => ({ message: "no microphone", inputID: this.input() }),
    voiceReleased: () => ({ inputID: this.input() }),
    transcriptFinal: () => ({ text: this.text(), inputID: this.input() }),
    transcriptFailed: () => ({ message: "no speech", inputID: this.input() }),
    textSubmitted: () => ({ text: this.text(), inputID: this.input() }),
    textContextCaptured: () => ({ inputID: this.input(), context: this.context() }),
    textSubmissionAccepted: () => ({ contextID: this.contextID(), inputID: this.input() }),
    textSubmissionFailed: () => ({ message: "refused", inputID: this.input() }),
    pickleInputSubmitted: () => ({ sessionID: this.session() }),
    guideStepCompleted: () => ({}),
    voiceContextCaptured: () => ({ inputID: this.input(), transcript: this.text(), context: this.context(), targetSessionID: this.random.maybe(0.3, this.session) }),
    externalContextCaptured: () => ({ inputID: this.input(), text: this.text(), context: this.context() }),
    guideContextCaptured: () => ({ inputID: this.input(), text: this.text(), context: this.context() }),
    remoteContextCaptured: () => ({ context: this.context() }),
    agentSubmissionAccepted: () => ({ contextID: this.random.maybe(0.8, this.contextID), sessionID: this.session(), inputID: this.random.maybe(0.8, this.input) }),
    quickReply: () => ({ ...this.reply(), inputID: this.random.maybe(0.3, this.input) }),
    narrationChunk: () => ({
      ...this.reply(),
      shouldSpeak: this.random.chance(0.7),
      shouldSpeakFinalReply: this.random.chance(0.2),
      leadingBreak: this.random.pick(["paragraph", "line", "space", "none"]),
    }),
    streamedQuickReplyFinal: () => ({ ...this.reply(), inputID: this.random.maybe(0.3, this.input) }),
    visualNarrationSegmentPrepared: () => ({
      identity: this.segment(),
      visual: this.random.chance(0.4) ? { point: { _0: this.pointer() } } : { annotations: { _0: this.random.times(1 + this.random.below(3), () => this.annotation()) } },
    }),
    visualNarrationSegmentSentence: () => {
      const { contextID: _, ...reply } = this.reply();
      return { ...reply, identity: this.segment(), index: this.random.below(4) - (this.random.chance(0.05) ? 1 : 0), playbackMode: this.random.pick(["incremental", "incremental", "finalReply", "silent"]) };
    },
    visualNarrationSegmentCommitted: () => ({ identity: this.segment(), text: this.random.maybe(0.5, this.text), sentenceCount: this.random.below(4) - (this.random.chance(0.05) ? 1 : 0) }),
    passiveAgentSummary: () => ({ sessionID: this.session(), text: this.text() }),
    pickleCompleted: () => ({ sessionID: this.session(), summary: this.random.maybe(0.7, this.text) }),
    mainTurnSettled: () => ({ contextID: this.contextID() }),
    replyDismissed: () => ({ contextID: this.random.maybe(0.5, this.contextID) }),
    mainAgentSessionReset: () => ({}),
    sessionTerminated: () => ({ sessionID: this.session() }),
    pointerRequested: () => this.pointer(),
    pointerCancelled: () => ({ pointerID: `pointer-${this.random.below(3)}`, reason: "superseded" }),
    pointerAnimationParked: () => ({ pointerID: `annotation-shape-${this.random.below(6)}` }),
    pointerAnimationFinished: () => ({ pointerID: `pointer-${this.random.below(3)}` }),
    agentAnnotationsRequested: () => ({ mode: this.random.pick(["append", "append", "append", "replace", "clear"]), annotations: this.random.times(this.random.chance(0.05) ? 26 : this.random.below(4), () => this.annotation()) }),
    agentAnnotationScenePrepared: () => ({ identity: this.scene() }),
    agentAnnotationSceneMatched: () => ({ identity: this.scene() }),
    agentAnnotationSceneMismatched: () => ({ identity: this.scene(), mismatchReason: this.random.pick(["scroll", "visual", "application"]) }),
    agentAnnotationRecoveryExpired: () => ({ identity: this.scene() }),
    agentAnnotationRevealDue: () => ({ id: id(6, 1) }),
    agentAnnotationsClearedForUserInput: () => ({}),
    speechStarted: () => ({ text: "x", speechID: this.speech() }),
    speechFinished: () => ({ speechID: this.speech() }),
    speechFailed: () => ({ speechID: this.speech() }),
    minimumDisplayTimerFired: () => ({ timerID: id(3, 1 + this.random.below(20)) }),
    overlayShown: () => ({ reason: this.random.pick(REASONS) }),
    overlayHidden: () => ({ reason: this.random.pick(REASONS) }),
    transientHideTimerFired: () => ({ timerID: id(4, 1) }),
    appStarted: () => ({}),
    cursorPreferenceChanged: () => ({ enabled: true }),
    permissionsChanged: () => ({ accessibilityGranted: true, screenRecordingGranted: false, microphoneGranted: true, speechRecognitionGranted: false }),
  };

  private readonly names = Object.keys(this.makers);
  /** What a reply is made of, so that long narrated turns are common. */
  private readonly streaming = ["narrationChunk", "narrationChunk", "quickReply", "streamedQuickReplyFinal", "visualNarrationSegmentPrepared", "visualNarrationSegmentSentence", "visualNarrationSegmentSentence", "visualNarrationSegmentCommitted", "agentAnnotationsRequested"];

  any(): Encoded {
    const name = this.random.pick(this.random.chance(0.5) ? this.streaming : this.names);
    return { [name]: this.makers[name]() };
  }

  /** What would follow from the state: the speech starts or ends, a timer fires, the buddy arrives, the capture returns. */
  answer(state: InteractionState): Encoded {
    const { input, output, pendingAgentAnnotations, agentAnnotations } = state;
    const pointerID = pointerTargetOf(state.pointer)?.id;
    const answers: Encoded[] = [];
    if (output.type === "speaking") {
      const { speechID } = output;
      answers.push({ speechStarted: { text: output.text, speechID } }, { speechStarted: { text: output.text, speechID } }, { speechFinished: { speechID } }, { speechFailed: { speechID } });
    }
    if ("minimumDisplayTimerID" in output && output.minimumDisplayTimerID) answers.push({ minimumDisplayTimerFired: { timerID: output.minimumDisplayTimerID } });
    if (output.type === "waitingForAgent" && output.contextID) answers.push({ mainTurnSettled: { contextID: output.contextID } });
    if (pointerID !== undefined) answers.push({ pointerAnimationParked: { pointerID } }, { pointerAnimationFinished: { pointerID } }, { pointerCancelled: { pointerID, reason: "hidden" } });
    if (pendingAgentAnnotations.length > 0) answers.push(...this.random.times(2, () => ({ agentAnnotationRevealDue: { id: this.random.pick(pendingAgentAnnotations).id } })));
    if (agentAnnotations.length > 0) answers.push({ agentAnnotationScenePrepared: { identity: this.scene() } }, { agentAnnotationSceneMatched: { identity: this.scene() } });
    if (input.type !== "idle") {
      const { inputID } = input;
      if (input.type === "textSubmitting") answers.push({ textContextCaptured: { inputID, context: this.context() } }, { textSubmissionFailed: { message: "refused", inputID } });
      else answers.push({ voiceReleased: { inputID } }, { transcriptFinal: { text: this.text(), inputID } }, { transcriptFailed: { message: "x", inputID } }, { voiceContextCaptured: { inputID, transcript: "x", context: this.context() } });
      answers.push({ agentSubmissionAccepted: { contextID: this.contextID(), sessionID: this.session(), inputID } });
    }
    return answers.length > 0 ? this.random.pick(answers) : this.any();
  }
}

const STEPS = 40;

export function generatedInteraction(seed: number): Pick<Scenario, "steps"> {
  const random = new Random(seed);
  const events = new Events(random);
  const player = new InteractionPlayer();
  const steps: ScenarioStep[] = [];
  let at = 0;
  for (let index = 1; index <= STEPS; index += 1) {
    at += random.pick([0, 0.05, 0.2, 0.35, 0.4, 2]);
    const correlation = {
      inputID: random.maybe(0.5, events.input),
      speechID: random.maybe(0.3, events.speech),
      source: random.pick(["voice", "text", "quickInput", "agent", "system"]),
    };
    const event = random.chance(0.5) ? events.answer(player.state) : events.any();
    // Through JSON, so that absent fields are absent for both implementations.
    const step = JSON.parse(JSON.stringify({ at, id: id(3, index), correlation, event })) as ScenarioStep;
    steps.push(step);
    player.play(step);
  }
  return { steps };
}

export function generatedCursor(seed: number): Pick<Scenario, "steps"> {
  const random = new Random(seed);
  const input = (): string => id(0, 1 + random.below(3));
  const speech = (): string => id(2, 1 + random.below(4));
  const timer = (): string => id(3, 1 + random.below(4));
  const text = (): string => random.pick(TEXTS);
  const session = (): string | undefined => random.maybe(0.4, () => random.pick(SESSIONS));
  const makers: readonly (() => Encoded)[] = [
    () => ({ pttPressed: { inputID: input(), targetSessionID: session() } }),
    () => ({ pttReleased: { inputID: input() } }),
    () => ({ sttPartial: { inputID: input(), text: text() } }),
    () => ({ sttFinal: { inputID: input(), text: text() } }),
    () => ({ sttFailed: { inputID: input(), message: "x" } }),
    () => ({ loadingStarted: { inputID: random.maybe(0.8, input), transcript: random.maybe(0.8, text), targetSessionID: session(), promptBubbleVisibility: random.pick(["visible", "hidden"]) } }),
    ...random.times(4, () => () => ({ agentReply: { text: text(), shouldSpeak: random.chance(0.85), speechID: speech(), timerID: timer(), inputID: random.maybe(0.5, input) } })),
    () => ({ textReply: { text: text() } }),
    () => ({ speechFinished: { speechID: speech() } }),
    () => ({ speechFinished: { speechID: speech() } }),
    () => ({ speechFailed: { speechID: speech() } }),
    () => ({ speechInterrupted: { speechID: random.maybe(0.8, speech) } }),
    () => ({ minimumDisplayTimerFired: { timerID: timer() } }),
    () => ({ minimumDisplayTimerFired: { timerID: timer() } }),
    () => ({ promptBubbleAutoHide: {} }),
    () => ({ abort: {} }),
    () => ({ reset: {} }),
  ];
  let at = 0;
  const steps = random.times(STEPS, () => {
    at += random.pick([0, 0.05, 0.2, 0.4]);
    return JSON.parse(JSON.stringify({ at, event: random.pick(makers)() })) as ScenarioStep;
  });
  return { steps };
}

/** Longer than the lists that keep only their newest: 16 closed replies, 16 ended visual turns, 24 steps of a turn. Then every item is asked for again. */
export function crowdedInteraction(sort: number): Pick<Scenario, "steps"> {
  const numbers = Array.from({ length: 30 }, (_, index) => index + 1);
  const point = { point: { _0: { id: "pointer", source: "agent", screenLocation: [1, 2], displayFrame: DISPLAY, duration: 1 } } };
  const segment = (turn: number, ordinal: number): Encoded => ({ contextId: `ctx-${turn}`, contextGeneration: 1, turnToken: "turn", segmentId: `segment-${ordinal}`, ordinal });
  const prepared = (turn: number, ordinal: number): Encoded => ({ visualNarrationSegmentPrepared: { identity: segment(turn, ordinal), visual: point } });
  const events = [
    [...numbers.map((number) => ({ replyDismissed: { contextID: `ctx-${number}` } })), ...numbers.map((number) => ({ quickReply: { contextID: `ctx-${number}`, text: "x", originSource: "text", replyKind: "main" } }))],
    [...numbers.flatMap((turn) => [prepared(turn, 1), { agentAnnotationsClearedForUserInput: {} }]), ...numbers.flatMap((turn) => [prepared(turn, 1), { mainTurnSettled: { contextID: `ctx-${turn}` } }])],
    [...numbers.map((ordinal) => prepared(1, 31 - ordinal)), ...numbers.map((ordinal) => ({ visualNarrationSegmentCommitted: { identity: segment(1, ordinal), sentenceCount: 0 } }))],
  ][sort - 1];
  return { steps: events.map((event, index) => ({ at: index, id: id(3, index + 1), event })) };
}
