/** The computer of a voice test: every port, answered by hand. */
import type {
  AudioFormat, CaptureListener, CapturePort, CapturedScreen, ContextPort, DisplayInfo, FrontContext, KeyEvent, KeyInputPort, Microphone, PlaybackEvent, PlaybackPort, PointerPort,
  RecognizerListener, RecognizerPort, RecognizerStream, ScreensRequest, SystemVoicePort,
} from "../ports";
import type { ColorGrid } from "../../interaction/annotation-palette";
import type { Point } from "../../interaction/geometry";
import type { SecretPort, VoiceSecretAccount } from "../voice-settings";

/** A tone (or near silence) as the microphone hands it over. */
export function tone(seconds: number, amplitude = 0.3): Uint8Array {
  const samples = new Int16Array(Math.round(seconds * 16_000)).map((_, index) => Math.round(Math.sin(index / 6) * amplitude * 32_767));
  return new Uint8Array(samples.buffer);
}

export class FakeKeys implements KeyInputPort {
  isPaused = false;
  private listener?: (event: KeyEvent) => void;

  onKey(listener: (event: KeyEvent) => void): () => void {
    this.listener = listener;
    return () => { this.listener = undefined; };
  }

  setPaused(isPaused: boolean): void {
    this.isPaused = isPaused;
  }

  send(event: KeyEvent): void {
    this.listener?.(event);
  }

  talk(isDown: boolean): void {
    this.send({ type: isDown ? "talkDown" : "talkUp", at: 0 });
  }
}

export class FakeMicrophone implements CapturePort {
  opened = 0;
  isOpen = false;
  /** The next `open` fails with it. */
  problem?: Error;
  /** Handed over between `close` and its end, like the frames still in the device. */
  lastFrames?: Uint8Array;
  private listener?: CaptureListener;

  open(listener: CaptureListener): Promise<Microphone> {
    if (this.problem) return Promise.reject(this.problem);
    this.opened += 1;
    this.isOpen = true;
    this.listener = listener;
    return Promise.resolve({ close: () => this.close() });
  }

  async close(): Promise<void> {
    this.isOpen = false;
    if (this.lastFrames) this.listener?.frames(this.lastFrames);
  }

  hear(pcm: Uint8Array): void {
    this.listener?.frames(pcm);
  }

  fail(problem: Parameters<CaptureListener["failed"]>[0]): void {
    this.isOpen = false;
    this.listener?.failed(problem);
  }
}

/** An engine on the computer that says what the test tells it to. */
export class FakeRecognizer implements RecognizerPort {
  heardBytes = 0;
  isFinishing = false;
  hints: readonly string[] = [];
  listener?: RecognizerListener;

  open(hints: readonly string[], listener: RecognizerListener): Promise<RecognizerStream> {
    this.listener = listener;
    this.hints = hints;
    this.isFinishing = false;
    this.heardBytes = 0;
    return Promise.resolve({
      write: (pcm) => { this.heardBytes += pcm.length; },
      finish: () => { this.isFinishing = true; },
      cancel: () => {},
    });
  }
}

export class FakePlayback implements PlaybackPort {
  isMuted = false;
  /** The output does not start. */
  refuses = false;
  /** Every sound that was opened, with what it got. */
  readonly sounds: { readonly id: string; readonly format: AudioFormat; data: Buffer; isEnded: boolean; isStopped: boolean }[] = [];
  private readonly listeners = new Set<(event: PlaybackEvent) => void>();

  onEvent(listener: (event: PlaybackEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  start(id: string, format: AudioFormat): void {
    this.sounds.push({ id, format, data: Buffer.alloc(0), isEnded: false, isStopped: false });
    if (this.refuses) queueMicrotask(() => this.emit({ type: "failed", id }));
  }

  write(id: string, data: Uint8Array): void {
    const sound = this.sound(id);
    if (sound.data.length === 0) this.emit({ type: "started", id, at: 0 });
    sound.data = Buffer.concat([sound.data, data]);
  }

  end(id: string): void {
    this.sound(id).isEnded = true;
  }

  stop(id: string): void {
    this.sound(id).isStopped = true;
    this.emit({ type: "cut", id, playedMs: 0 });
  }

  get last(): FakePlayback["sounds"][number] | undefined {
    return this.sounds.at(-1);
  }

  /** The last sound was heard to its end. */
  drain(): void {
    if (this.last) this.emit({ type: "drained", id: this.last.id });
  }

  emit(event: PlaybackEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  private sound(id: string): FakePlayback["sounds"][number] {
    const sound = this.sounds.find((candidate) => candidate.id === id);
    if (!sound) throw new Error(`sound ${id} was never started`);
    return sound;
  }
}

export class FakeSystemVoice implements SystemVoicePort {
  /** No voice can say it. */
  refuses = false;
  readonly said: string[] = [];

  async synthesize(text: string): Promise<{ pcm: Uint8Array; sampleRate: number }> {
    if (this.refuses) throw new Error("no voice for this language");
    this.said.push(text);
    return { pcm: new Uint8Array(480), sampleRate: 22_050 };
  }
}

export const MAIN_DISPLAY: DisplayInfo = { id: "main", frame: { x: 0, y: 0, width: 800, height: 600 } };

export class FakeContext implements ContextPort {
  all: readonly DisplayInfo[] = [MAIN_DISPLAY];
  pointer = { x: 10, y: 10 };
  /** The next captures fail with it. */
  problem?: Error;
  frontApp: FrontContext = { activeApp: { bundleId: "notes.exe", name: "Notes" }, warnings: [] };
  /** The colors that come with every screenshot. */
  colors?: ColorGrid;
  /** Without it the helper cannot read the screen. */
  pixels?: ContextPort["pixels"];
  scene?: ContextPort["scene"];
  warmed = 0;
  readonly requests: ScreensRequest[] = [];
  readonly signals: AbortSignal[] = [];
  /** Set to make captures wait; call it to let them go. */
  release?: () => void;
  private gate?: Promise<void>;

  hold(): void {
    this.gate = new Promise((resolve) => { this.release = resolve; });
  }

  warm(): void {
    this.warmed += 1;
  }

  displays(): ReturnType<ContextPort["displays"]> {
    return { all: this.all, pointer: this.pointer };
  }

  async screens(request: ScreensRequest, signal: AbortSignal): Promise<readonly CapturedScreen[]> {
    this.requests.push(request);
    this.signals.push(signal);
    await this.gate;
    if (this.problem) throw this.problem;
    return this.all.map(({ id: displayID, frame }) => ({ displayID, frame, ...(this.colors ? { colors: this.colors } : {}), image: { label: displayID, path: `/shots/${request.contextID}/${displayID}.jpg`, screenshotWidthInPixels: 800, screenshotHeightInPixels: 600 } }));
  }

  async front(): Promise<FrontContext> {
    await this.gate;
    return this.frontApp;
  }
}

export class FakePointer implements PointerPort {
  readonly presses = new Set<(point: Point) => void>();
  readonly moves = new Set<(point: Point) => void>();

  onPress(listener: (point: Point) => void): () => void {
    this.presses.add(listener);
    return () => void this.presses.delete(listener);
  }

  onMove(listener: (point: Point) => void): () => void {
    this.moves.add(listener);
    return () => void this.moves.delete(listener);
  }

  press(x: number, y: number): void {
    for (const listener of [...this.presses]) listener({ x, y });
  }

  move(x: number, y: number): void {
    for (const listener of [...this.moves]) listener({ x, y });
  }
}

export class FakeSecrets implements SecretPort {
  readonly reads: VoiceSecretAccount[] = [];

  constructor(readonly keys: Partial<Record<VoiceSecretAccount, string>> = {}) {}

  async read(account: VoiceSecretAccount): Promise<string | undefined> {
    this.reads.push(account);
    return this.keys[account];
  }
}
