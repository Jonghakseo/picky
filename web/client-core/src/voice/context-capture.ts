/**
 * The neutral context of a request: `PickyVoiceContextCapturePipeline`, `PickyVoiceContextCaptureCoordinator`, `PickyContextPacketAssembler` and
 * the inclusion rules. Screens, app, page and selection are taken at the key's release, while the words are still being recognized.
 */
import { randomUUID } from "node:crypto";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { PickyContextPacket } from "@src/protocol";
import type { Point } from "../interaction/geometry";
import { contains } from "../interaction/geometry";
import type { Log } from "../log";
import { MINIMUM_RECORDING_SECONDS } from "./dictation";
import type { CapturedScreen, Clock, ContextPort, DisplayInfo } from "./ports";

export type ContextSettings = Pick<AppSettings, "screenContextScope" | "screenshotQuality" | "attachScreenshotsOnlyWhenInked" | "mainAgentCwd">;

/** What the user drew for this request. The ink page collects it and knows how a mark lies on a screenshot (`PickyInkMarkMapper`). */
export interface InkCapture {
  readonly points: readonly Point[];
  marksOn(screen: CapturedScreen, screenID: string): PickyContextPacket["inkMarks"];
}

/** The user's choice for single displays, by display id. */
export type DisplayOverrides = ReadonlyMap<string, "included" | "excluded">;

export interface ScreenChoice {
  readonly ink?: InkCapture;
  readonly overrides?: DisplayOverrides;
  /** A turn the user started on purpose for its screenshot, such as a guide step, ignores "only when drawn on". */
  readonly ignoresInkLimit?: boolean;
}

export interface SelectionInput {
  readonly scope: ContextSettings["screenContextScope"];
  readonly onlyWhenInked: boolean;
  readonly displays: readonly DisplayInfo[];
  readonly pointer?: Point;
  readonly inkPoints: readonly Point[];
  readonly overrides?: DisplayOverrides;
}

/** The displays that are sent, fixed at this moment: one that is connected later stays out. */
export function selectedDisplays({ scope, onlyWhenInked, displays, pointer, inkPoints, overrides }: SelectionInput): string[] {
  const hasInk = ({ frame }: DisplayInfo): boolean => inkPoints.some((point) => contains(frame, point));
  const hasPointer = ({ frame }: DisplayInfo): boolean => pointer !== undefined && contains(frame, pointer);
  const pointed = displays.find(hasPointer);
  const focused = pointed ?? (displays.some(hasInk) ? undefined : displays[0]);
  return displays
    .filter((display) => {
      const override = overrides?.get(display.id);
      if (override !== undefined) return override === "included";
      const isInked = hasInk(display);
      return (scope === "allScreens" || display === focused || isInked) && (!onlyWhenInked || isInked);
    })
    .map(({ id }) => id);
}

const LONGER_SIDE: Readonly<Record<ContextSettings["screenshotQuality"], number>> = { standard: 1280, onePointFive: 1920, double: 2560 };

export interface ContextCaptureOptions {
  readonly port: ContextPort;
  readonly clock: Clock;
  readonly log: Log;
  readonly settings: () => ContextSettings;
  readonly makeContextID?: (inputID: string) => string;
  /** A context is about to be sent. `screens[i]` is where `packet.screenshots[i]` comes from. */
  readonly taken?: (packet: PickyContextPacket, screens: readonly CapturedScreen[]) => void;
}

interface Captured {
  readonly packet: PickyContextPacket;
  readonly screens: readonly CapturedScreen[];
}

type Source = PickyContextPacket["source"];

interface Prepared {
  readonly control: AbortController;
  readonly captured?: Promise<Captured>;
  readonly displayIDs: readonly string[];
  readonly choice: ScreenChoice;
}

export class ContextCapture {
  private readonly prepared = new Map<string, Prepared>();
  private startedAt?: number;

  constructor(private readonly options: ContextCaptureOptions) {}

  /** The user started to talk. What older inputs prepared is of no use any more. */
  begin(): void {
    this.cancelAll();
    this.startedAt = this.options.clock.now();
    this.options.port.warm();
  }

  /** The user stopped. A press too short to count takes no picture; should words come after all, `take` does. */
  release(inputID: string, source: Source, choice: ScreenChoice = {}): void {
    this.cancel(inputID);
    const { clock } = this.options;
    const isRecording = this.startedAt !== undefined && clock.now() - this.startedAt >= MINIMUM_RECORDING_SECONDS;
    this.startedAt = undefined;
    const control = new AbortController();
    const displayIDs = this.choose(choice);
    const captured = isRecording ? this.capture(inputID, source, displayIDs, choice, control.signal) : undefined;
    // Its failure is told to whoever takes it.
    captured?.catch(() => {});
    this.prepared.set(inputID, { control, captured, displayIDs, choice });
  }

  /** The context of a voice input with its words. Undefined when the input was called off meanwhile. */
  async take(inputID: string, source: Source, transcript: string): Promise<PickyContextPacket | undefined> {
    const prepared = this.prepared.get(inputID) ?? { control: new AbortController(), displayIDs: this.choose({}), choice: {} };
    this.prepared.set(inputID, prepared);
    const { control, displayIDs, choice } = prepared;
    const waitedSince = this.options.clock.now();
    try {
      const captured = await (prepared.captured ?? this.capture(inputID, source, displayIDs, choice, control.signal));
      this.options.log("contextJoined", { waitMs: Math.round((this.options.clock.now() - waitedSince) * 1000) });
      if (control.signal.aborted) return undefined;
      const packet = { ...captured.packet, transcript };
      this.options.taken?.(packet, captured.screens);
      return packet;
    } catch (error) {
      if (control.signal.aborted) return undefined;
      throw error;
    } finally {
      if (this.prepared.get(inputID) === prepared) this.prepared.delete(inputID);
    }
  }

  /** The context of a typed request, all at once. */
  takeNow(inputID: string, source: Source, transcript: string, choice: ScreenChoice = {}): Promise<PickyContextPacket | undefined> {
    this.cancel(inputID);
    this.prepared.set(inputID, { control: new AbortController(), displayIDs: this.choose(choice), choice });
    return this.take(inputID, source, transcript);
  }

  cancel(inputID: string): void {
    this.prepared.get(inputID)?.control.abort();
    this.prepared.delete(inputID);
  }

  cancelAll(): void {
    for (const inputID of [...this.prepared.keys()]) this.cancel(inputID);
    this.startedAt = undefined;
  }

  private choose({ ink, overrides, ignoresInkLimit }: ScreenChoice): string[] {
    const { screenContextScope: scope, attachScreenshotsOnlyWhenInked } = this.options.settings();
    const { all: displays, pointer } = this.options.port.displays();
    return selectedDisplays({ scope, onlyWhenInked: attachScreenshotsOnlyWhenInked && !ignoresInkLimit, displays, pointer, inkPoints: ink?.points ?? [], overrides });
  }

  private async capture(inputID: string, source: Source, displayIDs: readonly string[], { ink }: ScreenChoice, signal: AbortSignal): Promise<Captured> {
    const { port, clock, settings, makeContextID } = this.options;
    const { screenshotQuality, mainAgentCwd } = settings();
    const id = makeContextID?.(inputID) ?? `context-${randomUUID()}`;
    const capturedAt = clock.date().toISOString();
    const [screens, front] = await Promise.all([
      displayIDs.length === 0 ? [] : port.screens({ displayIDs, maximumDimension: LONGER_SIDE[screenshotQuality], contextID: id }, signal),
      port.front(signal),
    ]);
    const sent = screens.filter(({ displayID }) => displayIDs.includes(displayID)).map((screen, index) => ({ screen, screenId: `screen${index + 1}`, id: `shot-${index + 1}` }));
    const { warnings, selectedText, ...rest } = front;
    const selection = rest.browser?.selectedText ?? selectedText;
    const packet: PickyContextPacket = {
      id,
      source,
      capturedAt,
      ...rest,
      ...(selection === undefined ? {} : { selectedText: selection }),
      ...(mainAgentCwd === "" ? {} : { cwd: mainAgentCwd }),
      screenshots: sent.map(({ screen, screenId, id: shotID }) => ({ ...screen.image, id: shotID, screenId, bounds: screen.frame })),
      inkMarks: sent.flatMap(({ screen, screenId }) => ink?.marksOn(screen, screenId) ?? []),
      warnings: [...warnings],
    };
    return { packet, screens: sent.map(({ screen }) => screen) };
  }
}
