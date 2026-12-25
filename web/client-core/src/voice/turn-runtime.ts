/**
 * The voice turn, running: the composed turn (`../interaction/turn-composition.ts`) between the ports, the Host and the overlay. It is what
 * `CompanionManager` does around the machines. It decides nothing itself: every key, frame, result and timer becomes an input of the turn,
 * one after the other, and every effect of the turn is carried out here or in `turn-runner.ts`.
 *
 * An embedder feeds it `receive`, `connectionChanged`, `sessionChanged`, `sessionsRemoved` and `settingsChanged`, and draws `overlay(display)`.
 */
import { randomUUID } from "node:crypto";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { PickyContextPacket } from "@src/protocol";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import type { TypedRequests } from "../fold/onboarding";
import type { HostFrame } from "../host/host-client";
import type { SessionStatus } from "../page/protocol";
import type { TurnEnvironment, TurnView } from "../interaction/turn-composition";
import { composeTurn, viewTurn } from "../interaction/turn-composition";
import type { ArmedTarget, SpeechSettings, TurnEffect, TurnInput, TurnNotice, TurnState } from "../interaction/turn-state";
import { initialTurnState } from "../interaction/turn-state";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { ContextSettings, ScreenChoice } from "./context-capture";
import { ContextCapture } from "./context-capture";
import type { DictationListener } from "./dictation";
import { Dictation } from "./dictation";
import { DeviceMascot } from "./device-mascot";
import { DrawingLooks } from "./drawing-looks";
import { GuideMode } from "./guide-mode";
import type { HostInputOptions } from "./host-inputs";
import { isOfRemoteTurn, turnInputOf } from "./host-inputs";
import type { DeviceControlLine, OverlayState } from "./overlay-state";
import { overlayState } from "./overlay-state";
import { OverlayVisibility } from "./overlay-visibility";
import { Player } from "./player";
import type { Clock, KeyEvent, StopListening, VoicePorts } from "./ports";
import { SentContexts } from "./sent-contexts";
import type { PressRoute, RouteTransition, RunningConversation } from "./shortcut-route";
import { routePress, routeRelease, routeReset } from "./shortcut-route";
import type { SpeechServiceOptions } from "./speech-services";
import { makeSpeechVoice } from "./speech-services";
import type { SpeechVoice } from "./speech-voice";
import type { Transcriber } from "./transcription";
import type { TranscriptionServiceOptions } from "./transcription-services";
import { makeTranscriber } from "./transcription-services";
import { capturedContext, TurnRunner } from "./turn-runner";
import { BASE_CONTEXT_TERMS } from "./vocabulary";
import type { VoiceHost } from "./voice-host";
import type { SecretPort, VoiceEnvironment, VoiceSettings } from "./voice-settings";
import type { VoiceLanguage, VoiceTextKey } from "./voice-text";
import { voiceText } from "./voice-text";

export type RuntimeSettings = VoiceSettings & ContextSettings & Pick<AppSettings, "armedPickleDispatchMode" | "cursor">;

/** The Pickle the user armed for the next request (`UiSelection`). */
export interface ArmedPickle {
  target(): { readonly sessionId: string; readonly sticky: boolean; readonly revision: number } | null;
  /** Without a revision: however often it was armed. A sticky one stays. */
  disarm(sessionId: string, revision?: number): void;
  /** Its process should start: someone is about to talk to it. */
  warm(sessionId: string): void;
}

/** A virtual meeting that runs here (`PickyVirtualMeetingShortcutTarget`). */
export interface MeetingSide {
  readonly conversation: RunningConversation;
  talkKey(isDown: boolean): void;
  holdListening(isHeld: boolean): void;
}

/** Hears what the voice does, for diagnostics. */
export interface VoiceObserver {
  interaction(step: Parameters<NonNullable<TurnEnvironment["observe"]>>[0]): void;
  /** How far the sound of a sentence got, with the service that makes it. Picky's own words belong to no context. */
  speech(kind: "synthesisFinished" | "audioStarted", service: string, sentence: { readonly speechID: string; readonly contextID?: string }): void;
}

export interface VoiceRuntimeOptions extends Omit<HostInputOptions, "styles">, Pick<SpeechServiceOptions, "edgeEndpoint">, Pick<TranscriptionServiceOptions, "onGroqAudio"> {
  readonly ports: VoicePorts;
  readonly clock: Clock;
  readonly host: VoiceHost;
  readonly secrets: SecretPort;
  readonly environment: VoiceEnvironment;
  readonly settings: () => RuntimeSettings;
  readonly agentName: () => string;
  readonly pickles: ArmedPickle;
  readonly log: Log;
  readonly observer?: VoiceObserver;
  /** Some display's overlay may look different now. */
  readonly overlayChanged: () => void;
  readonly meeting?: MeetingSide;
  /** False while the first-run setup is not done. */
  readonly isReady?: () => boolean;
  /** Follows a typed request for the main agent: setup waits for the answer to its first one. */
  readonly typed?: TypedRequests;
  /** What the user drew and which displays they chose for the request that ends now. */
  readonly takeScreenChoice?: () => ScreenChoice;
  /** The turn was stopped or lost: what the main agent was doing is not shown any more. */
  readonly clearActivity?: () => void;
  /** A reply is read aloud: once for each of its sentences, with the id of its request. */
  readonly replyRead?: (contextID: string) => void;
  /** A press took the floor: an open Quick Input closes. */
  readonly voiceStarted?: () => void;
  /** Quick Input and Focus Pickle, when nothing keeps them from opening. */
  readonly gesture?: (event: KeyEvent) => void;
  /** The microphone button of a Pickle's composer. */
  readonly composer?: Omit<DictationListener, "phaseChanged"> & { phaseChanged(phase: Dictation["phase"]): void };
  readonly makeID?: () => string;
  readonly makeContextID?: (inputID: string) => string;
  /** Tests replace the recorder and the services. */
  readonly makeDictation?: (listener: DictationListener) => Pick<Dictation, "phase" | "start" | "stop" | "cancel">;
  readonly makeVoice?: (settings: VoiceSettings) => SpeechVoice;
  readonly makeTranscriber?: (settings: VoiceSettings) => Transcriber;
}

/** Picky at work in an app. It belongs to no turn: a Pickle can start one. */
export interface DeviceRun extends DeviceControlLine {
  /** The user pressed the pill, or Escape twice. */
  stop(): void;
}

export type SessionPresence = { readonly id: string; readonly title: string; readonly status: SessionStatus; readonly lastSummary?: string };
export type SubmitOutcome = { readonly isDelivered: boolean; readonly message?: string };

const NOTICE_TEXTS: Readonly<Record<Exclude<TurnNotice, "disconnected" | "voiceNotDelivered">, VoiceTextKey>> = {
  preparingResponse: "agent.summary.preparingResponse",
  sentToPickle: "directMessage.steerDelivered",
  voiceTargetRemoved: "error.voice.targetRemoved",
  newConversation: "agent.summary.newConversation",
};
const STATUS_TEXTS: Readonly<Record<SessionStatus, VoiceTextKey>> = {
  running: "hud.conversation.status.running",
  completed: "hud.conversation.status.completed",
  waiting_for_input: "hud.conversation.status.waiting",
  failed: "hud.conversation.status.failed",
  blocked: "hud.conversation.status.blocked",
  cancelled: "hud.conversation.status.cancelled",
  queued: "hud.conversation.status.queued",
};
const ENDED: ReadonlySet<SessionStatus> = new Set(["completed", "failed", "cancelled"]);

const VOICE_KEYS = [
  "sttProvider", "ttsProvider", "ttsEnabled", "ttsSkipWhileMuted", "edgeTTSVoice", "azureOpenAIEndpoint", "azureOpenAITTSEndpoint", "azureOpenAITTSVoice",
  "azureSTTPreferredLanguage", "openAITTSVoice", "openAITTSModel", "openAISTTModel", "openAISTTPreferredLanguage", "openAITTSBaseURL", "openAISTTBaseURL",
  "elevenLabsTTSVoiceID", "elevenLabsTTSModel", "elevenLabsTTSOutputFormat", "elevenLabsTTSBaseURL", "elevenLabsSTTModel", "elevenLabsSTTLanguage",
  "groqSTTModel", "groqSTTLanguage", "sttVocabulary", "sttIncludesContextTerms",
] as const satisfies readonly (keyof VoiceSettings)[];

function voiceSettingsChanged(before: VoiceSettings, after: VoiceSettings): boolean {
  return VOICE_KEYS.some((key) => before[key] !== after[key]);
}

export class VoiceRuntime {
  readonly dictation: Pick<Dictation, "phase" | "start" | "stop" | "cancel">;
  private state: TurnState;
  private applied: RuntimeSettings;
  private voice: SpeechVoice;
  private readonly player: Player;
  private readonly visibility: OverlayVisibility;
  private readonly runner: TurnRunner;
  private readonly context: ContextCapture;
  private readonly contexts = new SentContexts();
  private readonly looks: DrawingLooks;
  private readonly guide: GuideMode;
  /** For whoever operates apps for Picky. */
  readonly mascot: DeviceMascot;
  private deviceRun?: DeviceRun;
  /** The words of the newest request the user made; a guide that starts serves it. */
  private goal?: string;
  /** Turns of a phone or a messenger, by context id. */
  private readonly remote = new Set<string>();
  private readonly inputs: TurnInput[] = [];
  private isApplying = false;
  private isRunning = false;
  private isConnected = false;
  private route: PressRoute;
  private stopKeys?: StopListening;
  private readonly statuses = new Map<string, SessionStatus>();
  private readonly summaries = new Map<string, string>();
  private readonly makeID: () => string;

  constructor(private readonly options: VoiceRuntimeOptions) {
    const { ports, clock, log, settings, host, pickles } = options;
    this.makeID = options.makeID ?? randomUUID;
    this.applied = settings();
    this.player = new Player(ports.playback);
    this.voice = this.makeVoice();
    this.state = initialTurnState(this.speechSettings());
    this.visibility = new OverlayVisibility(clock, options.overlayChanged);
    const listener = this.dictationListener();
    this.dictation = options.makeDictation?.(listener) ?? new Dictation({
      capture: ports.capture,
      clock,
      log,
      transcriber: () => this.makeTranscriber(),
      hints: () => ({ agentName: options.agentName(), contextTerms: BASE_CONTEXT_TERMS }),
      noSpeechMessage: () => this.text("dictation.noSpeech"),
      listener,
    });
    this.context = new ContextCapture({ port: ports.context, clock, log, settings, makeContextID: options.makeContextID, taken: (packet, screens) => this.contexts.add(packet, screens) });
    this.looks = new DrawingLooks({ port: ports.context, clock, contexts: this.contexts, log, changed: options.overlayChanged });
    this.mascot = new DeviceMascot({ clock, accept: (event) => this.apply({ type: "interaction", event }), changed: options.overlayChanged });
    this.guide = this.makeGuide();
    this.runner = new TurnRunner({
      apply: (input) => this.apply(input),
      dictation: this.dictation,
      context: this.context,
      voice: () => this.voice,
      visibility: this.visibility,
      host,
      clock,
      log,
      disarm: (sessionId, revision) => pickles.disarm(sessionId, revision),
      text: (key, ...args) => this.text(key, ...args),
      takeScreenChoice: () => options.takeScreenChoice?.() ?? {},
      clearActivity: () => this.activityCleared(),
      observer: options.observer,
      replyStarted: (contextID) => { if (this.applied.ttsEnabled) options.replyRead?.(contextID); },
      armedMode: () => settings().armedPickleDispatchMode,
      makeID: this.makeID,
      typed: options.typed,
    });
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.stopKeys = this.options.ports.keys.onKey((event) => this.keyChanged(event));
    this.showCursorPreference();
  }

  stop(): void {
    if (!this.isRunning) return;
    this.guide.reset();
    this.mascot.release();
    this.looks.clear();
    this.isRunning = false;
    this.stopKeys?.();
    this.runner.stop();
    this.dictation.cancel();
    this.voice.stop();
    this.inputs.length = 0;
    this.visibility.clear();
  }

  get view(): TurnView {
    return viewTurn(this.state);
  }

  /** For diagnostics. */
  get turn(): TurnState {
    return this.state;
  }

  /** A typed request is on its way. */
  get isSending(): boolean {
    return this.runner.isSending;
  }

  get voiceInputs(): { readonly current?: string; readonly target?: string; readonly known: readonly string[] } {
    return { current: this.state.inputID, target: this.state.utteranceSessionID, known: [...this.state.targets.keys()] };
  }

  /** The state of `overlay/<displayID>`; undefined when that display is not connected. */
  overlay(displayID: string): OverlayState | undefined {
    const display = this.options.ports.context.displays().all.find(({ id }) => id === displayID);
    return display && overlayState(this.view, this.runner.pointer, display, this.visibility.isVisible, {
      guide: this.guide.pill(displayID),
      hold: this.mascot.hold,
      effect: this.mascot.effect,
      ...(this.deviceRun ? { deviceControl: { app: this.deviceRun.app, label: this.deviceRun.label } } : {}),
      look: (annotation) => this.looks.with(annotation),
    });
  }

  // The turn.

  /** One input at a time, in order. What an effect reports at once waits until the others ran. */
  private apply(input: TurnInput): void {
    if (!this.isRunning) return;
    this.inputs.push(input);
    if (this.isApplying) return;
    this.isApplying = true;
    try {
      for (let next = this.inputs.shift(); next; next = this.inputs.shift()) this.step(next);
    } finally {
      this.isApplying = false;
    }
    this.guide.observe(this.view.projection.agentAnnotations);
    this.options.overlayChanged();
  }

  private step(input: TurnInput): void {
    const { state, effects } = composeTurn(this.state, input, { now: this.options.clock.now(), makeID: this.makeID, notice: (notice) => this.notice(notice), observe: this.options.observer?.interaction });
    if (state.overlayContextID !== this.state.overlayContextID) this.noteRequest(state.overlayContextID);
    this.state = state;
    this.visibility.project(state.interaction.overlay);
    for (const effect of effects) this.runner.run(effect satisfies TurnEffect);
  }

  private text(key: VoiceTextKey, ...args: readonly (string | number)[]): string {
    return voiceText(this.options.language(), key, ...args);
  }

  private notice(notice: TurnNotice): string {
    if (notice === "disconnected") return "picky-agentd disconnected";
    if (notice === "voiceNotDelivered") return "I captured that, but the local agent client is not ready yet.";
    return this.text(NOTICE_TEXTS[notice]);
  }

  private activityCleared(): void {
    this.state = { ...this.state, hasLiveActivity: false };
    this.options.clearActivity?.();
  }

  // Keys.

  private keyChanged(event: KeyEvent): void {
    switch (event.type) {
      case "talkDown":
        return this.follow(routePress(this.route, this.options.meeting?.conversation ?? "none"), () => this.press());
      case "talkUp":
        return this.follow(routeRelease(this.route), () => this.release());
      case "talkReset":
        // Picky's own side: a press that was under way ends as if the key went up.
        this.follow(routeReset(this.route), () => {});
        if (this.state.isKeyHeld) this.release();
        return;
      case "quickInput":
      case "focusPickle":
        // Voice and typing share the way to the agent, and a panel would take the focus in the middle of a sentence.
        if (event.type === "quickInput" && (this.state.isKeyHeld || this.dictation.phase !== "idle" || !this.isReady)) return;
        return this.options.gesture?.(event);
    }
  }

  /** The user records a new shortcut in Settings: pressing the old one must do nothing. A key that is down counts as let go. */
  pauseKeys(isPaused: boolean): void {
    this.options.ports.keys.setPaused(isPaused);
    if (isPaused) this.keyChanged({ type: "talkReset" });
  }

  /** `picky ptt press` or `release`, or a button of a device. A bounced one does nothing. */
  control(action: "press" | "release"): void {
    const isHeld = this.state.isKeyHeld || this.route !== undefined;
    if (isHeld === (action === "press")) return;
    this.keyChanged({ type: action === "press" ? "talkDown" : "talkUp", at: this.options.clock.now() });
  }

  private follow({ route, effects }: RouteTransition, main: () => void): void {
    this.route = route;
    const { meeting } = this.options;
    for (const effect of effects) {
      if (effect.type === "main") main();
      else if (effect.type === "stopMainSpeech") this.apply({ type: "speechTaken" });
      else if (effect.type === "meetingKey") meeting?.talkKey(effect.isDown);
      else meeting?.holdListening(effect.isHeld);
    }
  }

  private get isReady(): boolean {
    return this.options.isReady?.() ?? true;
  }

  private press(): void {
    if (!this.isReady) return;
    const isBusy = this.dictation.phase !== "idle" || this.runner.isQuickInputSending;
    const inputID = this.makeID();
    if (isBusy) return this.apply({ type: "voicePressed", inputID, isQuickInputSending: this.runner.isQuickInputSending });
    this.options.voiceStarted?.();
    this.runner.beginContext();
    const target = this.armedTarget();
    if (target) this.options.pickles.warm(target.sessionID);
    this.visibility.hold("activeVoiceInput", true);
    this.apply({ type: "voicePressed", inputID, target });
  }

  private release(): void {
    this.apply({ type: "voiceReleased" });
    this.visibility.hold("activeVoiceInput", false);
  }

  private armedTarget(): ArmedTarget | undefined {
    const target = this.options.pickles.target();
    if (!target || target.sessionId.trim() === "") return undefined;
    return { sessionID: target.sessionId.trim(), isSticky: target.sticky, revision: target.revision, mode: this.options.settings().armedPickleDispatchMode };
  }

  private dictationListener(): DictationListener {
    const { composer } = this.options;
    return {
      phaseChanged: (phase, source) => {
        const isComposer = source === "composer";
        if (isComposer) composer?.phaseChanged(phase);
        this.apply({ type: "dictationChanged", phase: isComposer ? "idle" : phase, isComposerListening: isComposer && phase !== "idle" });
      },
      transcript: (inputID, text, source) => {
        if (source === "composer") composer?.transcript(inputID, text, source);
        else this.apply({ type: "transcriptRecognized", text });
      },
      failed: (inputID, message, source) => {
        if (source === "composer") return composer?.failed(inputID, message, source);
        this.runner.cancelContext(inputID);
        this.apply({ type: "voiceInputFailed", inputID, message });
      },
      discarded: (inputID, source) => {
        if (source === "composer") return composer?.discarded(inputID, source);
        this.runner.cancelContext(inputID);
        this.apply({ type: "voiceInputFailed", inputID });
      },
    };
  }

  // The Host.

  receive(frame: HostFrame): void {
    if (frame.type === "sessionProjectionRemoved") return this.sessionsRemoved([String(frame.sessionId)]);
    if (frame.type === "pushToTalkControlRequested") {
      this.control(frame.action === "press" ? "press" : "release");
      return this.options.host.tell({ type: "completePushToTalkControlRequest", requestId: frame.requestId });
    }
    if (frame.type === "externalEntryRequested") return void this.captureExternal(frame);
    // A turn that a phone or a messenger started leaves this desktop alone: no bubble, no speech, no drawing, and none of the
    // drawings here is taken away. An event about a drawing names its turn inside, or not at all; the mark is on every one.
    if (isOfRemoteTurn(frame)) return this.noteRemote(frame);
    const input = turnInputOf(frame, { ...this.options, styles: (request) => this.looks.styles(request) });
    if (input) this.apply(input);
    this.drawingsArrived(input);
    if (input?.type === "mainTurnSettled" || (input?.type === "quickReply" && frame.isFinal !== false)) this.guide.turnSettled(input.contextID);
  }

  /** Colors go with the drawings; what lies under a translation is read once they are accepted. */
  private drawingsArrived(input: TurnInput | undefined): void {
    if (input?.type === "overlayRequested" && input.event?.type === "agentAnnotationsRequested") {
      if (input.event.mode === "clear") this.looks.clear();
      else if (this.isNewest(input.contextID)) this.looks.sample(input.event.annotations);
    } else if (input?.type === "segmentPrepared" && input.visual.type === "annotations") {
      this.guide.willShow(input.identity.contextId, input.visual.annotations);
      if (this.isNewest(input.identity.contextId)) this.looks.sample(input.visual.annotations);
    }
  }

  private isNewest(contextID: string | undefined): boolean {
    return contextID === this.state.overlayContextID && !(contextID !== undefined && this.state.interaction.dismissedReplyContextIDs.includes(contextID));
  }

  private noteRequest(contextID: string | undefined): void {
    const packet = this.contexts.get(contextID)?.packet;
    // A guide's own request for the next step is not what the user asked for.
    if (packet && packet.displayTranscript === undefined) this.goal = packet.transcript;
  }

  // The guide.

  private makeGuide(): GuideMode {
    const { ports, clock, log, host, overlayChanged } = this.options;
    return new GuideMode({
      pointer: ports.pointer,
      screen: ports.context,
      clock,
      log,
      goal: () => this.goal,
      display: () => this.contexts.screen(this.state.overlayContextID)?.displayID,
      isDeviceBusy: () => this.mascot.hold !== undefined,
      clearDrawings: () => this.clearDrawings(),
      stepDone: () => this.apply({ type: "interaction", event: { type: "guideStepCompleted" } }),
      capture: async (instruction, { stepNumber }) => {
        // The user started the guide for its screenshots, so "only when drawn on" does not apply.
        const packet = await this.context.takeNow(this.makeID(), "text", instruction, { ignoresInkLimit: true });
        const shown = packet && { ...packet, displayTranscript: this.text("guide.followUp.displayTranscript", stepNumber) };
        if (shown) this.contexts.changed(shown);
        return shown;
      },
      submit: async (packet) => {
        this.externalSubmitted("submitMain", packet.transcript ?? "", packet, "guide");
        const failed = (message: string): void => this.apply({ type: "agentFailed", message });
        await host.submit({ type: "routeTask", context: packet }, failed).catch((error: unknown) => {
          failed(errorMessage(error));
          throw error;
        });
      },
      stopTurn: () => this.stopTurn(),
      changed: overlayChanged,
    });
  }

  /** Done on the guide's pill. */
  confirmGuideStep(): void {
    this.guide.confirmDone();
  }

  stopGuide(): void {
    this.guide.stop();
  }

  private clearDrawings(): void {
    this.looks.clear();
    this.apply({ type: "overlayRequested", event: { type: "agentAnnotationsRequested", mode: "clear", annotations: [] } });
  }

  /** The turn is named once as somebody else's, for what still comes of it without the mark. */
  private noteRemote({ contextId }: HostFrame): void {
    if (typeof contextId !== "string" || this.remote.has(contextId)) return;
    this.remote.add(contextId);
    this.apply({ type: "remoteSubmitted", context: { id: contextId, hasScreenshots: false } });
  }

  /** `picky submit` and `picky pickle-create` see what the user sees. The daemon goes on without it when this fails. */
  private async captureExternal({ requestId, kind, text }: HostFrame): Promise<void> {
    const { host } = this.options;
    const words = typeof text === "string" ? text : "";
    try {
      const packet = await this.context.takeNow(`external-${String(requestId)}`, "cli", words);
      if (!packet) throw new Error("The voice was turned off meanwhile.");
      this.externalSubmitted(kind === "createPickle" ? "createPickle" : "submitMain", words, packet);
      host.tell({ type: "completeExternalEntryRequest", requestId, context: packet });
    } catch (error) {
      host.tell({ type: "completeExternalEntryRequest", requestId, errorMessage: errorMessage(error) || "The screen could not be captured." });
    }
  }

  connectionChanged(isConnected: boolean): void {
    if (this.isConnected === isConnected) return;
    this.isConnected = isConnected;
    if (!isConnected) return this.apply({ type: "disconnected" });
    this.apply({ type: "summaryChanged", text: "picky-agentd connected" });
    this.tellSpeechSetting();
  }

  /** For every change of a Pickle that the session fold applied. The first ending of a run releases a cursor that waits for it. */
  sessionChanged({ id, title, status, lastSummary = "" }: SessionPresence): void {
    const before = this.statuses.get(id);
    this.statuses.set(id, status);
    if (ENDED.has(status) && !(before !== undefined && ENDED.has(before))) this.apply({ type: "sessionEnded", sessionID: id });
    const summary = lastSummary === "" ? `${title} · ${this.text(STATUS_TEXTS[status])}` : lastSummary;
    if (this.summaries.get(id) === summary) return;
    // What a Pickle said before this client knew it is no news.
    const isNews = this.summaries.has(id);
    this.summaries.set(id, summary);
    if (isNews) this.apply({ type: "summaryChanged", text: summary });
  }

  sessionsRemoved(sessionIds: readonly string[]): void {
    for (const id of sessionIds) {
      this.statuses.delete(id);
      this.summaries.delete(id);
    }
    if (sessionIds.length > 0) this.apply({ type: "sessionsRemoved", sessionIDs: sessionIds });
  }

  // Settings.

  /** The settings topic changed. Only a changed voice setting interrupts what is being said or heard. */
  settingsChanged(): void {
    const before = this.applied;
    this.applied = this.options.settings();
    this.showCursorPreference();
    if (!voiceSettingsChanged(before, this.applied)) return;
    this.dictation.cancel();
    this.voice.stop();
    this.voice = this.makeVoice();
    this.apply({ type: "speechSettingsChanged", speech: this.speechSettings() });
    if (before.ttsEnabled !== this.applied.ttsEnabled) this.tellSpeechSetting();
  }

  private tellSpeechSetting(): void {
    if (this.isConnected) this.options.host.tell({ type: "setMainAgentTTSEnabled", enabled: this.applied.ttsEnabled });
  }

  private showCursorPreference(): void {
    const isShown = this.applied.cursor.showPiCursor;
    if (this.isRunning && isShown) this.visibility.hold("cursorPreferenceEnabled", true);
    // Turned off, it leaves at once, whatever held it.
    else if (this.visibility.holds("cursorPreferenceEnabled")) this.visibility.clear();
  }

  private speechSettings(): SpeechSettings {
    const { ttsEnabled, ttsProvider } = this.applied;
    return { isEnabled: ttsEnabled, isIncremental: this.voice.isIncremental, isSystemVoice: ttsProvider === "local" || ttsProvider === "groq" };
  }

  private makeVoice(): SpeechVoice {
    const { makeVoice, secrets, environment, ports, edgeEndpoint, clock, log } = this.options;
    if (makeVoice) return makeVoice(this.applied);
    return makeSpeechVoice(this.applied, { secrets, environment, player: this.player, systemVoice: ports.systemVoice, edgeEndpoint, clock, log });
  }

  private makeTranscriber(): Transcriber {
    const { makeTranscriber: make, secrets, environment, ports, clock, log, language, onGroqAudio } = this.options;
    if (make) return make(this.applied);
    return makeTranscriber(this.applied, ports.recognizer, { secrets, environment, clock, log, language, onGroqAudio });
  }

  // Requests that were not spoken here.

  /** The Quick Input opened: an armed Pickle gets ready. */
  quickInputOpened(): void {
    const target = this.armedTarget();
    if (target) this.options.pickles.warm(target.sessionID);
  }

  /** A typed request for the main agent, or from Quick Input for the Pickle that was armed when it was sent. */
  submitText(text: string, options: { readonly isQuickInput: boolean; readonly sessionId?: string; readonly replyTo?: PickyReplyReference; readonly inputId?: string }): Promise<SubmitOutcome> {
    const message = text.trim();
    if (message === "" || !this.isReady) return Promise.resolve({ isDelivered: false });
    const { isQuickInput, sessionId, replyTo, inputId: id = this.makeID() } = options;
    const outcome = this.runner.expectText(id, { text: message, isQuickInput, replyTo });
    if (isQuickInput && sessionId !== undefined) this.apply({ type: "pickleTextSubmitted", token: id, sessionID: sessionId });
    else {
      this.options.typed?.began(id);
      this.apply({ type: "textSubmitted", inputID: id, text: message, isQuickInput });
    }
    return outcome;
  }

  /** `picky submit` with the desktop as its context. One that creates a Pickle leaves the cursor alone: its work shows in the dock. */
  externalSubmitted(kind: "submitMain" | "createPickle", text: string, context: PickyContextPacket, from: "cli" | "guide" = "cli"): void {
    if (kind === "submitMain") this.apply({ type: "externalSubmitted", inputID: this.makeID(), text, context: capturedContext(context), from });
  }

  /** A request from the phone or Telegram. Its reply neither speaks nor shows here. */
  remoteSubmitted(context: PickyContextPacket): void {
    this.apply({ type: "remoteSubmitted", context: capturedContext(context) });
  }

  // The user's controls and the overlay page.

  /** The pill or Escape. What is said stops now; the turn ends when the daemon agrees. */
  stopTurn(): void {
    this.guide.turnCancelled();
    this.deviceRun?.stop();
    this.apply({ type: "stopRequested" });
  }

  /** A run started, went on to another step, or ended (undefined). The end of a turn does not end it. */
  deviceRunChanged(run: DeviceRun | undefined): void {
    this.deviceRun = run;
    this.options.overlayChanged();
  }

  /** Something Picky says by itself, such as an alarm's message. It interrupts neither a reply nor the user: then it is not said. */
  announce(text: string): void {
    const { cursor } = this.view;
    if (cursor === "idle" && this.state.waitingSince === undefined && !this.state.isKeyHeld && this.dictation.phase === "idle") this.apply({ type: "announced", text });
  }

  /** Closes the reply and lets its work go on. */
  dismissReply(): void {
    this.apply({ type: "replyDismissed" });
  }

  /** The close button beside drawings that stayed after their reply. */
  dismissDrawings(): void {
    if (this.view.projection.showsAgentAnnotationDismissControl) this.apply({ type: "interaction", event: { type: "agentAnnotationsRequested", mode: "clear", annotations: [] } });
  }

  /** A virtual meeting starts to use the loudspeaker. Picky's turn goes on in silence. */
  yieldSpeech(): void {
    this.apply({ type: "speechTaken" });
  }

  /** The main conversation was started anew. */
  conversationReset(): void {
    this.apply({ type: "conversationReset" });
  }

  pointerParked(pointerID: string): void {
    // One that a device control run holds stays where it landed.
    if (this.mascot.hold?.pointerID === pointerID) return this.mascot.arrived(pointerID);
    this.apply({ type: "pointerParked", pointerID });
  }

  pointerReturned(pointerID: string): void {
    this.apply({ type: "pointerReturned", pointerID });
  }
}
