/**
 * What the voice needs from the computer. The Windows helper will answer these ports (roles `input`, `media`, `speech`, `control`);
 * until then only the fakes in `testing/` do. Each port names the Swift type it stands for. Points and rectangles are the machines'
 * (`../interaction/geometry.ts`): global, with y growing upward. Whoever implements a port converts once, at its edge.
 */
import type { PickyContextPacket } from "@src/protocol";
import type { ColorGrid } from "../interaction/annotation-palette";
import type { Point, Rect } from "../interaction/geometry";
import type { ScreenPixels } from "../interaction/replace-text-style";

export type StopListening = () => void;

/** `Date` and `Task.sleep`. Seconds that only go forward, and the date for what is stored. */
export interface Clock {
  now(): number;
  date(): Date;
  /** Runs once, later. Returns how to call it off. */
  after(seconds: number, run: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => performance.now() / 1000,
  date: () => new Date(),
  after: (seconds, run) => {
    const timer = setTimeout(run, seconds * 1000);
    return () => clearTimeout(timer);
  },
};

/** `GlobalPushToTalkShortcutMonitor` and `PickyShortcutEventArbiter` (role `input`). One gesture arrives as one event; the helper decides which. */
export interface KeyInputPort {
  onKey(listener: (event: KeyEvent) => void): StopListening;
  /** While the user records a new shortcut in Settings. */
  setPaused(isPaused: boolean): void;
}

export type KeyEvent =
  /** `at`: when the key moved, on `Clock.now`'s clock. */
  | { readonly type: "talkDown" | "talkUp" | "focusPickle"; readonly at: number }
  | { readonly type: "quickInput"; readonly at: number; readonly point: Point }
  /** The helper lost track of the talk key: the shortcut changed, or the hook was set again. */
  | { readonly type: "talkReset" };

/** `AVAudioEngine`'s input in `BuddyDictationManager` (role `media`). */
export interface CapturePort {
  /** Resolves when the microphone runs; rejects with a `CaptureProblem`. A device change while it runs is the helper's to survive. */
  open(listener: CaptureListener): Promise<Microphone>;
}

export interface CaptureListener {
  /** 16 kHz mono signed 16-bit little-endian, from the very first frame, in whole samples. */
  frames(pcm: Uint8Array): void;
  /** The recording broke off. No more frames come. */
  failed(problem: CaptureProblem): void;
}

export interface Microphone {
  /** Resolves after the last frame was handed over. */
  close(): Promise<void>;
}

export type CaptureProblemCode = "accessDenied" | "noDevice" | "deviceBusy" | "deviceLost" | "failed";

export class CaptureProblem extends Error {
  constructor(readonly code: CaptureProblemCode, message: string = code) {
    super(message);
    this.name = "CaptureProblem";
  }
}

export type AudioFormat = { readonly encoding: "pcm16"; readonly sampleRate: number } | { readonly encoding: "mp3" };

export type PlaybackEvent =
  /** The first sample was heard. `at` on `Clock.now`'s clock. */
  | { readonly type: "started"; readonly id: string; readonly at: number }
  | { readonly type: "position"; readonly id: string; readonly playedMs: number }
  /** Every sample was heard, after `end`. */
  | { readonly type: "drained"; readonly id: string }
  /** The sound was dropped before its end: by `stop`, or because the device went away. */
  | { readonly type: "cut"; readonly id: string; readonly playedMs: number }
  /** The output did not start, or could not read the audio. Nothing more of `id` is heard. */
  | { readonly type: "failed"; readonly id: string };

/** `PickyPCMStreamPlaying`, `AVAudioPlayer` and `PickyAudioOutputSilenceDetecting` (role `media`). It plays one sound at a time. */
export interface PlaybackPort {
  onEvent(listener: (event: PlaybackEvent) => void): StopListening;
  /** Opens sound `id`. It is heard as soon as data arrives. */
  start(id: string, format: AudioFormat): void;
  write(id: string, data: Uint8Array): void;
  /** No more data comes for `id`. */
  end(id: string): void;
  /** Silence at once; what waits is dropped. */
  stop(id: string): void;
  /** The output device says that it is muted. Volume zero is not muted. */
  readonly isMuted: boolean;
}

/** `PickyNSSpeechSynthesizing` (role `speech`). The system's voice as samples, which `PlaybackPort` plays like any other. */
export interface SystemVoicePort {
  /** In the voice the user chose in the system's settings. Rejects when the system has none that can say it. */
  synthesize(text: string, signal: AbortSignal): Promise<{ readonly pcm: Uint8Array; readonly sampleRate: number }>;
}

/** `SFSpeechRecognizer` in `AppleSpeechTranscriptionProvider` (role `speech`): an engine on this computer. */
export interface RecognizerPort {
  /** Rejects when it cannot run, for example because its model is not downloaded. */
  open(hints: readonly string[], listener: RecognizerListener): Promise<RecognizerStream>;
}

export interface RecognizerListener {
  /** The whole text so far; it replaces the one before. */
  partial(text: string): void;
  /** After `finish`. */
  final(text: string): void;
  failed(message: string): void;
}

export interface RecognizerStream {
  /** The frames of `CapturePort`. */
  write(pcm: Uint8Array): void;
  finish(): void;
  cancel(): void;
}

export interface DisplayInfo {
  readonly id: string;
  readonly frame: Rect;
}

export type PacketScreenshot = PickyContextPacket["screenshots"][number];

export interface CapturedScreen {
  readonly displayID: string;
  readonly frame: Rect;
  /** The stored image. Its id, screen id and bounds are given by the packet. */
  readonly image: Omit<PacketScreenshot, "id" | "screenId" | "bounds">;
  /** The same picture made `COLOR_GRID_SIDE` pixels long, for the color of what the agent draws on it. Without it strokes are blue. */
  readonly colors?: ColorGrid;
}

/** A part of one display, `rect` in the machines' points. */
export interface PixelsRequest {
  readonly displayID: string;
  readonly rect: Rect;
}

export interface ScreensRequest {
  /** Exactly these, whatever is connected by the time the capture runs. */
  readonly displayIDs: readonly string[];
  /** The longer side in pixels. */
  readonly maximumDimension: number;
  readonly contextID: string;
}

export type FrontContext = Pick<PickyContextPacket, "activeApp" | "activeWindow" | "browser" | "selectedText"> & { readonly warnings: readonly string[] };

export class ScreensProblem extends Error {
  constructor(readonly code: "permissionDenied" | "noDisplay") {
    super(code);
    this.name = "ScreensProblem";
  }
}

/** `PickyVoiceContextCaptureCoordinator`'s sources: `CompanionScreenCaptureUtility` and the app, window, browser and selection providers (roles `media`, `control`). */
export interface ContextPort {
  /** The first capture is slow. The user started to talk, so one is near. */
  warm(): void;
  /** The displays and the pointer as they are now. */
  displays(): { readonly all: readonly DisplayInfo[]; readonly pointer?: Point };
  /** Rejects with a `ScreensProblem` for a cause the user can act on. */
  screens(request: ScreensRequest, signal: AbortSignal): Promise<readonly CapturedScreen[]>;
  /** The app the user was in, never Picky. */
  front(signal: AbortSignal): Promise<FrontContext>;
  /**
   * The screen as it is, in the display's own pixels, without the pointer and without anything of Picky's. Absent: a translation is shown in a
   * note beside the text instead of over it.
   */
  pixels?(request: PixelsRequest, signal: AbortSignal): Promise<ScreenPixels>;
  /** A small grayscale copy of a display (`sceneFingerprint`), always of one size. Absent: a guide waits a fixed time for the screen. */
  scene?(displayID: string, signal: AbortSignal): Promise<{ readonly width: number; readonly height: number; readonly luminance: Uint8Array }>;
}

/** What the user does with the mouse in any app, while a guide step waits for it (role `input`). Every click still reaches its app. */
export interface PointerPort {
  /** A left press, except one on the guide's own pill: Done and Stop are no answer to the ring beneath them. */
  onPress(listener: (point: Point) => void): StopListening;
  onMove(listener: (point: Point) => void): StopListening;
}

/** All of them, as one helper process answers them. */
export interface VoicePorts {
  readonly keys: KeyInputPort;
  readonly capture: CapturePort;
  readonly recognizer: RecognizerPort;
  readonly playback: PlaybackPort;
  readonly systemVoice: SystemVoicePort;
  readonly context: ContextPort;
  /** Absent: a guide step ends with its Done button only. */
  readonly pointer?: PointerPort;
}
