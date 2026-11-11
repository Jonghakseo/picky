import { MsEdgeTTS, OUTPUT_FORMAT, type Voice } from "msedge-tts";
import type { Readable } from "node:stream";

export const EDGE_TTS_MAX_INPUT_CHARACTERS = 5_000;
export const EDGE_TTS_TIMEOUT_MS = 30_000;
// Microsoft answers a healthy handshake in well under a second and the first audio frame within about 300ms. Since late October
// 2026 the endpoint sometimes refuses a new connection with 503, leaves the handshake unanswered, or accepts the text and stays
// silent. These limits end such an attempt early enough that another connection can still speak the sentence.
const EDGE_TTS_CONNECT_TIMEOUT_MS = 3_000;
const EDGE_TTS_FIRST_AUDIO_TIMEOUT_MS = 4_000;
const EDGE_TTS_MAX_ATTEMPTS = 3;
/** No new attempt starts later than this after the request began: past it the app's macOS voice is the faster answer. */
const EDGE_TTS_RETRY_WINDOW_MS = 6_000;

type EdgeTTSLog = (event: string, fields: Record<string, string | number | boolean>) => void;

export interface EdgeTTSServiceOptions {
  /** How long an attempt may wait for its first audio frame. */
  firstAudioTimeoutMs?: number;
  /** How long after the request began a failed attempt may still be followed by another. */
  retryWindowMs?: number;
  log?: EdgeTTSLog;
}

export interface EdgeTTSVoice {
  shortName: string;
  locale: string;
  gender: string;
  friendlyName: string;
}

interface EdgeTTSStreamResult {
  audioStream: Readable;
}

// msedge-tts owns the endpoint and its Sec-MS-GEC signature (v2 since 2.1.1)
// and retries a 403 once after correcting for clock skew. Its idle-synthesis
// limit (60s) stays at the default; the service's timeout below bounds each
// whole operation.
function createEdgeClient(): EdgeTTSClient {
  return new MsEdgeTTS({ connectionTimeoutMs: EDGE_TTS_CONNECT_TIMEOUT_MS });
}

interface PooledClient {
  client: EdgeTTSClient;
  voice: string;
  busy: boolean;
  configured: boolean;
}

export interface EdgeTTSClient {
  getVoices(): Promise<Voice[]>;
  setMetadata(voiceName: string, outputFormat: OUTPUT_FORMAT, metadataOptions?: object): Promise<void>;
  toStream(input: string): EdgeTTSStreamResult;
  close(): void;
}

export class EdgeTTSServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "EdgeTTSServiceError";
  }
}

/**
 * Isolates the unofficial Microsoft Edge Read Aloud client from HTTP routing.
 * Text is escaped before passing it to msedge-tts because that package injects
 * its input into an SSML template verbatim.
 */
export class EdgeTTSService {
  // Warm connections reused across requests. Each Edge synth otherwise pays a
  // ~200ms WS handshake + metadata round-trip (measured), which dominates the
  // ~330ms total for short sentences.
  private readonly pool: PooledClient[] = [];

  constructor(
    private readonly createClient: () => EdgeTTSClient = createEdgeClient,
    private readonly timeoutMs = EDGE_TTS_TIMEOUT_MS,
    private readonly maxPoolSize = 4,
    private readonly options: EdgeTTSServiceOptions = {},
  ) {}

  async listVoices(): Promise<EdgeTTSVoice[]> {
    const client = this.createClient();
    try {
      const voices = await withClientTimeout(client.getVoices(), client, this.timeoutMs);
      return voices
        .map((voice) => ({
          shortName: voice.ShortName,
          locale: voice.Locale,
          gender: voice.Gender,
          friendlyName: voice.FriendlyName,
        }))
        .filter((voice) => voice.shortName && voice.locale)
        .sort((left, right) => left.locale.localeCompare(right.locale) || left.friendlyName.localeCompare(right.friendlyName));
    } catch (error) {
      throw serviceError("Unable to list Microsoft Edge voices.", error);
    } finally {
      client.close();
    }
  }

  async synthesize(input: string, voice: string, signal?: AbortSignal): Promise<Buffer> {
    const text = validatedInput(input);
    const voiceName = validatedVoice(voice);
    return await this.synthesizeAt(text, voiceName, signal);
  }

  /**
   * Leave an idle, open connection for `voice` so the next synthesize skips the
   * WebSocket handshake and speech.config round trip (about 350ms when cold,
   * measured). The app calls this when the user starts talking. An idle pooled
   * client whose socket the server closed is reopened; an open one is left alone.
   */
  async warm(voice: string): Promise<void> {
    const voiceName = validatedVoice(voice);
    const pooled = this.acquire(voiceName);
    try {
      // A repeated call with the same settings returns at once while the
      // socket is open and reconnects when the server has closed it.
      await withClientTimeout(
        pooled.client.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
        pooled.client,
        this.timeoutMs,
      );
      pooled.configured = true;
      this.release(pooled);
    } catch (error) {
      this.discard(pooled);
      throw serviceError("Microsoft Edge connection warm-up failed.", error);
    }
  }

  /**
   * One sentence, tried on up to three connections. A failed attempt has given the caller nothing yet (the audio is collected
   * whole before it is returned), so another connection can take over without the listener hearing a cut. The first attempt uses
   * the warm pooled connection; a later one opens a new connection, because an idle pooled one may be as stale as the one that
   * failed. Without this the app speaks the sentence in the macOS voice, in the middle of a reply in the Edge voice.
   */
  private async synthesizeAt(text: string, voiceName: string, signal?: AbortSignal): Promise<Buffer> {
    const startedAt = Date.now();
    const deadline = startedAt + this.timeoutMs;
    const retryWindowMs = this.options.retryWindowMs ?? EDGE_TTS_RETRY_WINDOW_MS;
    for (let attempt = 1; ; attempt += 1) {
      const attemptStartedAt = Date.now();
      try {
        return await this.synthesizeOnce(text, voiceName, deadline, signal, attempt > 1);
      } catch (error) {
        const failure = error instanceof EdgeTTSServiceError ? error : serviceError("Microsoft Edge speech synthesis failed.", error);
        const now = Date.now();
        const retry = failure.statusCode >= 500 && !signal?.aborted && attempt < EDGE_TTS_MAX_ATTEMPTS && now - startedAt < retryWindowMs && now < deadline;
        // The response only says "synthesis failed"; this line keeps what Microsoft or the socket actually answered.
        if (failure.statusCode !== 499) {
          this.options.log?.("edge tts attempt failed", { attempt, ms: now - attemptStartedAt, status: failure.statusCode, error: underlyingMessage(failure), retry, chars: text.length });
        }
        if (!retry) throw failure;
      }
    }
  }

  private async synthesizeOnce(text: string, voiceName: string, deadline: number, signal: AbortSignal | undefined, newConnection: boolean): Promise<Buffer> {
    if (signal?.aborted) throw new EdgeTTSServiceError("Microsoft Edge speech synthesis was cancelled.", 499);
    const remainingMs = Math.max(1, deadline - Date.now());
    const pooled = this.acquire(voiceName, newConnection);

    try {
      // Configure (and open the WS) only once per pooled client. A reused
      // client keeps its voice and format, and msedge-tts reconnects inside
      // toStream if the server closed the socket, so reuse skips setMetadata.
      if (!pooled.configured) {
        await withClientTimeout(
          pooled.client.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
          pooled.client,
          remainingMs,
          signal,
        );
        pooled.configured = true;
      }
      const { audioStream } = pooled.client.toStream(escapeSSMLText(text));
      const audio = await collectAudio(audioStream, pooled.client, Math.max(1, deadline - Date.now()), signal, {
        closeClientOnError: false,
        firstAudioTimeoutMs: this.options.firstAudioTimeoutMs ?? EDGE_TTS_FIRST_AUDIO_TIMEOUT_MS,
      });
      this.release(pooled);
      return audio;
    } catch (error) {
      // A failed/aborted request may have left the socket in a bad state, so
      // evict this client instead of returning it to the pool.
      this.discard(pooled);
      if (error instanceof EdgeTTSServiceError) throw error;
      throw serviceError("Microsoft Edge speech synthesis failed.", error);
    }
  }

  /** Close every pooled connection. Call on daemon shutdown. */
  dispose(): void {
    for (const pooled of this.pool.splice(0)) {
      try { pooled.client.close(); } catch { /* best effort */ }
    }
  }

  private acquire(voice: string, newConnection = false): PooledClient {
    const idle = newConnection ? undefined : this.pool.find((entry) => !entry.busy && entry.voice === voice);
    if (idle) {
      idle.busy = true;
      return idle;
    }
    const pooled: PooledClient = { client: this.createClient(), voice, busy: true, configured: false };
    this.pool.push(pooled);
    return pooled;
  }

  private release(pooled: PooledClient): void {
    pooled.busy = false;
    // Bound the pool: close and drop the oldest idle clients beyond the cap so
    // bursts of concurrent requests do not leak connections.
    const idle = this.pool.filter((entry) => !entry.busy);
    while (idle.length > this.maxPoolSize) {
      const victim = idle.shift()!;
      this.discard(victim);
    }
  }

  private discard(pooled: PooledClient): void {
    const index = this.pool.indexOf(pooled);
    if (index >= 0) this.pool.splice(index, 1);
    try { pooled.client.close(); } catch { /* best effort */ }
  }
}

export function escapeSSMLText(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&apos;");
}

function validatedInput(input: string): string {
  const text = input.trim();
  if (!text) throw new EdgeTTSServiceError("Speech input must not be empty.", 400);
  if (text.length > EDGE_TTS_MAX_INPUT_CHARACTERS) {
    throw new EdgeTTSServiceError(`Speech input must not exceed ${EDGE_TTS_MAX_INPUT_CHARACTERS} characters.`, 413);
  }
  return text;
}

function validatedVoice(voice: string): string {
  const value = voice.trim();
  if (!/^[A-Za-z0-9-]{1,128}$/.test(value)) {
    throw new EdgeTTSServiceError("Voice must be a valid Microsoft Edge voice name.", 400);
  }
  return value;
}

function withClientTimeout<T>(operation: Promise<T>, client: EdgeTTSClient, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (result: { value?: T; error?: EdgeTTSServiceError }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (result.error) reject(result.error);
      else resolve(result.value!);
    };
    const onAbort = () => {
      client.close();
      settle({ error: new EdgeTTSServiceError("Microsoft Edge speech synthesis was cancelled.", 499) });
    };
    const timer = setTimeout(() => {
      client.close();
      settle({ error: new EdgeTTSServiceError("Microsoft Edge speech synthesis timed out.", 504) });
    }, timeoutMs);
    // Observe rejection even if setup synchronously triggered cancellation.
    operation.then(
      (value) => settle({ value }),
      (error) => settle({ error: serviceError("Microsoft Edge speech synthesis failed.", error) }),
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function collectAudio(
  stream: Readable,
  client: EdgeTTSClient,
  timeoutMs: number,
  signal?: AbortSignal,
  options: { closeClientOnError?: boolean; firstAudioTimeoutMs?: number } = {},
): Promise<Buffer> {
  const closeClientOnError = options.closeClientOnError ?? true;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    let ended = false;

    const settle = (result: { audio?: Buffer; error?: EdgeTTSServiceError }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(firstAudioTimer);
      signal?.removeEventListener("abort", onAbort);
      stream.removeAllListeners("data");
      stream.removeAllListeners("end");
      stream.removeAllListeners("error");
      stream.removeAllListeners("close");
      if (result.error) reject(result.error);
      else resolve(result.audio!);
    };

    const abort = (message: string, statusCode = 502) => {
      // When pooled, the caller (synthesize) decides whether to evict the
      // client; closing it here would kill a connection we want to reuse.
      if (closeClientOnError) client.close();
      stream.destroy();
      settle({ error: new EdgeTTSServiceError(message, statusCode) });
    };
    const onAbort = () => abort("Microsoft Edge speech synthesis was cancelled.", 499);
    const timer = setTimeout(() => abort("Microsoft Edge speech synthesis timed out.", 504), timeoutMs);
    // A connection that took the text and then says nothing is not coming back; the whole-operation limit alone would wait it out.
    const firstAudioTimer = options.firstAudioTimeoutMs === undefined
      ? undefined
      : setTimeout(() => abort("Microsoft Edge sent no audio in time.", 504), options.firstAudioTimeoutMs);

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("data", (chunk: Buffer | Uint8Array | string) => {
      clearTimeout(firstAudioTimer);
      chunks.push(Buffer.from(chunk));
    });
    stream.once("error", (error) => settle({ error: serviceError("Microsoft Edge speech synthesis failed.", error) }));
    stream.once("end", () => {
      ended = true;
      const audio = Buffer.concat(chunks);
      if (audio.length === 0) {
        settle({ error: new EdgeTTSServiceError("Microsoft Edge returned empty audio.") });
      } else {
        settle({ audio });
      }
    });
    stream.once("close", () => {
      if (!ended) settle({ error: new EdgeTTSServiceError("Microsoft Edge returned truncated audio.") });
    });
  });
}

/** What the package or the socket reported, for the log: the service's own message when nothing lies under it. */
function underlyingMessage(error: EdgeTTSServiceError): string {
  return error.cause instanceof Error ? error.cause.message : error.message;
}

function serviceError(message: string, error: unknown): EdgeTTSServiceError {
  if (error instanceof EdgeTTSServiceError) return error;
  return new EdgeTTSServiceError(message, 502, error);
}
