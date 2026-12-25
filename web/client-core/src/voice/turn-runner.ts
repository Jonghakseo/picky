/** Carries out the effects of the composed turn and reports what came of them. Every answer names the input it belongs to, so a late one is harmless. */
import type { PickyContextPacket } from "@src/protocol";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import type { PointerTarget } from "../interaction/interaction-state";
import type { ArmedTarget, TurnContext, TurnEffect, TurnInput } from "../interaction/turn-state";
import type { TypedRequests } from "../fold/onboarding";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { ContextCapture, ScreenChoice } from "./context-capture";
import type { Dictation } from "./dictation";
import type { OverlayVisibility } from "./overlay-visibility";
import type { Clock } from "./ports";
import { ScreensProblem } from "./ports";
import type { SpeechVoice } from "./speech-voice";
import type { SubmitOutcome, VoiceObserver } from "./turn-runtime";
import type { VoiceHost } from "./voice-host";
import type { VoiceTextKey } from "./voice-text";

/** The turn looks at the id and at whether screens went along; the packet travels through it untouched. */
interface CapturedContext extends TurnContext {
  readonly packet: PickyContextPacket;
}

export function capturedContext(packet: PickyContextPacket): CapturedContext {
  return { id: packet.id, hasScreenshots: packet.screenshots.length > 0, packet };
}

function packetOf(context: TurnContext): PickyContextPacket {
  return (context as CapturedContext).packet;
}

export interface TurnRunnerOptions {
  readonly apply: (input: TurnInput) => void;
  readonly dictation: Pick<Dictation, "start" | "stop">;
  readonly context: ContextCapture;
  readonly voice: () => SpeechVoice;
  readonly visibility: OverlayVisibility;
  readonly host: VoiceHost;
  readonly clock: Clock;
  readonly log: Log;
  readonly disarm: (sessionId: string, revision?: number) => void;
  readonly text: (key: VoiceTextKey, ...args: readonly (string | number)[]) => string;
  readonly takeScreenChoice: () => ScreenChoice;
  readonly clearActivity: () => void;
  /** The voice took a sentence of a reply. Picky's own words belong to no request. */
  readonly replyStarted: (contextID: string) => void;
  readonly observer?: VoiceObserver;
  readonly armedMode: () => ArmedTarget["mode"];
  readonly makeID: () => string;
  readonly typed?: TypedRequests;
}

interface TypedRequest {
  readonly text: string;
  readonly isQuickInput: boolean;
  readonly replyTo?: PickyReplyReference;
  readonly mode: ArmedTarget["mode"];
  readonly choice: ScreenChoice;
  readonly resolve: (outcome: SubmitOutcome) => void;
}

type EffectOf<Type extends TurnEffect["type"]> = Extract<TurnEffect, { type: Type }>;
type Runners = { readonly [Type in TurnEffect["type"]]: (effect: EffectOf<Type>) => void };

const DELIVERED_TEXTS = { steer: "directMessage.steerDelivered", followUp: "directMessage.followUpDelivered" } as const;

export class TurnRunner {
  pointer?: PointerTarget;
  private readonly timers = new Set<() => void>();
  private readonly typed = new Map<string, TypedRequest>();
  private readonly runners: Runners;

  constructor(private readonly options: TurnRunnerOptions) {
    this.runners = this.makeRunners();
  }

  run<Type extends TurnEffect["type"]>(effect: EffectOf<Type>): void {
    (this.runners[effect.type] as (effect: EffectOf<Type>) => void)(effect);
  }

  stop(): void {
    for (const cancel of this.timers) cancel();
    this.timers.clear();
    this.options.context.cancelAll();
    for (const token of [...this.typed.keys()]) this.finishText(token, { isDelivered: false });
    this.pointer = undefined;
  }

  get isSending(): boolean {
    return this.typed.size > 0;
  }

  get isQuickInputSending(): boolean {
    return [...this.typed.values()].some(({ isQuickInput }) => isQuickInput);
  }

  beginContext(): void {
    this.options.context.begin();
  }

  cancelContext(inputID: string): void {
    this.options.context.cancel(inputID);
  }

  /** The outcome of the typed request that is about to be submitted under `id`. The screens to send are chosen now. */
  expectText(id: string, request: Pick<TypedRequest, "text" | "isQuickInput" | "replyTo">): Promise<SubmitOutcome> {
    const { armedMode, takeScreenChoice } = this.options;
    return new Promise((resolve) => {
      this.typed.set(id, { ...request, mode: armedMode(), choice: request.isQuickInput ? takeScreenChoice() : {}, resolve });
    });
  }

  private finishText(id: string, outcome: SubmitOutcome): void {
    const request = this.typed.get(id);
    this.typed.delete(id);
    if (outcome.isDelivered) this.options.typed?.accepted(id);
    else this.options.typed?.failed(id, outcome.message ?? "");
    request?.resolve(outcome);
  }

  private makeRunners(): Runners {
    const { apply, dictation, context, voice, visibility, host, disarm, takeScreenChoice, clearActivity, replyStarted, observer, log } = this.options;
    return {
      startDictation: ({ inputID }) => dictation.start(inputID, "shortcut"),
      stopDictation: () => dictation.stop("shortcut"),
      freezeVoiceContext: ({ inputID }) => context.release(inputID, "voice", takeScreenChoice()),
      captureVoiceContext: (effect) => void this.captureVoice(effect),
      submitVoice: ({ inputID, context: captured }) => this.deliverVoice(inputID, captured, { type: "routeTask", context: packetOf(captured) }, this.options.makeID()),
      submitVoiceToPickle: ({ inputID, sessionID, mode, canDraw, transcript, context: captured }) =>
        this.deliverVoice(inputID, captured, { type: mode, context: { ...packetOf(captured), source: "voice-follow-up" }, sessionId: sessionID, text: transcript, visualDslEnabled: canDraw }, sessionID),
      captureTextContext: (effect) => void this.captureText(effect),
      submitText: (effect) => void this.submitText(effect),
      textFinished: ({ inputID, isDelivered, message }) => this.finishText(inputID, message === undefined ? { isDelivered } : { isDelivered, message }),
      capturePickleTextContext: ({ token }) => void this.capturePickleText(token),
      submitPickleText: (effect) => void this.submitPickleText(effect),
      pickleTextFinished: ({ token, isDelivered, message }) => this.finishText(token, isDelivered || message === undefined ? { isDelivered } : { isDelivered, message }),
      disarmTarget: ({ sessionID, revision }) => disarm(sessionID, revision),
      abortTurn: ({ token, sessionID }) => {
        const aborts = [host.ask({ type: "abortMainAgent" }), ...(sessionID === undefined ? [] : [host.ask({ type: "abort", sessionId: sessionID })])];
        Promise.all(aborts).then(
          () => {
            this.options.typed?.stopped();
            apply({ type: "stopAnswered", token, isAccepted: true });
          },
          (error: unknown) => {
            log("stop refused", { error: errorMessage(error) });
            apply({ type: "stopAnswered", token, isAccepted: false });
          },
        );
      },
      clearActivity,
      speak: ({ speechID, text, contextID }) => {
        const speaker = voice();
        speaker.setReply(contextID);
        const isAccepted = speaker.speak(text, {
          synthesized: (service) => observer?.speech("synthesisFinished", service, { speechID, contextID }),
          started: (service) => {
            log("speechHeard", { provider: service });
            observer?.speech("audioStarted", service, { speechID, contextID });
          },
          over: (isSaid) => apply({ type: "speechEnded", speechID, didFinish: isSaid }),
        });
        if (isAccepted && contextID !== undefined) replyStarted(contextID);
        apply(isAccepted ? { type: "speechStarted", speechID } : { type: "speechEnded", speechID, didFinish: false });
      },
      prefetchSpeech: ({ text }) => voice().prefetch(text),
      stopSpeaking: () => voice().stop(),
      warmSpeech: () => voice().warm(),
      startTimer: ({ timer, delay }) => {
        const cancel = this.options.clock.after(delay, () => {
          this.timers.delete(cancel);
          apply({ type: "timerFired", timer });
        });
        this.timers.add(cancel);
      },
      startPointer: ({ target }) => {
        this.pointer = target;
        visibility.hold("activePointerAnimation", true);
      },
      changePointer: ({ pointerID, returnsToCursor, parksAtTarget }) => {
        const { pointer } = this;
        if (pointer?.id === pointerID) this.pointer = { ...pointer, returnsToCursor: returnsToCursor ?? pointer.returnsToCursor, parksAtTarget: parksAtTarget ?? pointer.parksAtTarget };
      },
      clearPointer: () => {
        this.pointer = undefined;
        visibility.hold("activePointerAnimation", false);
      },
      offerTransientHide: () => visibility.offerHide(),
    };
  }

  /** A cause that Picky can name in its own words. */
  private captureProblem(error: unknown): string | undefined {
    return error instanceof ScreensProblem ? this.options.text(`error.screenCapture.${error.code}`) : undefined;
  }

  private async captureVoice({ inputID, transcript }: EffectOf<"captureVoiceContext">): Promise<void> {
    const { apply, context, text, log } = this.options;
    try {
      const packet = await context.take(inputID, "voice", transcript);
      if (packet) apply({ type: "voiceContextCaptured", inputID, context: capturedContext(packet) });
      else apply({ type: "voiceContextDropped", inputID });
    } catch (error) {
      log("context capture failed", { error: errorMessage(error) });
      apply({ type: "voiceContextFailed", inputID, message: this.captureProblem(error) ?? text("error.directMessage.contextEmpty") });
    }
  }

  private deliverVoice(inputID: string, { id: contextID }: TurnContext, command: Parameters<VoiceHost["submit"]>[0], sessionID: string): void {
    const { apply, host } = this.options;
    host.submit(command, (message) => apply({ type: "agentFailed", message })).then(
      (message) => apply({ type: "voiceDelivered", inputID, contextID, sessionID, message }),
      (error: unknown) => apply({ type: "voiceDeliveryFailed", inputID, message: errorMessage(error) }),
    );
  }

  private async captureText({ inputID, text }: EffectOf<"captureTextContext">): Promise<void> {
    const { apply, context, text: say } = this.options;
    const request = this.typed.get(inputID);
    try {
      const packet = await context.takeNow(inputID, "text", text, request?.choice);
      if (!packet) throw new Error("Context capture returned no packet.");
      apply({ type: "textContextCaptured", inputID, context: capturedContext(request?.replyTo ? { ...packet, replyTo: request.replyTo } : packet) });
    } catch (error) {
      apply({ type: "textFailed", inputID, message: this.captureProblem(error) ?? say("error.directMessage.deliverFailed", errorMessage(error)) });
    }
  }

  private async submitText({ inputID, context }: EffectOf<"submitText">): Promise<void> {
    const { apply, host, text, typed } = this.options;
    typed?.captured(inputID, context.id);
    try {
      await host.submit({ type: "routeTask", context: packetOf(context) }, (message) => {
        typed?.failed(inputID, message);
        apply({ type: "agentFailed", message });
      });
      apply({ type: "textDelivered", inputID, contextID: context.id });
    } catch (error) {
      apply({ type: "textFailed", inputID, message: text("error.directMessage.deliverFailed", errorMessage(error)) });
    }
  }

  private async capturePickleText(token: string): Promise<void> {
    const { apply, context, text } = this.options;
    const request = this.typed.get(token);
    try {
      const packet = request && (await context.takeNow(token, "text-follow-up", request.text, request.choice));
      if (packet) apply({ type: "pickleTextContextCaptured", token, context: capturedContext(packet) });
      else this.failPickleText(token, text("error.directMessage.contextEmpty"));
    } catch (error) {
      this.failPickleText(token, this.captureProblem(error) ?? text("error.directMessage.sendFailed", errorMessage(error)));
    }
  }

  private async submitPickleText({ token, sessionID, canDraw, context }: EffectOf<"submitPickleText">): Promise<void> {
    const { apply, host, text } = this.options;
    const request = this.typed.get(token);
    if (!request) return;
    try {
      await host.ask({ type: request.mode, context: packetOf(context), sessionId: sessionID, text: request.text, visualDslEnabled: canDraw });
      apply({ type: "pickleTextFinished", token, message: text(DELIVERED_TEXTS[request.mode]), isDelivered: true });
    } catch (error) {
      this.failPickleText(token, text("error.directMessage.sendFailed", errorMessage(error)));
    }
  }

  private failPickleText(token: string, message: string): void {
    this.options.apply({ type: "pickleTextFinished", token, message, isDelivered: false });
  }
}
