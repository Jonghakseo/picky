/**
 * A guide, running: the steps of `../interaction/guide-session.ts` between the user's mouse, the pill, and the main agent
 * (`PickyGuideSessionController`, `PickyGuideModeCoordinator`). It asks the main agent for the next step when one is done, and never
 * does anything on the desktop itself.
 */
import type { PickyContextPacket } from "@src/protocol";
import type { SceneFingerprint } from "../interaction/annotation-scene-policy";
import { evaluateScene, sceneFingerprint } from "../interaction/annotation-scene-policy";
import { GUIDE_SETTLE_SAMPLE_SECONDS, INITIAL_GUIDE_SETTLE_STATE, observeGuideSettle } from "../interaction/guide-screen-settle";
import type { GuideInput, GuidePill, GuideState, GuideStepCompletion } from "../interaction/guide-session";
import { firstGuideTarget, guideFollowUpInstruction, guidePillOf, INITIAL_GUIDE_STATE, leavesDrawing, nextGuideWakeup, reduceGuide, watchedGuideTarget } from "../interaction/guide-session";
import type { AgentAnnotation } from "../interaction/interaction-state";
import type { Log } from "../log";
import { errorMessage } from "../log";
import type { Clock, ContextPort, PointerPort, StopListening } from "./ports";

/** Before the next capture when the screen cannot be watched. */
const FIXED_WAIT_SECONDS = 2;
/** The sum of two times can come out just above the moment it stands for; without a pause the same tick would come again and again. */
const LEAST_WAKEUP_SECONDS = 0.001;
/** After an answer without a ring: one that waits for a sentence to end may still come. */
const NO_TARGET_GRACE_SECONDS = 2;

export interface GuideModeOptions {
  readonly pointer?: PointerPort;
  readonly screen: ContextPort;
  readonly clock: Clock;
  readonly log: Log;
  /** What the user asked for in the newest request of their own. */
  readonly goal: () => string | undefined;
  /** The display of the newest request's pointer. */
  readonly display: () => string | undefined;
  /** Never two at once on the user's screen. */
  readonly isDeviceBusy: () => boolean;
  readonly clearDrawings: () => void;
  /** Takes the finished step's bubble and voice down. */
  readonly stepDone: () => void;
  readonly capture: (instruction: string, displayText: { readonly stepNumber: number }) => Promise<PickyContextPacket | undefined>;
  readonly submit: (packet: PickyContextPacket) => Promise<void>;
  /** The guide ended while the model was still looking for the next step. */
  readonly stopTurn: () => void;
  readonly changed: () => void;
}

export class GuideMode {
  private state: GuideState = INITIAL_GUIDE_STATE;
  private seen: readonly AgentAnnotation[] = [];
  private stopPresses?: StopListening;
  private stopMoves?: StopListening;
  private cancelWakeup?: () => void;
  private cancelGrace?: () => void;
  private followUp?: AbortController;
  private followUpContextID?: string;
  private hasNextTarget = false;
  private pillDisplay?: string;

  constructor(private readonly options: GuideModeOptions) {}

  get isActive(): boolean {
    return this.state.phase.type !== "inactive";
  }

  /** On the display where the pointer was when the guide last changed; it does not chase the pointer. */
  pill(displayID: string): GuidePill | undefined {
    return displayID === this.pillDisplay ? guidePillOf(this.state) : undefined;
  }

  /** The drawings on screen. */
  observe(annotations: readonly AgentAnnotation[]): void {
    if (annotations === this.seen) return;
    this.seen = annotations;
    const target = firstGuideTarget(annotations);
    if (!this.isActive && (!target || this.options.isDeviceBusy())) return;
    this.dispatch({ type: "visibleTargetsChanged", targets: target ? [target] : [], ...(this.isActive ? {} : { goal: this.options.goal() }) });
  }

  confirmDone(): void {
    this.dispatch({ type: "userConfirmedDone" });
  }

  stop(): void {
    const isModelAsked = this.state.phase.type === "awaitingModel";
    this.dispatch({ type: "userStopped" });
    // Its late answer would start the guide again that the user just ended.
    if (isModelAsked) this.options.stopTurn();
  }

  turnCancelled(): void {
    this.dispatch({ type: "mainCancelled" });
  }

  /** The answer to the last step brings a ring, maybe only after some sentences. */
  willShow(contextID: string, annotations: readonly AgentAnnotation[]): void {
    if (contextID === this.followUpContextID && firstGuideTarget(annotations)) this.hasNextTarget = true;
  }

  /** The model has said all it had to say. */
  turnSettled(contextID: string): void {
    if (contextID !== this.followUpContextID || this.hasNextTarget) return;
    this.cancelGrace?.();
    this.cancelGrace = this.options.clock.after(NO_TARGET_GRACE_SECONDS, () => {
      if (!this.hasNextTarget) this.dispatch({ type: "modelAnsweredWithoutTarget" });
    });
  }

  /** Nothing is shown any more: ends without a word. */
  reset(): void {
    this.state = INITIAL_GUIDE_STATE;
    this.forgetFollowUp();
    this.follow();
  }

  private dispatch(input: GuideInput): void {
    const { state, output } = reduceGuide(this.state, input, this.options.clock.now());
    const isNew = state !== this.state;
    this.state = state;
    if (isNew && input.type !== "pointerMoved") this.pillDisplay = this.pointerDisplay();
    this.follow();
    if (output.type === "stepCompleted") this.finish(output.completion);
    else if (output.type === "ended") {
      this.forgetFollowUp();
      if (leavesDrawing(output.reason)) this.options.clearDrawings();
    }
  }

  private pointerDisplay(): string | undefined {
    const { all, pointer } = this.options.screen.displays();
    const isOn = ({ frame }: (typeof all)[number]): boolean => pointer !== undefined && pointer.x >= frame.x && pointer.x < frame.x + frame.width && pointer.y >= frame.y && pointer.y < frame.y + frame.height;
    return (all.find(isOn) ?? all[0])?.id;
  }

  /** Watches the mouse only while a step waits for it. */
  private follow(): void {
    const { pointer, clock, screen, changed } = this.options;
    const kind = watchedGuideTarget(this.state)?.kind;
    if (kind === "click") this.stopPresses ??= pointer?.onPress((point) => this.dispatch({ type: "leftMouseDown", point }));
    else {
      this.stopPresses?.();
      this.stopPresses = undefined;
    }
    if (kind === "hover") {
      const moved = (point: { x: number; y: number }): void => { ({ state: this.state } = reduceGuide(this.state, { type: "pointerMoved", point }, clock.now())); };
      this.stopMoves ??= pointer?.onMove((point) => {
        moved(point);
        this.wakeLater();
      });
      // It may rest there already.
      const { pointer: at } = screen.displays();
      if (at && pointer) moved(at);
    } else {
      this.stopMoves?.();
      this.stopMoves = undefined;
    }
    this.wakeLater();
    changed();
  }

  private wakeLater(): void {
    this.cancelWakeup?.();
    const { clock } = this.options;
    const at = nextGuideWakeup(this.state);
    this.cancelWakeup = at === undefined ? undefined : clock.after(Math.max(LEAST_WAKEUP_SECONDS, at - clock.now()), () => this.dispatch({ type: "tick" }));
  }

  private forgetFollowUp(): void {
    this.followUp?.abort();
    this.followUp = undefined;
    this.cancelGrace?.();
    this.cancelGrace = undefined;
    this.followUpContextID = undefined;
    this.hasNextTarget = false;
  }

  private finish(completion: GuideStepCompletion): void {
    this.forgetFollowUp();
    this.options.clearDrawings();
    this.options.stepDone();
    const control = new AbortController();
    this.followUp = control;
    void this.askForNext(completion, control.signal).catch((error: unknown) => {
      this.options.log("guide follow-up failed", { error: errorMessage(error) });
      if (!control.signal.aborted) this.reset();
    });
  }

  private async askForNext(completion: GuideStepCompletion, signal: AbortSignal): Promise<void> {
    await this.screenSettled(signal);
    if (signal.aborted) return;
    const packet = await this.options.capture(guideFollowUpInstruction(completion), completion);
    if (!packet || signal.aborted) return;
    this.followUpContextID = packet.id;
    this.hasNextTarget = false;
    await this.options.submit(packet);
  }

  /** Until the click has had its effect and the screen is still. */
  private async screenSettled(signal: AbortSignal): Promise<void> {
    const { screen, clock, log } = this.options;
    const display = this.options.display();
    const start = clock.now();
    const wait = (seconds: number): Promise<void> => new Promise((resolve) => {
      const cancel = clock.after(Math.max(0, seconds), resolve);
      signal.addEventListener("abort", () => { cancel(); resolve(); }, { once: true });
    });
    try {
      if (!screen.scene || display === undefined) return await wait(FIXED_WAIT_SECONDS);
      const look = async (): Promise<SceneFingerprint> => {
        const { width, height, luminance } = await screen.scene!(display, signal);
        const picture = sceneFingerprint(width, height, luminance);
        if (!picture) throw new Error("the picture of the screen is broken");
        return picture;
      };
      const baseline = await look();
      const since = (before: SceneFingerprint, now: SceneFingerprint) => evaluateScene(before, now, []).observation.metrics;
      let [previous, state] = [baseline, INITIAL_GUIDE_SETTLE_STATE];
      while (!signal.aborted) {
        await wait(GUIDE_SETTLE_SAMPLE_SECONDS);
        const now = await look();
        const seen = observeGuideSettle(state, { elapsed: clock.now() - start, fromBaseline: since(baseline, now), fromPrevious: since(previous, now) });
        if (seen.isSettled) return;
        [previous, state] = [now, seen.state];
      }
    } catch (error) {
      log("the screen after a guide step was not watched", { error: errorMessage(error) });
      await wait(FIXED_WAIT_SECONDS - (clock.now() - start));
    }
  }
}
