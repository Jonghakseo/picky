/**
 * What `picky-debug` asks of the app (`PickyDebugControlHandler`, `PickyDebugAppSnapshot`, `PickyLatencyTrace`): a snapshot of where the turn
 * is, a typed request, and the talk key. Text and key go the way they go for the user, and sound comes from the microphone only.
 * It also keeps the trace. Nothing here holds a word of the user or of an agent.
 */
import { randomUUID } from "node:crypto";
import { DEBUG_APP_TEXT_MAX_LENGTH, type DebugAppAction } from "@src/features/debug/schema";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { InteractionState } from "../interaction/interaction-state";
import { voiceInputID } from "../interaction/interaction-state";
import type { TurnState } from "../interaction/turn-state";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { VoiceObserver, VoiceRuntime } from "../voice/turn-runtime";
import { interactionTrace, overlayLabel } from "./interaction-trace";
import { TraceRecorder, type TraceRecorderOptions } from "./trace-recorder";

export interface DebugChannelOptions {
  send(command: HostCommand): Promise<unknown>;
  /** Undefined while the voice is off. */
  voice(): VoiceRuntime | undefined;
  /** As if the user had typed it for the main agent. Whether it left. */
  submitText(text: string, inputId: string): Promise<boolean>;
  readsAloud(): boolean;
  /** The Pickle that gets the next request, and the one whose card is open or was last. */
  pickles(): { armed?: string | undefined; selected?: string | undefined };
  log: Log;
  recorder?: Omit<TraceRecorderOptions, "publish">;
}

class DebugError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
const busy = (reason: string): DebugError => new DebugError("debug.busy", `Picky cannot take this debug action right now: ${reason}.`);

const SCHEMA_VERSION = 1;
interface Request {
  action: DebugAppAction;
  commandId: string;
  text?: string;
}

export class DebugChannel {
  readonly recorder: TraceRecorder;
  /** Another one after a restart, so that it can be told from a gap. */
  private readonly instanceId = randomUUID();
  private sequence = 0;
  private isSubmitting = false;

  constructor(private readonly options: DebugChannelOptions) {
    this.recorder = new TraceRecorder({ ...options.recorder, publish: (records) => options.send({ type: "publishDebugTrace", records }).then(() => true) });
  }

  /** What the voice reports of itself. */
  readonly observer: VoiceObserver = {
    interaction: (sample) => {
      this.sequence += 1;
      this.recorder.record(interactionTrace(sample));
    },
    speech: (kind, service, { speechID, contextID }) => this.recorder.record({ name: `speech.${kind}`, contextId: contextID, outcome: service, target: speechID }),
  };

  /** What was kept while the Host was away goes out now, not with the next thing that happens. */
  connected(): void {
    void this.recorder.flush();
  }

  /** Every command, as it leaves. A request to the main agent is where the daemon's part of a turn begins. */
  commandSent({ type, context }: HostCommand): void {
    if (type === "routeTask") this.recorder.record({ name: "agent.submit.sent", contextId: (context as { id?: string } | undefined)?.id });
  }

  /** Takes a request of `picky-debug`; returns false for any other frame. It always gets an answer. */
  receive(frame: HostFrame): boolean {
    if (frame.type !== "debugAppRequested") return false;
    const { requestId, ...request } = frame as HostFrame & Request & { requestId: string };
    const answer = (body: object): void => void this.options.send({ type: "completeDebugApp", requestId, ...body }).catch((error: unknown) => this.options.log("debug answer not sent", { error: errorMessage(error) }));
    this.handle(request).then(
      (result) => answer({ result }),
      (error: unknown) => answer({ errorCode: error instanceof DebugError ? error.code : "debug.failed", errorMessage: errorMessage(error) || "The debug action failed." }),
    );
    return true;
  }

  private async handle(request: Request): Promise<Record<string, unknown>> {
    switch (request.action) {
      case "snapshot":
        this.recorder.record({ name: "debug.snapshot", commandId: request.commandId, outcome: "read" });
        return this.snapshot();
      case "text": return await this.injectText(request);
      case "pttPress": case "pttRelease": return this.pushToTalk(request);
      default: throw new DebugError("debug.action.unknown", `This version of Picky cannot do ${String(request.action satisfies never)}.`);
    }
  }

  private async injectText({ action, commandId, text = "" }: Request): Promise<Record<string, unknown>> {
    const message = text.trim();
    if (message === "") throw new DebugError("debug.text.required", "Debug text injection needs non-blank text.");
    if (message.length > DEBUG_APP_TEXT_MAX_LENGTH) throw new DebugError("debug.text.tooLong", `Debug text must be ${DEBUG_APP_TEXT_MAX_LENGTH} characters or fewer.`);
    const voice = this.options.voice();
    if (voice?.turn.isKeyHeld) throw busy("push-to-talk is held");
    if (voice && voice.dictation.phase !== "idle") throw busy("dictation is running");
    if (this.isSubmitting || voice?.isSending) throw busy("another message is being sent");
    const inputId = randomUUID();
    const facts = { commandId, inputId, modality: "text", textLength: message.length } as const;
    // Before the input starts: its first record already belongs to the command.
    this.recorder.bindInput(commandId, inputId);
    this.recorder.record({ ...facts, name: "debug.textInjected", outcome: "dispatched" });
    this.isSubmitting = true;
    const accepted = await this.options.submitText(message, inputId).catch(() => false).finally(() => { this.isSubmitting = false; });
    this.recorder.record({ ...facts, name: "debug.textSettled", outcome: accepted ? "accepted" : "rejected" });
    // Accepted is not answered: the turn goes on, whatever becomes of the command line.
    return { schemaVersion: SCHEMA_VERSION, action, accepted, inputId, commandId, textLength: message.length, completesTurn: false };
  }

  private pushToTalk({ action, commandId }: Request): Record<string, unknown> {
    const voice = this.options.voice();
    if (!voice) throw new DebugError("debug.unavailable", "Picky debug control is not ready.");
    const isPress = action === "pttPress";
    if (voice.turn.isKeyHeld === isPress) throw isPress ? new DebugError("debug.ptt.alreadyHeld", "Push-to-talk is already held.") : new DebugError("debug.ptt.notHeld", "Push-to-talk is not held.");
    if (isPress && voice.dictation.phase !== "idle") throw busy("dictation is running");
    if (isPress && (this.isSubmitting || voice.isSending)) throw busy("a message is being sent");
    const before = voice.turn.inputID;
    voice.control(isPress ? "press" : "release");
    const { isKeyHeld, inputID: after } = voice.turn;
    // Picky may take the key without listening. A new id says that an input began, not that the microphone opened.
    const started = isPress && after !== before ? after : undefined;
    const inputId = isPress ? started : before;
    if (started !== undefined) this.recorder.bindInput(commandId, started);
    this.recorder.record({ name: "debug.pushToTalk", commandId, inputId, modality: "audio", outcome: !isPress ? "release" : started === undefined ? "pressWithoutInput" : "press" });
    return {
      schemaVersion: SCHEMA_VERSION, action, applied: isKeyHeld === isPress, commandId, pushToTalkHeld: isKeyHeld, inputId: inputId ?? null, completesTurn: false,
      ...(isPress ? { inputStarted: started !== undefined } : {}),
    };
  }

  /** Changes nothing. What belongs to the voice reads as not available while the voice is off. */
  private snapshot(): Record<string, unknown> {
    const { recorder } = this;
    const voice = this.options.voice();
    const { armed, selected } = this.options.pickles();
    const isOn = voice !== undefined;
    return {
      schemaVersion: SCHEMA_VERSION, instanceId: this.instanceId, capturedAt: new Date().toISOString(), monotonicMs: performance.now(),
      interaction: { ...turnPhases(voice?.turn), sequence: this.sequence },
      voice: {
        state: voice?.view.cursor ?? OFF, phase: voice?.turn.voice.phase ?? OFF, pushToTalkHeld: voice?.turn.isKeyHeld ?? false,
        dictationInProgress: isOn && voice.dictation.phase !== "idle", dictationFinalizing: voice?.dictation.phase === "finalizing",
      },
      // The window of Quick Input belongs to the shell, which does not say.
      submission: { sendingDirectMessage: this.isSubmitting || voice?.isSending === true, waitingForCursorResponse: voice?.view.projection.isWaitingForCursorResponse ?? false, quickInputPanelVisible: null },
      // The native helper reads the screen, the keys and the microphone, and there is nothing to grant before it may try.
      availability: {
        transcriptionProviderConfigured: isOn, ttsPlaybackEnabled: isOn && this.options.readsAloud(), daemonChannelAvailable: true,
        accessibilityGranted: isOn, screenRecordingGranted: isOn, microphoneGranted: isOn, screenContentGranted: isOn,
      },
      trace: { pendingCount: recorder.pendingCount, pendingCapacity: recorder.pendingCapacity, recordedCount: recorder.recordedCount, droppedCount: recorder.droppedCount, transportFailureCount: recorder.transportFailureCount },
      identifiers: { ...turnIds(voice?.turn.interaction), armedSessionId: armed ?? null, selectedSessionId: selected ?? null },
    };
  }
}

const OFF = "unavailable";

function turnPhases(turn: TurnState | undefined): Record<string, unknown> {
  const state = turn?.interaction;
  return {
    inputPhase: state?.input.type ?? OFF, outputPhase: state?.output.type ?? OFF, overlayPhase: state ? overlayLabel(state) : OFF,
    pendingTextInputCount: state?.pendingTextInputs.size ?? 0, pendingVoiceInputCount: state?.pendingVoiceInputs.size ?? 0,
    trackedContextCount: state?.contextOwnership.size ?? 0, queuedSpeechCount: state?.queuedSpeechReplies.length ?? 0,
  };
}

function turnIds(state: InteractionState | undefined): Record<"activeInputId" | "activeContextId" | "activeSpeechId", string | null> {
  if (!state) return { activeInputId: null, activeContextId: null, activeSpeechId: null };
  const { input, output, streamedResponseContextID } = state;
  const inputId = input.type === "textSubmitting" ? input.inputID : voiceInputID(input) ?? (output.type === "waitingForAgent" ? output.inputID : undefined);
  return {
    activeInputId: inputId ?? null,
    activeContextId: (output.type === "idle" ? streamedResponseContextID : output.contextID) ?? null,
    activeSpeechId: output.type === "speaking" ? output.speechID : null,
  };
}
