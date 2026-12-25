/**
 * The voice as a part of client-core: it runs while a native helper is attached (`../native/port.ts`) and this client is the one that
 * shows things to the user, and is rebuilt for every helper. It also keeps what outlives one: whom the user dictates for, and which
 * displays the next request sends.
 */
import type { HostFrame } from "../host/host-client";
import { errorMessage, type Log } from "../log";
import type { NativePort } from "../native/port";
import type { KeyCheck, VoiceState } from "../page/protocol";
import type { DisplayOverrides } from "./context-capture";
import type { OverlayState } from "./overlay-state";
import type { Clock, KeyEvent } from "./ports";
import { systemClock } from "./ports";
import type { SessionPresence, SubmitOutcome, VoiceRuntimeOptions } from "./turn-runtime";
import { VoiceRuntime } from "./turn-runtime";
import { checkTranscription } from "./transcription";
import { uploadService } from "./transcription-services";
import type { SecretPort, VoiceSettings } from "./voice-settings";
import { transcriptionChoice } from "./voice-settings";

/**
 * API keys stay in the system's secret store, which only the Host reads. The Host has no command yet that hands one out, so every key
 * reads as not set, and the services that need one say so. Wanted: `readAppSecret { account }`, answered with
 * `appSecretValue { commandId, account, value? }` to a client that registered `appSettings`, never logged.
 */
export const NO_SECRETS: SecretPort = { read: async () => undefined };

export interface VoiceSideOptions extends Pick<VoiceRuntimeOptions, "host" | "settings" | "language" | "agentName" | "pickles" | "edgeEndpoint" | "makeVoice" | "makeTranscriber"> {
  readonly clock?: Clock;
  readonly secrets: SecretPort;
  readonly environment?: VoiceRuntimeOptions["environment"];
  readonly log: Log;
  /** Every Pickle as it is now, for a runtime that starts later than they did. */
  readonly sessions: () => Iterable<SessionPresence>;
  /** The state of topic `voice`, or of an overlay, changed. */
  readonly changed: () => void;
  readonly clearActivity: () => void;
  /** Quick Input and Focus Pickle. */
  readonly gesture: (event: KeyEvent) => void;
  /** Words dictated for a composer. */
  readonly dictated: (draftId: string, text: string) => void;
}

export class VoiceSide {
  private native?: NativePort;
  private runtime?: VoiceRuntime;
  private isPresenting = false;
  private isConnected = false;
  private keysPaused = false;
  private presses = 0;
  private composer: VoiceState["composer"] = null;
  private overrides = new Map<string, "included" | "excluded">();
  private nextDictation = 0;

  constructor(private readonly options: VoiceSideOptions) {}

  /** Undefined while the voice is off. */
  get running(): VoiceRuntime | undefined {
    return this.runtime;
  }

  get hasHelper(): boolean {
    return this.native !== undefined;
  }

  state(): VoiceState {
    const phase = this.runtime?.dictation.phase ?? "idle";
    return {
      status: this.runtime ? "on" : "off",
      offReason: this.runtime ? null : this.native ? "noPresenter" : "noHelper",
      phase: this.composer ? "idle" : phase,
      composer: this.composer,
      displayOverrides: Object.fromEntries(this.overrides),
      keysPaused: this.keysPaused,
      presses: this.presses,
    };
  }

  overlay(displayId: string): OverlayState | null {
    return this.runtime?.overlay(displayId) ?? null;
  }

  attach(native: NativePort): () => void {
    this.native = native;
    this.restart();
    return () => {
      if (this.native !== native) return;
      this.native = undefined;
      this.restart();
    };
  }

  /** Only a client that gets the narration can speak it. */
  setPresenting(isPresenting: boolean): void {
    if (this.isPresenting === isPresenting) return;
    this.isPresenting = isPresenting;
    this.restart();
  }

  stop(): void {
    this.native = undefined;
    this.restart();
  }

  private restart(): void {
    const { native } = this;
    const before = this.runtime;
    this.runtime = undefined;
    // A helper that crashed cannot answer; its port may say so by throwing.
    try {
      before?.stop();
    } catch (error) {
      this.options.log("the voice did not stop cleanly", { error: errorMessage(error) });
    }
    this.composer = null;
    if (native && this.isPresenting) this.runtime = this.start(native);
    this.options.changed();
  }

  private start(ports: NativePort): VoiceRuntime {
    const { clock = systemClock, environment = process.env, changed, sessions, gesture, dictated, ...options } = this.options;
    const isCurrent = (): boolean => this.runtime === runtime;
    const runtime: VoiceRuntime = new VoiceRuntime({
      ...options,
      ports,
      clock,
      environment,
      overlayChanged: () => { if (isCurrent()) changed(); },
      voiceStarted: () => {
        this.presses += 1;
        changed();
      },
      gesture,
      takeScreenChoice: () => ({ overrides: this.takeOverrides() }),
      composer: {
        phaseChanged: (phase) => { if (this.composer) this.setComposer({ ...this.composer, phase }); },
        transcript: (_id, text) => {
          const draftId = this.composer?.draftId;
          this.setComposer(null);
          if (draftId !== undefined) dictated(draftId, text);
        },
        failed: (_id, message) => { if (this.composer) this.setComposer({ ...this.composer, phase: "idle", problem: message }); },
        discarded: () => this.setComposer(null),
      },
    });
    runtime.start();
    if (this.keysPaused) runtime.pauseKeys(true);
    for (const session of sessions()) runtime.sessionChanged(session);
    if (this.isConnected) runtime.connectionChanged(true);
    return runtime;
  }

  private setComposer(composer: VoiceState["composer"]): void {
    this.composer = composer;
    this.options.changed();
  }

  private takeOverrides(): DisplayOverrides {
    const { overrides } = this;
    this.overrides = new Map();
    return overrides;
  }

  // What client-core tells it.

  connectionChanged(isConnected: boolean): void {
    this.isConnected = isConnected;
    this.runtime?.connectionChanged(isConnected);
  }
  /** Whether the service takes the stored key with this model. It needs no helper: nothing is recorded. */
  checkKey(provider: "groq" | "openai", model: string, baseURL: string, signal: AbortSignal): Promise<KeyCheck> {
    const { settings, language, secrets, log, clock = systemClock, environment = process.env } = this.options;
    const tried: VoiceSettings = { ...settings(), sttProvider: provider, ...(provider === "groq" ? { groqSTTModel: model } : { openAISTTModel: model, openAISTTBaseURL: baseURL }) };
    const choice = transcriptionChoice(tried, environment);
    if (choice.service === "onDevice") throw new Error("A key is checked with a network service.");
    const options = { secrets, environment, clock, log, language };
    return checkTranscription(uploadService(choice, tried, options), options, signal);
  }


  receive(frame: HostFrame): void {
    this.runtime?.receive(frame);
  }

  // What pages ask.

  submit(text: string, options: Parameters<VoiceRuntime["submitText"]>[1]): Promise<SubmitOutcome> | undefined {
    return this.runtime?.submitText(text, options);
  }

  chooseDisplay(display: string, choice: "included" | "excluded" | null): void {
    if (choice === null) this.overrides.delete(display);
    else this.overrides.set(display, choice);
    this.options.changed();
  }

  pauseKeys(isPaused: boolean): void {
    this.keysPaused = isPaused;
    this.runtime?.pauseKeys(isPaused);
    this.options.changed();
  }

  /** False when the microphone serves another input. */
  startDictation(draftId: string): boolean {
    if (!this.runtime || this.runtime.dictation.phase !== "idle") return false;
    this.setComposer({ draftId, phase: "preparing" });
    this.runtime.dictation.start(`composer-${(this.nextDictation += 1)}`, "composer");
    return true;
  }

  endDictation(action: "stop" | "cancel"): void {
    if (!this.composer) return;
    if (this.composer.problem !== undefined) return this.setComposer(null);
    if (action === "cancel") this.runtime?.dictation.cancel();
    else this.runtime?.dictation.stop("composer");
  }
}
