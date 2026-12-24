/**
 * Plays the scenarios of the composed turn (`contracts/voice/turn/`) through the whole runtime: a key goes down on the port, words come from
 * the recognizer, replies arrive as the Host's frames. The record is that of `../../interaction/scenario/turn-player.ts`.
 */
import type { Point, Rect } from "../../interaction/geometry";
import type { AgentAnnotation, PointerTarget } from "../../interaction/interaction-state";
import type { ScenarioRecord } from "../../interaction/scenario/record";
import type { TurnScenario } from "../../interaction/scenario/turn-player";
import type { HostFrame } from "../../host/host-client";
import type { Dictation, DictationListener } from "../dictation";
import { settle } from "./fake-clock";
import { MAIN_DISPLAY } from "./fake-ports";
import { VoiceWorld } from "./voice-world";

type ScenarioInput = TurnScenario["steps"][number]["input"];
type InputOf<Type extends ScenarioInput["type"]> = Extract<ScenarioInput, { type: Type }>;

/** The desktop as one screenshot of the same size. */
function inScreenshot(frame: Rect): { readonly shot: object; pixel(point: Point): Point } {
  return {
    shot: { screenBounds: frame, screenshotSize: { width: frame.width, height: frame.height } },
    pixel: ({ x, y }) => ({ x: x - frame.x, y: frame.y + frame.height - y }),
  };
}

function pointerRequest({ id, screenLocation, displayFrame, bubbleText }: PointerTarget): object {
  const { shot, pixel } = inScreenshot(displayFrame);
  return { id, ...pixel(screenLocation), label: bubbleText, ...shot };
}

function annotationRequest({ id, shape, displayFrame, rect, point, endPoint, pathCommands, spotlight, label, step }: AgentAnnotation): object {
  const { pixel } = inScreenshot(displayFrame);
  const box = rect && { ...pixel({ x: rect.x, y: rect.y + rect.height }), w: rect.width, h: rect.height };
  const [start, end] = [point && pixel(point), endPoint && pixel(endPoint)];
  if (pathCommands) throw new Error("no scenario draws a path");
  return { id, shape, ...box, ...(start && end ? { x1: start.x, y1: start.y, x2: end.x, y2: end.y } : {}), ...(spotlight ? { spotlight } : {}), label, step };
}

function annotationsRequest(id: string, mode: string, annotations: readonly AgentAnnotation[]): object {
  const [first] = annotations;
  return { id, mode, annotations: annotations.map(annotationRequest), ...(first ? inScreenshot(first.displayFrame).shot : {}) };
}

function overlayFrame({ contextID: contextId, generation: contextGeneration, event }: InputOf<"overlayRequested">): HostFrame {
  if (!event) throw new Error("a scenario's overlay request has an event");
  if (event.type === "pointerRequested") return { type: "pointerOverlayRequested", request: { ...pointerRequest(event.target), contextId, contextGeneration } };
  return { type: "annotationOverlayRequested", request: { ...annotationsRequest("drawing", event.mode, event.annotations), contextId, contextGeneration } };
}

function preparedFrame({ identity, visual }: InputOf<"segmentPrepared">): HostFrame {
  const { contextId, contextGeneration } = identity;
  const request = visual.type === "point" ? pointerRequest(visual.target) : annotationsRequest("drawing", "append", visual.annotations);
  return { type: "mainVisualNarrationSegmentPrepared", identity, visual: { kind: visual.type, request: { ...request, contextId, contextGeneration } } };
}

type Frames = { readonly [Type in ScenarioInput["type"]]?: (input: InputOf<Type>) => HostFrame };

/** The inputs that come from the Host, as its frames. */
const FRAMES: Frames = {
  quickReply: ({ contextID: contextId, sessionID: sessionId, ...rest }) => ({ ...rest, contextId, sessionId }),
  // A space is what no break says.
  narrationChunk: ({ contextID: contextId, sessionID: sessionId, leadingBreak, ...rest }) => ({ ...rest, type: "mainNarrationChunk", contextId, sessionId, ...(leadingBreak === "space" ? {} : { leadingBreak }) }),
  segmentPrepared: preparedFrame,
  segmentSentence: ({ sessionID: sessionId, ...rest }) => ({ ...rest, type: "mainVisualNarrationSegmentSentence", sessionId }),
  segmentCommitted: (input) => ({ ...input, type: "mainVisualNarrationSegmentCommitted" }),
  mainTurnSettled: ({ contextID: contextId }) => ({ type: "mainTurnSettled", contextId }),
  overlayRequested: overlayFrame,
  agentFailed: ({ message }) => ({ type: "error", message }),
};

function frameOf(input: ScenarioInput): HostFrame | undefined {
  return (FRAMES[input.type] as ((input: ScenarioInput) => HostFrame) | undefined)?.(input);
}

function packet({ id, hasScreenshots }: { readonly id: string; readonly hasScreenshots: boolean }) {
  const screenshot = { id: "shot-1", label: "main", path: "/shot.jpg" };
  return { id, source: "cli" as const, capturedAt: "2026-12-01T00:00:00.000Z", screenshots: hasScreenshots ? [screenshot] : [], inkMarks: [], warnings: [] };
}

class Player {
  readonly world: VoiceWorld;
  private readonly ids: string[] = [];
  private made = 0;
  private readonly sent: string[] = [];
  private readonly contextIDs = new Map<string, string>();
  private readonly releases = new Map<string, () => void>();

  /** Set when the scenario speaks past the recorder. */
  private words?: DictationListener;

  constructor({ world: { isSpeechEnabled = true, isIncremental = false, refusesSpeech = false, holdsCapture = false, holdsDelivery = false, receipt = "" } = {}, steps }: TurnScenario, isRecorderIdle: boolean) {
    // The packet's id is made when the capture starts, and the scenario names it when it ends.
    for (const { input } of steps) if (input.type === "pickleTextContextCaptured") this.contextIDs.set(input.token, input.context.id);
    this.world = new VoiceWorld(
      {
        makeID: () => this.ids.shift() ?? `id-${(this.made += 1)}`,
        makeContextID: (inputID) => this.contextIDs.get(inputID) ?? `context-${inputID}`,
        pickles: {
          target: () => this.world.armed,
          disarm: (sessionId, revision) => void this.sent.push(revision === undefined ? `disarm ${sessionId}` : `disarm ${sessionId} at ${revision}`),
          warm: () => {},
        },
        ...(isRecorderIdle ? { makeDictation: (listener) => this.idleRecorder(listener) } : {}),
      },
      { ttsEnabled: isSpeechEnabled },
    );
    const { voice, context, host, runtime } = this.world;
    voice.isIncremental = isIncremental;
    voice.refuses = refusesSpeech;
    host.receipt = receipt;
    host.holds = (command) => {
      this.note(command);
      const isVoice = (command.context as { source?: string } | undefined)?.source?.startsWith("voice") ?? command.type === "routeTask";
      return command.type.startsWith("abort") || (isVoice ? holdsDelivery : command.type !== "routeTask");
    };
    if (holdsCapture) context.hold();
    // So that the runtime asks the voice, now that it is of the scenario's kind.
    this.change({ sttVocabulary: "scenario" });
    runtime.settingsChanged();
    voice.silenced = 0;
  }

  async step(at: number, input: ScenarioInput): Promise<void> {
    await this.world.clock.passTo(at);
    this.play(input);
    await settle();
  }

  private idleRecorder(listener: DictationListener): Pick<Dictation, "phase" | "start" | "stop" | "cancel"> {
    this.words = listener;
    return { phase: "idle", start: () => {}, stop: () => {}, cancel: () => {} };
  }

  private change(settings: Partial<VoiceWorld["settings"]>): void {
    this.world.settings = { ...this.world.settings, ...settings };
  }

  private note({ type, sessionId, text, context }: HostFrame): void {
    const { source = "", transcript } = context as { source?: string; transcript?: string } | undefined ?? {};
    if (type === "abortMainAgent") this.sent.push("abort main");
    else if (type === "abort") this.sent.push(`${this.sent.pop() ?? ""} and ${String(sessionId)}`);
    else if (type === "routeTask") this.sent.push(`main: ${transcript ?? ""}`);
    else this.sent.push(source.startsWith("voice") ? `${String(sessionId)} (${type}): ${String(text)}` : `${String(sessionId)}: typed`);
  }

  private play(input: ScenarioInput): void {
    const frame = frameOf(input);
    if (frame) return this.world.runtime.receive(frame);
    const cause = this.causes[input.type] as ((input: ScenarioInput) => void) | undefined;
    if (!cause) throw new Error(`the player has no way to cause ${input.type}`);
    cause(input);
  }

  private failCapture(): void {
    this.world.context.problem = new Error("디스크");
    this.world.context.release?.();
  }

  private press({ inputID, target }: InputOf<"voicePressed">): void {
    this.ids.push(inputID);
    this.world.armed = target ? { sessionId: target.sessionID, sticky: target.isSticky, revision: target.revision } : null;
    if (target) this.change({ armedPickleDispatchMode: target.mode });
    this.world.keys.talk(true);
  }

  private recognize(text: string): void {
    if (this.words) return this.words.transcript("", text, "shortcut");
    const { isFinishing, listener } = this.world.recognizer;
    if (!isFinishing) throw new Error("words without a recording");
    listener?.final(text);
  }

  private failInput({ inputID = "", message }: InputOf<"voiceInputFailed">): void {
    if (this.words) return this.words.failed(inputID, message ?? "", "shortcut");
    // Without a message the press was too short, which the runtime saw by itself.
    if (message !== undefined) this.world.recognizer.listener?.failed(message);
  }

  private changeDictation({ phase }: InputOf<"dictationChanged">): void {
    const { dictation } = this.world.runtime;
    if (this.words) return this.words.phaseChanged(phase, "shortcut");
    // Another microphone than the talk key's silences Picky just as well.
    if (phase === "idle") dictation.cancel();
    else dictation.start("composer", "composer");
  }

  private answerStop({ isAccepted }: InputOf<"stopAnswer">): void {
    const { host } = this.world;
    const next = host.waiting.findIndex(({ command }) => command.type === "abortMainAgent") + 1;
    const hasSession = host.waiting[next]?.command.type === "abort";
    host.settle("abortMainAgent", isAccepted ? undefined : new Error("refused"));
    if (hasSession) host.settle("abort");
  }

  private submitToPickle({ token, sessionID }: InputOf<"pickleTextSubmitted">): void {
    const { context, runtime } = this.world;
    this.ids.push(token);
    context.hold();
    void runtime.submitText("요청", { isQuickInput: true, sessionId: sessionID });
    this.releases.set(token, context.release ?? (() => {}));
  }

  private readonly causes: { readonly [Type in ScenarioInput["type"]]?: (input: InputOf<Type>) => void } = {
    wait: () => {},
    // Only the machine hears of it.
    interaction: () => {},
    voicePressed: (input) => this.press(input),
    voiceReleased: () => this.world.keys.talk(false),
    transcriptRecognized: ({ text }) => this.recognize(text),
    voiceInputFailed: (input) => this.failInput(input),
    dictationChanged: (input) => this.changeDictation(input),
    voiceEnds: () => this.world.voice.end(),
    stopRequested: () => this.world.runtime.stopTurn(),
    stopAnswer: (input) => this.answerStop(input),
    replyDismissed: () => this.world.runtime.dismissReply(),
    conversationReset: () => this.world.runtime.conversationReset(),
    disconnected: () => {
      this.world.runtime.connectionChanged(true);
      this.world.runtime.connectionChanged(false);
    },
    sessionEnded: ({ sessionID }) => this.world.runtime.sessionChanged({ id: sessionID, title: "", status: "cancelled" }),
    sessionsRemoved: ({ sessionIDs }) => this.world.runtime.sessionsRemoved(sessionIDs),
    summaryChanged: ({ text }) => {
      for (const lastSummary of ["before", text]) this.world.runtime.sessionChanged({ id: "other", title: "", status: "running", lastSummary });
    },
    textSubmitted: ({ inputID, text, isQuickInput }) => {
      this.ids.push(inputID);
      void this.world.runtime.submitText(text, { isQuickInput });
    },
    externalSubmitted: ({ inputID, text, context, from }) => {
      this.ids.push(inputID);
      this.world.runtime.externalSubmitted("submitMain", text, packet(context), from);
    },
    pickleTextSubmitted: (input) => this.submitToPickle(input),
    pickleTextContextCaptured: ({ token, context }) => {
      this.world.context.all = context.hasScreenshots ? [MAIN_DISPLAY] : [];
      this.releases.get(token)?.();
    },
    pickleTextFinished: () => this.world.host.settle("followUp"),
    voiceDelivered: ({ message }) => {
      this.world.host.receipt = message;
      this.world.host.settle("routeTask");
    },
    pointerParked: ({ pointerID }) => this.world.runtime.pointerParked(pointerID),
    speechSettingsChanged: ({ speech }) => {
      this.change({ ttsEnabled: speech.isEnabled });
      this.world.runtime.settingsChanged();
    },
    speechTaken: () => this.world.runtime.yieldSpeech(),
    voiceContextCaptured: () => this.world.context.release?.(),
    voiceContextFailed: () => this.failCapture(),
    textFailed: () => this.failCapture(),
  };

  record(): ScenarioRecord {
    const { runtime, voice, clock } = this.world;
    const { cursor, promptBubble, bubble, isTurnInFlight, projection } = runtime.view;
    const { current, target, known } = runtime.voiceInputs;
    const pointer = runtime.overlay("main")?.pointer;
    return {
      cursor,
      prompt: promptBubble.type === "recognized" ? promptBubble.text : null,
      bubble: bubble.text ?? null,
      bubbleIdentity: bubble.identity ?? null,
      isTurnInFlight,
      waitsAtCursor: projection.isWaitingForCursorResponse,
      drawings: projection.agentAnnotations.map(({ id }) => id),
      hasStep: projection.state.activeVisualNarrationIdentity !== undefined,
      isStreaming: projection.state.streamedResponseText !== undefined,
      spoken: [...voice.spoken],
      silenced: voice.silenced,
      isSounding: voice.isSounding,
      sent: [...this.sent],
      input: current ?? null,
      target: target ?? null,
      inputs: [...known],
      pointer: pointer ? { id: pointer.id, returns: pointer.returnsToCursor, parks: pointer.parksAtTarget } : null,
      /** Of all timers, not only the drawings'. */
      reveals: clock.waits,
    };
  }
}

/** The record after each step. `isRecorderIdle`: as in the Swift tests, the recorder does nothing and the scenario brings its words. */
export async function playThroughRuntime(scenario: TurnScenario, isRecorderIdle = false): Promise<ScenarioRecord[]> {
  const player = new Player(scenario, isRecorderIdle);
  const records: ScenarioRecord[] = [];
  for (const { at, input } of scenario.steps) {
    await player.step(at, input);
    records.push(player.record());
  }
  return records;
}
