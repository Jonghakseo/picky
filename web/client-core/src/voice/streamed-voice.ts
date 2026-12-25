/**
 * A paid voice that is heard while it downloads: `PickyStreamingSpeechPlayback`. OpenAI, Azure and ElevenLabs send raw samples, so a
 * sentence starts at its first piece.
 *
 * - At most two requests are open, one of them for the sentence being said. Accounts allow few at once, and a long reply queues every
 *   sentence. The others start in the reply's order as the slot frees.
 * - "Too many requests" is tried again twice before it counts as a failure. A failed prefetch is asked for again at its turn.
 * - A sentence that fails before any sound reports that it was not said, so another voice can say it. One that breaks off later plays what
 *   came and counts as said: the other voice would repeat what was heard.
 */
import type { Log } from "../log";
import type { VoiceRequest } from "./http";
import { isSuccess, readAll, sendRequest } from "./http";
import type { Player, Sound } from "./player";
import type { Clock } from "./ports";
import { httpProblem, problemFields } from "./provider-errors";
import type { SpeechListener, SpeechVoice } from "./speech-voice";

/** 50 ms at 24 kHz. */
const PIECE_BYTES = 2_400;
const OPEN_PREFETCHES = 1;
const QUEUED_PREFETCHES = 16;
const RETRY_SECONDS: readonly number[] = [0.4, 1.2];
const READ_ERROR_BYTES = 4_096;

export interface StreamedVoiceOptions {
  readonly service: { readonly logName: string; readonly displayName: string };
  readonly sampleRate: number;
  /** Reads the key, so it is asked once for each request. */
  readonly request: (text: string) => Promise<VoiceRequest>;
  readonly player: Player;
  readonly clock: Clock;
  readonly log: Log;
}

interface DownloadListener {
  piece(data: Uint8Array): void;
  ended(error: Error | undefined): void;
}

/** One request. It runs also while nobody listens; who comes late first gets what is there. */
class Download {
  isRunning = true;
  error?: Error;
  private readonly pieces: Uint8Array[] = [];
  private listener?: DownloadListener;
  private readonly control = new AbortController();

  constructor(text: string, private readonly options: StreamedVoiceOptions, private readonly settled: () => void) {
    this.run(text).then(() => this.end(), (error: unknown) => this.end(error instanceof Error ? error : new Error("download failed")));
  }

  listen(listener: DownloadListener): void {
    for (const piece of this.pieces.splice(0)) listener.piece(piece);
    if (this.isRunning) this.listener = listener;
    else listener.ended(this.error);
  }

  cancel(): void {
    this.isRunning = false;
    this.listener = undefined;
    this.pieces.length = 0;
    this.control.abort();
  }

  private async run(text: string): Promise<void> {
    const { service, request, clock, log } = this.options;
    const { signal } = this.control;
    for (let attempt = 0; ; attempt += 1) {
      const response = await sendRequest(await request(text), signal);
      if (isSuccess(response)) return await this.receive(response.chunks);
      const body = (await readAll(response, READ_ERROR_BYTES)).toString("utf8");
      const delay = response.status === 429 ? RETRY_SECONDS[attempt] : undefined;
      if (delay === undefined || signal.aborted) throw httpProblem(service.displayName, response.status, body);
      log("ttsRequestRetried", { provider: service.logName, attempt: attempt + 1 });
      await new Promise<void>((resolve) => { clock.after(delay, resolve); });
    }
  }

  private async receive(chunks: AsyncIterable<Uint8Array>): Promise<void> {
    let held = Buffer.alloc(0);
    for await (const chunk of chunks) {
      held = Buffer.concat([held, chunk]);
      while (held.length >= PIECE_BYTES) {
        this.deliver(held.subarray(0, PIECE_BYTES));
        held = held.subarray(PIECE_BYTES);
      }
    }
    // Half a sample cannot be played.
    if (held.length > 1) this.deliver(held.subarray(0, held.length - (held.length % 2)));
  }

  private deliver(piece: Uint8Array): void {
    if (!this.isRunning) return;
    if (this.listener) this.listener.piece(piece);
    else this.pieces.push(piece);
  }

  private end(error?: Error): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.error = error;
    const { listener } = this;
    this.listener = undefined;
    listener?.ended(error);
    this.settled();
  }
}

export class StreamedVoice implements SpeechVoice {
  readonly isIncremental = true;
  private active?: { readonly download: Download; sound?: Sound };
  /** In the reply's order. Without a download it waits for the slot. */
  private queue: { readonly text: string; download?: Download }[] = [];

  constructor(private readonly options: StreamedVoiceOptions) {}

  speak(text: string, listener: SpeechListener): boolean {
    const words = text.trim();
    if (words === "") {
      this.stop();
      return false;
    }
    const prefetched = this.takePrefetched(words);
    this.stopActive();
    const { player, sampleRate, service, log } = this.options;
    const active: NonNullable<StreamedVoice["active"]> = { download: prefetched ?? this.download(words) };
    this.active = active;
    let hasSound = false;
    const finish = (isSaid: boolean): void => {
      if (this.active !== active) return;
      this.active = undefined;
      active.download.cancel();
      listener.over(isSaid);
      this.startPrefetches();
    };
    const sound = player.play({ encoding: "pcm16", sampleRate }, { started: () => listener.started?.(service.logName), over: finish });
    active.sound = sound;
    active.download.listen({
      piece: (data) => {
        hasSound = true;
        sound.write(data);
      },
      ended: (error) => {
        if (this.active !== active) return;
        if (error) log("ttsRequestFailed", { provider: service.logName, isHeard: hasSound, ...problemFields(error) });
        if (!error && hasSound) listener.synthesized?.(service.logName);
        if (hasSound) return sound.end();
        sound.stop();
        finish(false);
      },
    });
    this.startPrefetches();
    return true;
  }

  prefetch(text: string): void {
    const words = text.trim();
    if (words === "" || this.queue.length >= QUEUED_PREFETCHES || this.queue.some((entry) => entry.text === words)) return;
    this.queue.push({ text: words });
    this.startPrefetches();
  }

  stop(): void {
    this.stopActive();
    for (const { download } of this.queue.splice(0)) download?.cancel();
  }

  warm(): void {}
  setReply(): void {}

  private download(text: string): Download {
    return new Download(text, this.options, () => this.startPrefetches());
  }

  private stopActive(): void {
    const { active } = this;
    this.active = undefined;
    active?.download.cancel();
    active?.sound?.stop();
  }

  /** The text's own prefetch. Those before it were skipped by the reply and go. */
  private takePrefetched(text: string): Download | undefined {
    const index = this.queue.findIndex((entry) => entry.text === text);
    if (index < 0) return undefined;
    const taken = this.queue.splice(0, index + 1);
    const own = taken.pop()?.download;
    for (const { download } of taken) download?.cancel();
    return own?.error ? undefined : own;
  }

  private startPrefetches(): void {
    let open = this.queue.filter(({ download }) => download?.isRunning).length;
    for (const entry of this.queue) {
      if (open >= OPEN_PREFETCHES) return;
      if (entry.download) continue;
      entry.download = this.download(entry.text);
      open += 1;
    }
  }
}
